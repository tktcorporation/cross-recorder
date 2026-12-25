import { describe, it, expect, afterAll, afterEach, vi } from "vitest";
import { Effect } from "effect";
import * as fs from "node:fs";
import * as path from "node:path";
import { APP_DATA_DIR, DOWNLOADS_DIR, RECORDINGS_DIR } from "../../shared/constants.js";
import { encodeMp3 } from "../../mainview/audio/AudioExporter.js";
import type { RecordingConfig } from "../../shared/types.js";
import {
  saveExport,
  saveMinutesDownload,
  startSession,
  hasActiveRecording,
  writeChunkSync,
  writeChunk,
  finalizeRecording,
  cancelSession,
  clampChunkForTrack,
  isCheckpointDue,
  MAX_WAV_DATA_SIZE,
  HEADER_CHECKPOINT_INTERVAL_MS,
} from "./FileService.js";

const testHome = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  return mkdtempSync(join(tmpdir(), "cross-recorder-fileservice-"));
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    closeSync: vi.fn(actual.closeSync),
    writeSync: vi.fn(actual.writeSync),
    renameSync: vi.fn(actual.renameSync),
    rmSync: vi.fn(actual.rmSync),
  };
});

vi.mock("node:os", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:os")>(),
  homedir: () => testHome,
}));

const recordingsDir = path.join(testHome, APP_DATA_DIR, RECORDINGS_DIR);

afterAll(() => fs.rmSync(testHome, { recursive: true, force: true }));

const config: RecordingConfig = {
  sampleRate: 48000,
  channels: 1,
  bitDepth: 16,
  micEnabled: true,
  systemAudioEnabled: false,
  micDeviceId: null,
};

/**
 * テストで Effect を実行するためのヘルパー。
 * Effect.runPromise は素の reject で失敗を伝えるが、oxlint のカスタムルール
 * (effect/no-runpromise-without-catch) がサービス層での素の runPromise を
 * 禁止しているため、runPromiseExit で結果を受け取り、失敗時はテストが
 * わかりやすく落ちるよう明示的に throw する。
 */
async function runOrThrow<A, E>(effect: Effect.Effect<A, E>): Promise<A> {
  const exit = await Effect.runPromiseExit(effect);
  if (exit._tag === "Failure") {
    throw new Error(`Effect failed: ${String(exit.cause)}`);
  }
  return exit.value;
}

/** WAV ヘッダーの data サブチャンクサイズ (offset 40, 32bit LE) を直接読む。 */
function readDataSizeFromHeader(filePath: string): number {
  return fs.readFileSync(filePath).readUInt32LE(40);
}

describe("saveExport", () => {
  it("rejects WAV bytes even if the request says MP3", async () => {
    const result = await Effect.runPromiseExit(saveExport("uncompressed", "mp3", Buffer.from("RIFF....WAVE")));
    expect(result._tag).toBe("Failure");
    expect(fs.existsSync(path.join(testHome, DOWNLOADS_DIR, "uncompressed.mp3"))).toBe(false);
  });

  it("writes MP3 bytes to Downloads", async () => {
    const samples = new Float32Array(1152);
    const mp3 = Buffer.from(encodeMp3({
      sampleRate: 48000, numberOfChannels: 1, length: samples.length,
      getChannelData: () => samples,
    }));
    const { filePath } = await runOrThrow(saveExport("clip", "mp3", mp3));
    expect(filePath).toBe(path.join(testHome, DOWNLOADS_DIR, "clip.mp3"));
    expect(fs.readFileSync(filePath)).toEqual(mp3);
  });
});

describe("FileService — pure helpers", () => {
  describe("clampChunkForTrack", () => {
    it("returns the full chunk length when well under the limit", () => {
      expect(clampChunkForTrack(0, 1000, 10_000)).toBe(1000);
    });

    it("truncates the chunk to exactly fill the remaining space", () => {
      expect(clampChunkForTrack(9990, 100, 10_000)).toBe(10);
    });

    it("returns 0 once the track is already at the limit", () => {
      expect(clampChunkForTrack(10_000, 100, 10_000)).toBe(0);
    });

    it("returns 0 if bytesWritten somehow already exceeds the limit", () => {
      expect(clampChunkForTrack(10_050, 100, 10_000)).toBe(0);
    });

    it("clamps at the real MAX_WAV_DATA_SIZE boundary (32-bit WAV limit)", () => {
      expect(clampChunkForTrack(MAX_WAV_DATA_SIZE - 5, 10)).toBe(5);
      expect(clampChunkForTrack(MAX_WAV_DATA_SIZE, 10)).toBe(0);
    });

    it("does not truncate a chunk that fits, even if its length isn't a multiple of frameSize", () => {
      // frameSize alignment must only apply to the truncation boundary,
      // never to a normal write — otherwise every non-frame-aligned chunk
      // from the native capture path would silently lose bytes.
      expect(clampChunkForTrack(0, 7, 10_000, 4)).toBe(7);
    });

    it("aligns the cumulative data size to a whole sample frame", () => {
      // 既存の累計 9990 bytes はフレーム途中。残り 10 bytes を保存すると
      // 累計が 10000 bytes (4 の倍数) になり、完成したフレームで終了できる。
      expect(clampChunkForTrack(9990, 100, 10_000, 4)).toBe(10);
    });

    it("returns exactly the remaining bytes when they already land on a frame boundary", () => {
      expect(clampChunkForTrack(9988, 100, 10_000, 4)).toBe(12);
    });

    it("finishes the cumulative sample frame when native chunks split a frame", () => {
      expect(clampChunkForTrack(7, 8, 15, 4)).toBe(5);
    });
  });

  describe("isCheckpointDue", () => {
    it("is not due before the interval elapses", () => {
      expect(isCheckpointDue(1000, 1000 + HEADER_CHECKPOINT_INTERVAL_MS - 1)).toBe(false);
    });

    it("is due exactly at the interval boundary", () => {
      expect(isCheckpointDue(1000, 1000 + HEADER_CHECKPOINT_INTERVAL_MS)).toBe(true);
    });

    it("is due once the interval has elapsed", () => {
      expect(isCheckpointDue(1000, 1000 + HEADER_CHECKPOINT_INTERVAL_MS + 500)).toBe(true);
    });
  });
});

describe("FileService — session lifecycle (real filesystem)", () => {
  const createdDirs: string[] = [];

  function trackForCleanup(dir: string) {
    createdDirs.push(dir);
  }

  afterEach(() => {
    vi.useRealTimers();
    for (const dir of createdDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const both = [{ trackKind: "mic" as const, channels: 1 }, { trackKind: "system" as const, channels: 2 }];
  const dual = { ...config, systemAudioEnabled: true };

  it.each([1, 2])("releases tracks and allows retry after header %i fails", async (index) => {
    const id = crypto.randomUUID();
    const dir = path.join(recordingsDir, id);
    const close = vi.mocked(fs.closeSync).mockClear();
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    const write = vi.mocked(fs.writeSync);
    if (index === 2) write.mockImplementationOnce(actual.writeSync);
    write.mockImplementationOnce(() => { throw new Error("disk full"); });

    await expect(runOrThrow(startSession(id, dual, both))).rejects.toThrow("FileWriteError");
    expect(hasActiveRecording()).toBe(false);
    expect(close).toHaveBeenCalledTimes(index);
    expect(new Set(close.mock.calls.map(([fd]) => fd)).size).toBe(index);
    expect(fs.existsSync(dir)).toBe(false);

    await runOrThrow(startSession(id, dual, both));
    expect(writeChunkSync(id, "mic", Buffer.alloc(2)).chunkSizeBytes).toBe(2);
    await runOrThrow(cancelSession(id));
  });

  it("keeps an unexpected file when the next track cannot open, even if close fails", async () => {
    const id = crypto.randomUUID();
    const dir = path.join(recordingsDir, id);
    const other = path.join(dir, "system.wav");
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(fs.writeSync).mockImplementationOnce(() => {
      actual.writeFileSync(other, "existing audio");
      return 44;
    });
    const close = vi.mocked(fs.closeSync).mockClear().mockImplementationOnce((fd) => {
      actual.closeSync(fd);
      throw new Error("close failed");
    });

    const result = await runOrThrow(Effect.flip(startSession(id, dual, both)));
    expect(result.reason).toContain("EEXIST");
    expect(close).toHaveBeenCalledOnce();
    expect(hasActiveRecording()).toBe(false);
    expect(fs.existsSync(path.join(dir, "mic.wav"))).toBe(false);
    expect(fs.readFileSync(other, "utf8")).toBe("existing audio");
  });

  it("rejects duplicate tracks and protects previous and active recordings", async () => {
    const id = crypto.randomUUID();
    const dir = path.join(recordingsDir, id);
    await expect(runOrThrow(startSession(id, dual, [...both, ...both]))).rejects.toThrow("FileWriteError");
    expect(fs.existsSync(dir)).toBe(false);
    await runOrThrow(startSession(id, dual, both));
    writeChunkSync(id, "mic", Buffer.from([1, 2]));
    await expect(runOrThrow(startSession(id, dual, both))).rejects.toThrow("FileWriteError");
    writeChunkSync(id, "mic", Buffer.from([3, 4]));
    expect(fs.readFileSync(path.join(dir, "mic.wav")).subarray(44)).toEqual(Buffer.from([1, 2, 3, 4]));
    await runOrThrow(cancelSession(id));

    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "mic.wav"), "recovered");
    await expect(runOrThrow(startSession(id, dual, both))).rejects.toThrow("FileWriteError");
    expect(fs.readFileSync(path.join(dir, "mic.wav"), "utf8")).toBe("recovered");
  });

  it.each(["rename", "remove", "close"])("releases every track exactly once on %s failure", async (failure) => {
    const id = crypto.randomUUID();
    const { filePath } = await runOrThrow(startSession(id, { ...config, systemAudioEnabled: true }, [
      { trackKind: "mic", channels: 1 }, { trackKind: "system", channels: 2 },
    ]));
    trackForCleanup(filePath);
    writeChunkSync(id, "mic", Buffer.alloc(8, 1));
    expect(hasActiveRecording()).toBe(true);
    const fail = () => { throw new Error("disk error"); };
    const close = vi.mocked(fs.closeSync).mockClear();
    if (failure === "rename") vi.mocked(fs.renameSync).mockImplementationOnce(fail);
    if (failure === "remove") vi.mocked(fs.rmSync).mockImplementationOnce(fail);
    if (failure === "close") {
      const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
      close.mockImplementationOnce(fd => {
        actual.closeSync(fd);
        fail();
      });
    }
    const result = failure === "remove"
      ? runOrThrow(cancelSession(id))
      : runOrThrow(finalizeRecording(id, config, { mic: 1, system: 0 }));
    await expect(result).rejects.toThrow("FileWriteError");
    expect(hasActiveRecording()).toBe(false);
    await runOrThrow(cancelSession(id));
    expect(close).toHaveBeenCalledTimes(2);
    expect(close.mock.calls[0]?.[0]).not.toBe(close.mock.calls[1]?.[0]);
    if (failure !== "remove") expect(readDataSizeFromHeader(path.join(filePath, "mic.wav"))).toBe(8);
  });

  it.each(["sync", "effect"] as const)("%s writes notify once at a small cap and preserve the other track", async (entry) => {
    const sessionId = `test-small-cap-${crypto.randomUUID()}`;
    trackForCleanup(path.join(recordingsDir, sessionId));
    const dualConfig = { ...config, channels: 2, systemAudioEnabled: true };
    await runOrThrow(startSession(sessionId, dualConfig, [
      { trackKind: "mic", channels: 1 },
      { trackKind: "system", channels: 2 },
    ], { maxDataSize: 15 }));
    const save = (trackKind: "mic" | "system", chunk: Buffer) => entry === "sync"
      ? Promise.resolve(writeChunkSync(sessionId, trackKind, chunk))
      : runOrThrow(writeChunk(sessionId, trackKind, chunk));

    expect(await save("system", Buffer.alloc(0))).toEqual({ success: true, chunkSizeBytes: 0, limitReached: false });
    // Native stdout may split a sample frame between separate reads.
    expect(await save("system", Buffer.alloc(7, 1))).toEqual({ success: true, chunkSizeBytes: 7, limitReached: false });
    expect(await save("mic", Buffer.alloc(4, 3))).toEqual({ success: true, chunkSizeBytes: 4, limitReached: false });
    expect(await save("system", Buffer.alloc(8, 2))).toEqual({ success: true, chunkSizeBytes: 5, limitReached: true });
    expect(await save("system", Buffer.alloc(8, 9))).toEqual({ success: true, chunkSizeBytes: 0, limitReached: false });
    expect(await save("system", Buffer.alloc(0))).toEqual({ success: true, chunkSizeBytes: 0, limitReached: false });
    expect(await save("mic", Buffer.alloc(6, 4))).toEqual({ success: true, chunkSizeBytes: 6, limitReached: false });

    const metadata = await runOrThrow(finalizeRecording(sessionId, dualConfig, { mic: 2, system: 5 }));
    trackForCleanup(metadata.filePath);
    const systemWav = fs.readFileSync(path.join(metadata.filePath, "system.wav"));
    const micWav = fs.readFileSync(path.join(metadata.filePath, "mic.wav"));
    expect(systemWav.readUInt32LE(40)).toBe(12);
    expect(systemWav.readUInt32LE(4)).toBe(48);
    expect(systemWav.subarray(44)).toEqual(Buffer.concat([Buffer.alloc(7, 1), Buffer.alloc(5, 2)]));
    expect(micWav.readUInt32LE(40)).toBe(10);
    expect(micWav.subarray(44)).toEqual(Buffer.concat([Buffer.alloc(4, 3), Buffer.alloc(6, 4)]));
    expect(metadata.tracks).toHaveLength(2);
  });

  it("notifies on the exact last frame without waiting for another chunk", async () => {
    const sessionId = `test-exact-cap-${crypto.randomUUID()}`;
    trackForCleanup(path.join(recordingsDir, sessionId));
    await runOrThrow(startSession(sessionId, config, [{ trackKind: "mic", channels: 1 }], { maxDataSize: 12 }));
    expect(writeChunkSync(sessionId, "mic", Buffer.alloc(8))).toEqual({ success: true, chunkSizeBytes: 8, limitReached: false });
    expect(writeChunkSync(sessionId, "mic", Buffer.alloc(4))).toEqual({ success: true, chunkSizeBytes: 4, limitReached: true });
    expect(writeChunkSync(sessionId, "mic", Buffer.alloc(2))).toEqual({ success: true, chunkSizeBytes: 0, limitReached: false });
    await runOrThrow(cancelSession(sessionId));
  });

  it("does not treat an empty read as a limit even when no complete frame fits", async () => {
    const sessionId = `test-subframe-cap-${crypto.randomUUID()}`;
    trackForCleanup(path.join(recordingsDir, sessionId));
    await runOrThrow(startSession(sessionId, config, [{ trackKind: "system", channels: 2 }], { maxDataSize: 3 }));
    expect(writeChunkSync(sessionId, "system", Buffer.alloc(0))).toEqual({ success: true, chunkSizeBytes: 0, limitReached: false });
    expect(writeChunkSync(sessionId, "system", Buffer.alloc(4))).toEqual({ success: true, chunkSizeBytes: 0, limitReached: true });
    expect(writeChunkSync(sessionId, "system", Buffer.alloc(1))).toEqual({ success: true, chunkSizeBytes: 0, limitReached: false });
    await runOrThrow(cancelSession(sessionId));
  });

  it("checkpoints the header mid-recording so the file is valid even before finalize (crash resilience)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    const sessionId = `test-checkpoint-${crypto.randomUUID()}`;
    trackForCleanup(path.join(recordingsDir, sessionId));

    await runOrThrow(
      startSession(sessionId, config, [{ trackKind: "mic", channels: 1 }]),
    );

    const chunk1 = Buffer.alloc(100, 1);
    writeChunkSync(sessionId, "mic", chunk1);

    // Immediately after the first chunk, the checkpoint interval has not
    // elapsed yet — the on-disk header should still say 0 bytes.
    const filePath = path.join(recordingsDir, sessionId, "mic.wav");
    expect(readDataSizeFromHeader(filePath)).toBe(0);

    // Advance past the checkpoint interval and write another chunk.
    vi.setSystemTime(HEADER_CHECKPOINT_INTERVAL_MS + 1);
    const chunk2 = Buffer.alloc(50, 2);
    writeChunkSync(sessionId, "mic", chunk2);

    // Without ever calling finalizeRecording, the header on disk must
    // already reflect the real byte count — this is what protects a
    // recording if the process crashes right now.
    expect(readDataSizeFromHeader(filePath)).toBe(
      chunk1.length + chunk2.length,
    );

    await runOrThrow(cancelSession(sessionId));
  });

  it("does not throw on a normal write, and the real size-cap boundary math is covered by the clampChunkForTrack unit tests above (writing 4GiB in a test is impractical)", async () => {
    const sessionId = `test-cap-${crypto.randomUUID()}`;
    trackForCleanup(path.join(recordingsDir, sessionId));

    await runOrThrow(
      startSession(sessionId, config, [{ trackKind: "mic", channels: 1 }]),
    );

    expect(() => writeChunkSync(sessionId, "mic", Buffer.alloc(10))).not.toThrow();

    await runOrThrow(cancelSession(sessionId));
  });

  it("a zero-length chunk is a no-op and does not falsely trigger the size-limit warning", async () => {
    const sessionId = `test-zero-chunk-${crypto.randomUUID()}`;
    trackForCleanup(path.join(recordingsDir, sessionId));

    await runOrThrow(
      startSession(sessionId, config, [{ trackKind: "mic", channels: 1 }]),
    );

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // An empty buffer (e.g. a zero-byte stdout read from the native
    // capture subprocess) must not be mistaken for "track hit the 32-bit
    // size limit" — that would permanently suppress the real warning.
    writeChunkSync(sessionId, "mic", Buffer.alloc(0));
    expect(warnSpy).not.toHaveBeenCalled();

    // A normal write afterward must still work and be recorded correctly.
    const chunk = Buffer.alloc(50, 7);
    writeChunkSync(sessionId, "mic", chunk);

    const metadata = await runOrThrow(
      finalizeRecording(sessionId, config, { mic: 2, system: 0 }),
    );
    trackForCleanup(metadata.filePath);
    expect(readDataSizeFromHeader(path.join(metadata.filePath, "mic.wav"))).toBe(
      chunk.length,
    );

    warnSpy.mockRestore();
  });

  it("finalizeRecording writes the exact final byte count and never throws for a normal track", async () => {
    const sessionId = `test-finalize-${crypto.randomUUID()}`;
    trackForCleanup(path.join(recordingsDir, sessionId));

    await runOrThrow(
      startSession(sessionId, config, [{ trackKind: "mic", channels: 1 }]),
    );

    const chunk1 = Buffer.alloc(200, 3);
    const chunk2 = Buffer.alloc(300, 4);
    writeChunkSync(sessionId, "mic", chunk1);
    writeChunkSync(sessionId, "mic", chunk2);

    const metadata = await runOrThrow(
      finalizeRecording(sessionId, config, { mic: 2, system: 0 }),
    );
    trackForCleanup(metadata.filePath);

    const finalizedPath = path.join(metadata.filePath, "mic.wav");
    expect(readDataSizeFromHeader(finalizedPath)).toBe(
      chunk1.length + chunk2.length,
    );
    expect(metadata.tracks[0]?.fileSizeBytes).toBe(
      44 + chunk1.length + chunk2.length,
    );
  });

  it("finalizeRecording writes the header from session.config, not the caller-supplied config parameter", async () => {
    const sessionId = `test-config-source-${crypto.randomUUID()}`;
    trackForCleanup(path.join(recordingsDir, sessionId));

    await runOrThrow(
      startSession(sessionId, config, [{ trackKind: "mic", channels: 1 }]),
    );

    writeChunkSync(sessionId, "mic", Buffer.alloc(100, 5));

    // A config that disagrees with what startSession stored — if
    // finalizeRecording used this parameter for the header instead of
    // session.config (the single source of truth checkpointHeaders reads
    // from), the final header would silently diverge from the periodic
    // checkpoints written throughout the recording.
    const divergentConfig: RecordingConfig = { ...config, sampleRate: 44100 };
    const metadata = await runOrThrow(
      finalizeRecording(sessionId, divergentConfig, { mic: 1, system: 0 }),
    );
    trackForCleanup(metadata.filePath);

    const finalizedPath = path.join(metadata.filePath, "mic.wav");
    const headerSampleRate = fs.readFileSync(finalizedPath).readUInt32LE(24);
    expect(headerSampleRate).toBe(config.sampleRate);
  });
});

it("publishes UTF-8 minutes without overwriting an earlier export", async () => {
  const minutes = "[00:00:03] Mic\nお願いします。\n[00:00:06] System audio\nはい。";
  const first = await saveMinutesDownload("Meeting", minutes);
  const second = await saveMinutesDownload("Meeting", "second");
  expect(first.filePath).toBe(path.join(testHome, DOWNLOADS_DIR, "Meeting.txt"));
  expect(second.filePath).toBe(path.join(testHome, DOWNLOADS_DIR, "Meeting (1).txt"));
  expect(fs.readFileSync(first.filePath, "utf8")).toBe(minutes);
});
