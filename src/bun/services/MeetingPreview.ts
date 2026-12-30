import { createHash } from "node:crypto";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WAV_HEADER_SIZE } from "../../shared/constants.js";
import { localSpeechLocale } from "../../shared/fileTranscription.js";
import type { RecordingConfig, TrackKind } from "../../shared/types.js";
import type { DictationTerms } from "./DictationService.js";
import type { DictationContext } from "./NativeTranscription.js";
import {
  CUT_TARGET_SECONDS, cutAtPause, nearSilence, NoSpeechError, PREVIEW_WINDOW_SECONDS, type SpeechResult, SpeechSectionError,
} from "./SpeechChunks.js";
import { pcmWaveHeader, readExactly } from "./PcmWave.js";

const POLL_MS = 5000;
const MIN_RECHECK_MS = 250;

type Track = { trackKind: TrackKind; channels: number };
type Entry = { bytes: number; result: SpeechResult; digest: string };
type Options = {
  recognize: (file: string, language: string, signal: AbortSignal, context?: DictationContext) => Promise<SpeechResult>;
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
    context?: DictationContext;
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
    dictation?: { terms?: Pick<DictationTerms, "get" | "signal">; speechTranscriber?: boolean }) {
    if (config.bitDepth !== 16 || !Number.isInteger(config.sampleRate) ||
        config.sampleRate <= 0 || config.sampleRate > 192000) return;
    discard(id);
    const micDictation = tracks.length === 1 && tracks[0]?.trackKind === "mic" ? dictation : undefined;
    const terms = micDictation?.terms;
    if (terms?.signal.aborted) return;
    const speechTranscriber = micDictation?.speechTranscriber === true;
    // Match the locale used for gap repair. A promoted meeting starts over
    // with the user's original language setting and its own recognizer.
    const previewLanguage = micDictation ? localSpeechLocale(language) ?? "" : language;
    if (!previewLanguage) return;
    const rate = config.sampleRate;
    const inputs = tracks.map(({ trackKind, channels }) => ({
      path: join(directory, trackKind + ".wav"), channels, trackKind,
      offset: 0, lastSize: 0, cache: new Map<number, Entry>(),
    }));
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setInterval(tick, POLL_MS).unref();
    let recheck: ReturnType<typeof setTimeout> | undefined;
    // Saving closes admission immediately. Only a recognizer already running
    // may still publish a result, until finish or discard aborts its signal.
    let accepting = true;
    const quiesce = () => { accepting = false; clearInterval(timer); clearTimeout(recheck); };
    const stop = () => { quiesce(); controller.abort(); };
    const getTerms = terms?.get;
    const context = speechTranscriber || getTerms ? { speechTranscriber, getTerms } : undefined;
    // A promoted meeting can still be hours long. Rebuild its prefix from
    // the original WAV without any dictation context or previously cached text.
    const promote = context || previewLanguage !== language ? () => {
      if (accepting) start(id, directory, config, tracks, language);
    } : undefined;
    sessions.set(id, { quiesce, stop, promote, language: previewLanguage, context,
      caches: new Map(inputs.map(t => [t.trackKind, t.cache])) });
    // Revocation can also arrive after take(), between two reads of the WAV.
    terms?.signal.addEventListener("abort", () => {
      for (const input of inputs) input.cache.clear();
      const session = sessions.get(id);
      if (session && session.context === context) {
        discard(id);
        if (session.expiry) onRelease();
      }
    }, { once: true });

    async function tick() {
      if (busy || !accepting) return;
      busy = true;
      clearTimeout(recheck);
      let nextWindowAt = Infinity;
      // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- speculative work must never interrupt recording
      try {
        for (const input of inputs) {
          if (!accepting) break;
          const { channels, offset } = input;
          const frame = channels * 2;
          const second = frame * rate;
          const file = await open(input.path, "r");
          let pcm: Buffer;
          let readyAt: number;
          try {
            const position = WAV_HEADER_SIZE + offset;
            const windowBytes = PREVIEW_WINDOW_SECONDS * second;
            const { size } = await file.stat();
            const missing = position + windowBytes - size;
            readyAt = performance.now() + missing * 1000 / second;
            const growing = size > input.lastSize;
            input.lastSize = size;
            if (missing > 0 || !accepting) {
              // Keep the regular poll for stalled writers and the first cut.
              // An audible tail at 44–45 s still needs whole-file recognition.
              if (offset > 0 && growing) nextWindowAt = Math.min(nextWindowAt, readyAt);
              continue;
            }
            pcm = await readExactly(file, position, windowBytes);
          } finally {
            await file.close();
          }
          if (!accepting) break;
          const bytes = cutAtPause(pcm, CUT_TARGET_SECONDS * second, rate, frame);
          input.offset += bytes;
          nextWindowAt = Math.min(nextWindowAt, readyAt + bytes * 1000 / second);
          const chunk = pcm.subarray(0, bytes);
          if (nearSilence(chunk)) continue;
          const dir = await mkdtemp(join(tmpdir(), "cross-recorder-preview-"));
          try {
            if (!accepting) break;
            const part = join(dir, "part.wav");
            await writeFile(part, Buffer.concat([pcmWaveHeader(channels, rate, bytes), chunk]), { mode: 0o600 });
            if (!accepting) break;
            const result = await recognize(part, previewLanguage, signal, context);
            if (!signal.aborted && (typeof result === "string" ? result : result.text).trim()) {
              input.cache.set(offset, { bytes, result, digest: createHash("sha256").update(chunk).digest("hex") });
            }
          } catch (error) {
            // この区間は録音後に認識する。offset は進んでいるので録音中に同じ音声を再試行しない。
            if (!(error instanceof NoSpeechError || error instanceof SpeechSectionError)) throw error;
          } finally {
            await rm(dir, { recursive: true, force: true });
          }
        }
      } catch {
        // Other failures disable speculation. The complete audio remains authoritative.
        stop();
      } finally {
        busy = false;
        // Count time spent recognizing either track. Even when a whole
        // window is already on disk, yield before processing another one.
        const delay = Math.max(MIN_RECHECK_MS, Math.ceil(nextWindowAt - performance.now()));
        if (accepting && delay < POLL_MS) recheck = setTimeout(tick, delay).unref();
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

  function take(id: string, kind: TrackKind, language: string, context?: DictationContext) {
    const session = sessions.get(id);
    if (!session?.expiry) return;
    const getTerms = session.context?.getTerms;
    // Only the dictation that supplied the temporary terms can claim its preview.
    if (getTerms !== context?.getTerms || (getTerms && !getTerms())) return;
    // The owner's first request releases the original PCM for compression,
    // even if a language or model change requires recognizing it again.
    const cache = session.caches.get(kind);
    session.caches.delete(kind);
    if (!session.caches.size) discard(id);
    const sameModel = Boolean(session.context?.speechTranscriber) === Boolean(context?.speechTranscriber);
    return language === session.language && sameModel ? cache : undefined;
  }
  return { start, quiesce: (id: string) => sessions.get(id)?.quiesce(), finish, discard, take,
    promote: (id: string) => sessions.get(id)?.promote?.(),
    has: (id: string) => sessions.has(id) };
}
