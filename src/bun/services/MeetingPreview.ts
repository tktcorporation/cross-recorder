import { createHash } from "node:crypto";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WAV_HEADER_SIZE } from "../../shared/constants.js";
import type { RecordingConfig, TrackKind } from "../../shared/types.js";
import type { DictationTerms } from "./DictationService.js";
import type { WindowTerms } from "./NativeTranscription.js";
import {
  CUT_TARGET_SECONDS, cutAtPause, nearSilence, NoSpeechError, PREVIEW_WINDOW_SECONDS, type SpeechResult,
} from "./SpeechChunks.js";
import { pcmWaveHeader, readExactly } from "./PcmWave.js";

type Track = { trackKind: TrackKind; channels: number };
type Entry = { bytes: number; result: SpeechResult; digest: string };
type Options = {
  recognize: (file: string, language: string, signal: AbortSignal, getTerms?: WindowTerms) => Promise<SpeechResult>;
  onRelease: () => void;
};

// The writer only appends after the 44-byte header. Inspect a bounded, already
// written window off the capture path. No network, prompt or work queue.
export function createMeetingPreview({ recognize, onRelease }: Options) {
  const sessions = new Map<string, {
    quiesce: () => void;
    stop: () => void;
    promote?: () => void;
    language: string;
    getTerms?: WindowTerms;
    caches: Map<TrackKind, Map<number, Entry>>;
    expiry?: ReturnType<typeof setTimeout>;
  }>();
  let busy = false;

  function discard(id: string) {
    const session = sessions.get(id);
    if (!session) return;
    session.stop();
    clearTimeout(session.expiry);
    sessions.delete(id);
  }

  function start(id: string, directory: string, config: RecordingConfig, tracks: Track[], language: string,
    terms?: Pick<DictationTerms, "get" | "signal">) {
    if (config.bitDepth !== 16 || !Number.isInteger(config.sampleRate) ||
        config.sampleRate <= 0 || config.sampleRate > 192000) return;
    discard(id);
    const rate = config.sampleRate;
    const inputs = tracks.map(({ trackKind, channels }) => ({
      path: join(directory, trackKind + ".wav"), channels, trackKind,
      offset: 0, cache: new Map<number, Entry>(),
    }));
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setInterval(tick, 5000);
    timer.unref();
    // Saving closes admission immediately. Only a recognizer already running
    // may still publish a result, until finish or discard aborts its signal.
    let accepting = true;
    const quiesce = () => { accepting = false; clearInterval(timer); };
    const stop = () => { quiesce(); controller.abort(); };
    const getTerms = terms?.get;
    // A promoted meeting can still be hours long. Rebuild its prefix from
    // the original WAV without any dictation context or previously cached text.
    const promote = getTerms ? () => {
      if (accepting) start(id, directory, config, tracks, language);
    } : undefined;
    sessions.set(id, { quiesce, stop, promote, language, getTerms, caches: new Map(inputs.map(t => [t.trackKind, t.cache])) });
    // Revocation can also arrive after take(), between two reads of the WAV.
    terms?.signal.addEventListener("abort", () => {
      for (const input of inputs) input.cache.clear();
      const session = sessions.get(id);
      if (session && session.getTerms === getTerms) {
        discard(id);
        if (session.expiry) onRelease();
      }
    }, { once: true });

    async function tick() {
      if (busy || !accepting) return;
      busy = true;
      // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- speculative work must never interrupt recording
      try {
        for (const input of inputs) {
          if (!accepting) break;
          const { channels, offset } = input;
          const frame = channels * 2;
          const second = frame * rate;
          const file = await open(input.path, "r");
          let pcm: Buffer;
          try {
            const position = WAV_HEADER_SIZE + offset;
            const windowBytes = PREVIEW_WINDOW_SECONDS * second;
            if ((await file.stat()).size < position + windowBytes || !accepting) continue;
            pcm = await readExactly(file, position, windowBytes);
          } finally {
            await file.close();
          }
          if (!accepting) break;
          const bytes = cutAtPause(pcm, CUT_TARGET_SECONDS * second, rate, frame);
          input.offset += bytes;
          const chunk = pcm.subarray(0, bytes);
          if (nearSilence(chunk)) continue;
          const dir = await mkdtemp(join(tmpdir(), "cross-recorder-preview-"));
          try {
            if (!accepting) break;
            const part = join(dir, "part.wav");
            await writeFile(part, Buffer.concat([pcmWaveHeader(channels, rate, bytes), chunk]), { mode: 0o600 });
            if (!accepting) break;
            const result = await recognize(part, language, signal, getTerms);
            if (!signal.aborted && (typeof result === "string" ? result : result.text).trim()) {
              input.cache.set(offset, { bytes, result, digest: createHash("sha256").update(chunk).digest("hex") });
            }
          } catch (error) {
            // A quiet microphone must not defer the other side of the conversation.
            // Leave this interval uncached for the final pass.
            if (!(error instanceof NoSpeechError)) throw error;
          } finally {
            await rm(dir, { recursive: true, force: true });
          }
        }
      } catch {
        // Other failures disable speculation. The complete audio remains authoritative.
        stop();
      } finally {
        busy = false;
      }
    }
  }

  function finish(id: string) {
    const session = sessions.get(id);
    if (!session) return;
    session.stop();
    for (const [kind, cache] of session.caches) if (!cache.size) session.caches.delete(kind);
    if (!session.caches.size) return discard(id);
    // Keep the original PCM for the first Library request only. Normal
    // compression resumes even when the user never requests a transcript.
    session.expiry = setTimeout(() => { discard(id); onRelease(); }, 10 * 60_000);
    session.expiry.unref();
  }

  function take(id: string, kind: TrackKind, language: string, getTerms?: WindowTerms) {
    const session = sessions.get(id);
    if (!session?.expiry) return;
    if (session.getTerms && (session.getTerms !== getTerms || !session.getTerms())) return;
    const cache = session.caches.get(kind);
    session.caches.delete(kind);
    if (!session.caches.size) discard(id);
    return language === session.language ? cache : undefined;
  }
  return { start, quiesce: (id: string) => sessions.get(id)?.quiesce(), finish, discard, take,
    promote: (id: string) => sessions.get(id)?.promote?.(),
    has: (id: string) => sessions.has(id) };
}
