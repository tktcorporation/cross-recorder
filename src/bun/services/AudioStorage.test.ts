import * as fs from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordingMetadata, TrackKind } from "../../shared/types.js";
import { createAudioStorage } from "./AudioStorage.js";
import { decodeCompactAudio, encodeCompactAudio } from "./MacAudioCodec.js";
import { transcribeWav } from "./SpeechChunks.js";
import { inspectPcmWave, pcmWaveHeader, readExactly } from "./PcmWave.js";

function tone(file: string, channels: number, seconds = 2) {
  const rate = 48_000;
  const frames = rate * seconds;
  const buffer = Buffer.alloc(frames * channels * 2);
  for (let i = 0; i < frames; i++) {
    for (let channel = 0; channel < channels; channel++) {
      const frequency = channel === 0 ? 440 : 660;
      buffer.writeInt16LE(Math.round(10_000 * Math.sin(i / rate * frequency * Math.PI * 2)), (i * channels + channel) * 2);
    }
  }
  fs.writeFileSync(file, Buffer.concat([pcmWaveHeader(channels, rate, buffer.length), buffer]));
}

let root: string;
beforeEach(() => { root = fs.mkdtempSync(join(os.tmpdir(), "cross-recorder-audio-test-")); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

function fixture(sources: TrackKind[] = ["mic", "system"], id = "fixture") {
  const fileName = id;
  const filePath = join(root, fileName);
  fs.mkdirSync(filePath);
  const tracks = sources.map((trackKind) => {
    const fileName = trackKind + ".wav";
    const filePath = join(root, id, fileName);
    const channels = trackKind === "mic" ? 1 : 2;
    tone(filePath, channels);
    return { trackKind, fileName, filePath, channels, fileSizeBytes: fs.statSync(filePath).size };
  });
  const note = { atMs: 500, text: "Synthetic meeting note" };
  const row: RecordingMetadata = {
    id, fileName, filePath, tracks, createdAt: "2026-01-01T00:00:00Z",
    durationMs: 2000, fileSizeBytes: tracks.reduce((sum, track) => sum + track.fileSizeBytes, 0),
    config: { sampleRate: 48_000, bitDepth: 16, channels: 2, micEnabled: sources.includes("mic"), systemAudioEnabled: sources.includes("system"), micDeviceId: null },
    audioStorage: "wav", transcripts: { mic: "Synthetic transcript" }, meeting: { startedAtMs: 1000, notes: [note] },
  };
  let rows = [row];
  const encode = vi.fn(async (_input: string, output: string, _channels: number) => {
    fs.writeFileSync(output, Buffer.alloc(100));
    return 100;
  });
  const publish = vi.fn();
  const save = vi.fn((next: RecordingMetadata[]) => { rows = next; });
  const busy = vi.fn(() => false);
  const inUse = vi.fn(() => false);
  const failure = vi.fn();
  function storage(now?: () => number) {
    return createAudioStorage({ directory: root, read: () => rows.slice(), save, encode, busy, inUse, publish, onFailure: failure, now });
  }
  return { row, encode, publish, save, busy, inUse, failure, storage, list: () => rows, wavs: tracks.map(({ filePath }) => filePath) };
}

describe("audio storage replacement", () => {
  it.each([["mic"], ["system"], ["mic", "system"]] satisfies TrackKind[][])("keeps each selected source and metadata for %s", async (...sources) => {
    const f = fixture(sources);
    await f.storage().schedule();
    const result = f.list()[0]!;
    expect(result.audioStorage).toBe("compact");
    expect(result.tracks.map((t) => t.fileName)).toEqual(sources.map((s) => s + ".m4a"));
    expect(result.tracks.map((t) => t.channels)).toEqual(sources.map((s) => s === "mic" ? 1 : 2));
    expect(result.tracks.every((t) => fs.existsSync(t.filePath))).toBe(true);
    expect(f.wavs.some(fs.existsSync)).toBe(false);
    expect(result).toMatchObject({ transcripts: f.row.transcripts, meeting: f.row.meeting, durationMs: 2000, fileSizeBytes: 100 * sources.length });
    expect(f.publish).toHaveBeenCalledOnce();
  });

  it("retains both originals when the second encoder fails; a new worker can retry", async () => {
    const f = fixture();
    f.encode.mockImplementationOnce(async (_i, output) => { fs.writeFileSync(output, Buffer.alloc(100)); return 100; });
    f.encode.mockRejectedValueOnce(new Error("encoding interrupted"));
    await f.storage().schedule();
    expect(f.list()[0]?.audioStorage).toBe("wav");
    expect(f.wavs.every(fs.existsSync)).toBe(true);
    expect(f.publish).not.toHaveBeenCalled();
    await f.storage().schedule();
    expect(f.list()[0]?.audioStorage).toBe("compact");
  });

  it("retains originals if metadata commit fails after publishing encoded files", async () => {
    const f = fixture();
    f.save.mockImplementationOnce(() => { throw new Error("disk full"); });
    await f.storage().schedule();
    expect(f.wavs.every(fs.existsSync)).toBe(true);
    expect(f.publish).not.toHaveBeenCalled();
    expect(f.list()[0]?.audioStorage).toBe("wav");
    await f.storage().schedule();
    expect(f.wavs.some(fs.existsSync)).toBe(false);
  });

  it("recovers after metadata was committed but the worker stopped before WAV cleanup", async () => {
    const f = fixture();
    f.publish.mockImplementationOnce(() => { throw new Error("stop at commit"); });
    await f.storage().schedule();
    expect(f.wavs.every(fs.existsSync)).toBe(true);
    expect(f.list()[0]?.audioStorage).toBe("compact");
    await f.storage().schedule();
    expect(f.wavs.some(fs.existsSync)).toBe(false);
  });

  it("does not delete an original replaced during asynchronous encoding", async () => {
    const f = fixture(["mic"]);
    f.encode.mockImplementationOnce(async (input, output) => {
      fs.renameSync(input, input + ".saved");
      tone(input, 1);
      fs.writeFileSync(output, Buffer.alloc(100));
      return 100;
    });
    await f.storage().schedule();
    expect(f.list()[0]?.audioStorage).toBe("wav");
    expect(f.wavs.every(fs.existsSync)).toBe(true);
    expect(f.publish).not.toHaveBeenCalled();
  });

  it("keeps recovered WAV when a compact file is changed at the same size", async () => {
    const f = fixture(["system"]);
    f.publish.mockImplementationOnce(() => { throw new Error("stop at commit"); });
    await f.storage().schedule();
    const compact = f.list()[0]?.tracks[0]?.filePath;
    if (!compact) throw new Error("expected compact track");
    const replaced = compact + ".prior";
    fs.renameSync(compact, replaced);
    fs.writeFileSync(compact, Buffer.alloc(100, 1));
    await f.storage().schedule();
    expect(f.wavs.every(fs.existsSync)).toBe(true);
    expect(fs.existsSync(replaced)).toBe(true);
  });

  it("does not delete an unrelated WAV installed after compaction was committed", async () => {
    const f = fixture(["mic"]);
    f.publish.mockImplementationOnce(() => { throw new Error("stop at commit"); });
    await f.storage().schedule();
    const original = f.wavs[0]!;
    fs.renameSync(original, original + ".prior");
    tone(original, 1);
    await f.storage().schedule();
    expect(fs.existsSync(original)).toBe(true);
  });

  it("does not replace partial, legacy, busy or symlinked recordings", async () => {
    const f = fixture();
    f.row.incompleteAudio = true;
    await f.storage().schedule();
    delete f.row.incompleteAudio;
    delete f.row.audioStorage;
    await f.storage().schedule();
    f.row.audioStorage = "wav";
    f.busy.mockReturnValueOnce(true);
    await f.storage().schedule();
    const wav = f.wavs[0]!;
    const original = wav + ".keep";
    fs.renameSync(wav, original);
    fs.symlinkSync(original, wav);
    await f.storage().schedule();
    expect(f.encode).not.toHaveBeenCalled();
    expect(fs.existsSync(original)).toBe(true);
  });
});

describe("30-day audio retention", () => {
  const cutoff = Date.parse("2026-01-31T00:00:00Z");
  function always(day: number) { return () => day; }
  function complete(row: RecordingMetadata) {
    row.transcripts = { mic: "Microphone transcript", system: "System transcript" };
    row.formattedDictation = "Formatted local text";
    row.lastTranscriptAt = "2026-01-01T01:00:00Z";
  }

  it("deletes audio at the 30-day boundary without deleting clips, notes or any saved text", async () => {
    const f = fixture();
    complete(f.row);
    const text = join(f.row.filePath, "system-transcription.txt");
    fs.writeFileSync(text, "System transcript");
    await f.storage(always(cutoff - 1)).schedule();
    const compressed = f.list()[0]!;
    expect(compressed.audioStorage).toBe("compact");
    await f.storage(always(cutoff - 1)).schedule();
    expect(compressed.tracks.every((track) => fs.existsSync(track.filePath))).toBe(true);
    await f.storage(always(cutoff)).schedule();
    expect(compressed.tracks.some((track) => fs.existsSync(track.filePath))).toBe(false);
    expect(fs.readFileSync(text, "utf8")).toBe("System transcript");
    expect(f.list()[0]).toMatchObject({
      audioStorage: "expired", fileSizeBytes: 0, createdAt: f.row.createdAt,
      durationMs: f.row.durationMs, formattedDictation: f.row.formattedDictation,
      meeting: f.row.meeting, transcripts: f.row.transcripts,
    });
  });

  it.each(["compact", "expiring"] as const)("keeps updated audio in the %s state while another recording encodes", async (state) => {
    const f = fixture(["mic"]);
    complete(f.row);
    await f.storage(always(cutoff - 1)).schedule();
    const clip = f.list()[0];
    if (clip?.audioStorage !== "compact") throw new Error("Expected a compact recording");
    clip.audioStorage = state;
    f.list().unshift(fixture(["mic"], "new").row);
    const updated: RecordingMetadata = {
      ...clip, audioStorage: "compact", transcripts: { mic: "Fresh transcript" },
      lastTranscriptAt: new Date(cutoff).toISOString(),
    };
    const encode = f.encode.getMockImplementation();
    if (!encode) throw new Error("Expected a mock encoder");
    f.encode.mockImplementationOnce(async (...args) => {
      const size = await encode(...args);
      f.list()[1] = updated;
      return size;
    });

    await f.storage(always(cutoff)).schedule();
    expect(f.list()[0]?.audioStorage).toBe("compact");
    expect(f.list()[1]).toEqual(updated);
    expect(clip.tracks.every((track) => fs.existsSync(track.filePath))).toBe(true);
  });

  it("keeps older audio with a missing, active, failed or newly completed transcription", async () => {
    const f = fixture();
    complete(f.row);
    await f.storage(always(cutoff - 1)).schedule();
    const clip = f.list()[0]!;
    delete clip.transcripts?.system;
    await f.storage(always(cutoff)).schedule();
    expect(clip.tracks.every((track) => fs.existsSync(track.filePath))).toBe(true);
    complete(clip);
    clip.pendingTranscripts = { system: true };
    await f.storage(always(cutoff)).schedule();
    expect(clip.tracks.every((track) => fs.existsSync(track.filePath))).toBe(true);
    clip.pendingTranscripts = {};
    f.busy.mockReturnValueOnce(true);
    await f.storage(always(cutoff)).schedule();
    expect(clip.tracks.every((track) => fs.existsSync(track.filePath))).toBe(true);
    clip.lastTranscriptAt = new Date(cutoff - 60_000).toISOString();
    await f.storage(always(cutoff)).schedule();
    expect(clip.tracks.every((track) => fs.existsSync(track.filePath))).toBe(true);
  });

  it("protects open playback/export and an unsaved formatted dictation result", async () => {
    const f = fixture(["mic"]);
    complete(f.row);
    f.row.formattedDictationPending = true;
    await f.storage(always(cutoff - 1)).schedule();
    const clip = f.list()[0]!;
    await f.storage(always(cutoff)).schedule();
    expect(clip.tracks.every((track) => fs.existsSync(track.filePath))).toBe(true);
    delete clip.formattedDictationPending;
    f.inUse.mockReturnValueOnce(true);
    await f.storage(always(cutoff)).schedule();
    expect(clip.tracks.every((track) => fs.existsSync(track.filePath))).toBe(true);
    await f.storage(always(cutoff)).schedule();
    expect(f.list()[0]?.audioStorage).toBe("expired");
  });

  it("skips expired history before checking audio but finishes interrupted expiry", async () => {
    const f = fixture(["mic"]);
    await f.storage().schedule();
    const clip = f.list()[0];
    if (clip?.audioStorage !== "compact") throw new Error("Expected a compact recording");
    clip.audioStorage = "expiring";
    const history: RecordingMetadata = {
      ...clip, id: "old", fileName: "old", filePath: join(root, "old"), audioStorage: "expired", fileSizeBytes: 0,
    };
    f.list().unshift(history);
    f.busy.mockClear();
    await f.storage().schedule();
    expect(f.busy).toHaveBeenCalledExactlyOnceWith(clip.id);
    expect(f.list()[0]).toBe(history);
    expect(f.list()[1]?.audioStorage).toBe("expired");
    expect(clip.tracks.some(track => fs.existsSync(track.filePath))).toBe(false);
  });

  it("resumes persisted cleanup after interruption and never deletes a replacement file", async () => {
    const f = fixture();
    complete(f.row);
    await f.storage(always(cutoff - 1)).schedule();
    f.publish.mockImplementationOnce(() => { throw new Error("stopped after metadata commit"); });
    await f.storage(always(cutoff)).schedule();
    const clip = f.list()[0]!;
    expect(clip.audioStorage).toBe("expiring");
    const first = clip.tracks[0]!;
    const second = clip.tracks[1]!;
    fs.unlinkSync(first.filePath); // simulate partial cleanup before restart
    fs.renameSync(second.filePath, second.filePath + ".saved");
    fs.writeFileSync(second.filePath, Buffer.alloc(second.fileSizeBytes));
    await f.storage(always(cutoff)).schedule();
    expect(fs.existsSync(second.filePath)).toBe(true);
    // An interrupted unlink of a missing path is idempotent.
    fs.unlinkSync(second.filePath);
    await f.storage(always(cutoff)).schedule();
    expect(f.list()[0]?.audioStorage).toBe("expired");
    expect(fs.existsSync(second.filePath + ".saved")).toBe(true);
  });

  it("leaves compact files when the write-ahead removal state cannot be saved", async () => {
    const f = fixture(["mic"]);
    complete(f.row);
    await f.storage(always(cutoff - 1)).schedule();
    f.save.mockImplementationOnce(() => { throw new Error("disk full"); });
    await f.storage(always(cutoff)).schedule();
    expect(f.list()[0]?.audioStorage).toBe("compact");
    expect(f.list()[0]?.tracks.every((track) => fs.existsSync(track.filePath))).toBe(true);
  });
});

it.runIf(process.platform === "darwin")("round-trips a stereo sample through Apple AAC and keeps the two distinct pitches", async () => {
  const wav = join(root, "synthetic.wav");
  const compact = join(root, "synthetic.m4a");
  tone(wav, 2);
  const size = await encodeCompactAudio(wav, compact, 2);
  expect(size).toBeLessThan(fs.statSync(wav).size / 6);
  await decodeCompactAudio(compact, async (file) => {
    const info = await inspectPcmWave(file);
    expect(info).toMatchObject({ channels: 2, frames: 96000, rate: 48000 });
    const reader = await fs.promises.open(file, "r");
    try {
      const pcm = await readExactly(reader, info.offset + 24000 * 4, 48000 * 4);
      for (const [channel, pitch] of [440, 660].entries()) {
        let crossings = 0;
        for (let frame = 1; frame < 48000; frame++) {
          if (pcm.readInt16LE(((frame - 1) * 2 + channel) * 2) <= 0 &&
              pcm.readInt16LE((frame * 2 + channel) * 2) > 0) crossings++;
        }
        expect(Math.abs(crossings - pitch)).toBeLessThan(3);
      }
    } finally {
      await reader.close();
    }
  });
});


it.runIf(process.platform === "darwin")("uses real compressed audio with the long-speech chunking path", async () => {
  const original = join(root, "long.wav");
  const compact = join(root, "long.m4a");
  const seconds = 65;
  tone(original, 1, seconds);
  await encodeCompactAudio(original, compact, 1);
  const frames: number[] = [];
  let temporaryWave: string | undefined;
  await expect(decodeCompactAudio(compact, (wave) => {
    temporaryWave = wave;
    return transcribeWav(wave, "en-US", async (chunk) => {
      const pcm = await inspectPcmWave(chunk);
      expect(pcm.channels).toBe(1);
      frames.push(pcm.frames);
      return "recognizer stub";
    });
  })).resolves.toBe("recognizer stub recognizer stub");
  expect(frames).toHaveLength(2);
  expect(frames.reduce((sum, count) => sum + count, 0)).toBe(48_000 * seconds);
  expect(temporaryWave && fs.existsSync(temporaryWave)).toBe(false);
});
