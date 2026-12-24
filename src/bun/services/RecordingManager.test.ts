import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import * as fs from "node:fs";
import * as path from "node:path";
import { APP_DATA_DIR, RECORDINGS_DIR } from "../../shared/constants.js";
import type { RecordingConfig } from "../../shared/types.js";
import { startSession, writeChunk, finalizeRecording } from "./FileService.js";
import { addRecording, getRecordings, updateRecording } from "./RecordingManager.js";

const fixture = await vi.hoisted(async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const os = await vi.importActual<typeof import("node:os")>("node:os");
  const path = await vi.importActual<typeof import("node:path")>("node:path");
  return {
    home: fs.mkdtempSync(path.join(os.tmpdir(), "recorder-save-")),
    maxWrite: Infinity,
    failRename: false,
  };
});

vi.mock("node:os", () => ({ homedir: () => fixture.home }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    fsyncSync: vi.fn(actual.fsyncSync),
    writeSync(fd: number, buffer: Buffer, offset: number, length: number, position: number) {
      if (fixture.maxWrite === 0) return 0;
      return actual.writeSync(fd, buffer, offset, Math.min(length, fixture.maxWrite), position);
    },
    renameSync(from: string, to: string) {
      if (fixture.failRename) throw new Error("Rename failed");
      actual.renameSync(from, to);
    },
  };
});

const config: RecordingConfig = {
  sampleRate: 48000,
  channels: 1,
  bitDepth: 16,
  micEnabled: true,
  systemAudioEnabled: false,
  micDeviceId: null,
};

async function run<A, E>(effect: Effect.Effect<A, E>) {
  const exit = await Effect.runPromiseExit(effect);
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  return exit.value;
}

async function saveMic(id: string, pcm: Buffer) {
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", pcm));
  return run(finalizeRecording(id, config, { mic: 1, system: 0 }));
}

describe("recording save integrity", () => {
  afterEach(() => {
    fs.rmSync(path.join(fixture.home, APP_DATA_DIR, RECORDINGS_DIR, "recordings.json"), { force: true });
    vi.mocked(fs.fsyncSync).mockReset();
    fixture.maxWrite = Infinity;
    fixture.failRename = false;
    vi.useRealTimers();
  });

  afterAll(() => fs.rmSync(fixture.home, { recursive: true, force: true }));

  it("resumes short writes at the correct WAV and buffer offsets", async () => {
    fixture.maxWrite = 3;
    const pcm = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const clip = await saveMic("short", pcm);
    const wav = fs.readFileSync(path.join(clip.filePath, "mic.wav"));
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readUInt32LE(40)).toBe(pcm.length);
    expect(wav.subarray(44)).toEqual(pcm);
  });

  it("fails a stalled write without advancing the PCM offset", async () => {
    await run(startSession("stall", config, [{ trackKind: "mic", channels: 1 }]));
    fixture.maxWrite = 0;
    const result = await Effect.runPromiseExit(writeChunk("stall", "mic", Buffer.alloc(4)));
    expect(result._tag).toBe("Failure");
    fixture.maxWrite = Infinity;
    await run(writeChunk("stall", "mic", Buffer.alloc(2, 1)));
    const clip = await run(finalizeRecording("stall", config, { mic: 1, system: 0 }));
    const wav = fs.readFileSync(path.join(clip.filePath, "mic.wav"));
    expect(wav.subarray(44)).toEqual(Buffer.alloc(2, 1));
  });

  it("keeps both clips when they finish within the same second", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const first = await saveMic("first", Buffer.alloc(2, 1));
    const second = await saveMic("second", Buffer.alloc(2, 2));
    expect(first.filePath).not.toBe(second.filePath);
    expect(fs.readFileSync(path.join(first.filePath, "mic.wav")).subarray(44)).toEqual(Buffer.alloc(2, 1));
    expect(fs.readFileSync(path.join(second.filePath, "mic.wav")).subarray(44)).toEqual(Buffer.alloc(2, 2));
  });

  it("reports the longer mono track even when stereo has more bytes", async () => {
    const dual = { ...config, systemAudioEnabled: true, channels: 2 };
    await run(startSession("dual", dual, [
      { trackKind: "mic", channels: 1 },
      { trackKind: "system", channels: 2 },
    ]));
    await run(writeChunk("dual", "mic", Buffer.alloc(96000)));
    await run(writeChunk("dual", "system", Buffer.alloc(144000)));
    const clip = await run(finalizeRecording("dual", dual, { mic: 1, system: 1 }));
    expect(clip.durationMs).toBe(1000);
  });

  it("syncs the initial dictation markers and rejects an unsynced replacement", async () => {
    const manual = await saveMic("manual", Buffer.alloc(2));
    const dictation = {
      ...await saveMic("shortcut", Buffer.alloc(2)),
      audioStorage: "wav", pendingTranscripts: { mic: true }, formattedDictationPending: true,
    } as const;
    const sync = vi.mocked(fs.fsyncSync);
    sync.mockClear();
    await run(addRecording(manual));
    expect(sync).not.toHaveBeenCalled();
    sync.mockImplementationOnce(() => { throw new Error("Sync failed"); });
    expect((await Effect.runPromiseExit(addRecording(dictation)))._tag).toBe("Failure");
    expect(await run(getRecordings())).toEqual([manual]);

    sync.mockClear();
    await run(addRecording(dictation));
    expect(sync).toHaveBeenCalledTimes(2);
    expect(await run(getRecordings())).toEqual([manual, dictation]);
  });

  it("compacts a legacy index on durable update without changing transcript whitespace or timing", async () => {
    const text = "  発言  1 🎙️\n\t続き　です。  ";
    const meeting = {
      ...await saveMic("meeting", Buffer.alloc(96000)),
      meeting: { startedAtMs: 1700000000000, notes: [{ atMs: 700, text: "確認" }] },
      transcripts: { mic: text },
      transcriptSegments: { mic: [{ atMs: 123, text }] },
    };
    const voice = await saveMic("voice", Buffer.alloc(2));
    const index = path.join(fixture.home, APP_DATA_DIR, RECORDINGS_DIR, "recordings.json");
    const legacy = JSON.stringify([meeting, voice], null, 2);
    fs.writeFileSync(index, legacy);

    const update = { formattedDictation: "一行目\n  二行目" };
    await run(updateRecording(voice.id, update, true));
    const saved = fs.readFileSync(index, "utf8");
    const expected = [meeting, { ...voice, ...update }];
    expect(saved).toBe(JSON.stringify(expected));
    expect(await run(getRecordings())).toEqual(expected);
  });

  it("retains the previous library and cleans up on failed replacement", async () => {
    const first = await saveMic("saved", Buffer.alloc(2));
    const second = await saveMic("pending", Buffer.alloc(2));
    await run(addRecording(first));
    const dir = path.join(fixture.home, APP_DATA_DIR, RECORDINGS_DIR);
    const before = fs.readdirSync(dir).sort();
    fixture.failRename = true;
    expect((await Effect.runPromiseExit(addRecording(second)))._tag).toBe("Failure");
    expect(await run(getRecordings())).toEqual([first]);
    expect(fs.readdirSync(dir).sort()).toEqual(before);
    fixture.failRename = false;
    await run(addRecording(second));
    expect(await run(getRecordings())).toEqual([first, second]);
  });
});
