import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import * as fs from "node:fs";
import * as path from "node:path";
import { APP_DATA_DIR, RECORDINGS_DIR } from "../../shared/constants.js";
import type { RecordingConfig } from "../../shared/types.js";
import { startSession, writeChunk, finalizeRecording } from "./FileService.js";
import { addRecording, getRecording, getRecordings, updateRecording } from "./RecordingManager.js";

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

  const indexPath = path.join(fixture.home, APP_DATA_DIR, RECORDINGS_DIR, "recordings.json");

  async function recentDictation(duplicate = false) {
    const clip = await saveMic("new", Buffer.alloc(4));
    const older = {
      ...structuredClone(clip), id: duplicate ? clip.id : "old",
      transcripts: { mic: "会議🎙️\n\t\"ここに},[ がある。" + "字".repeat(265_000) },
    };
    const pending = {
      ...clip, audioStorage: "wav" as const, formattedDictationPending: true as const,
      pendingTranscripts: { mic: true as const }, fileName: "声📆 },[",
    };
    fs.writeFileSync(indexPath, JSON.stringify([older], null, 2));
    await run(addRecording(pending));
    return { older, pending };
  }

  it("parses only the fresh mic row for lookup and durable update without sharing mutable objects", async (context) => {
    const { older, pending } = await recentDictation();
    const stored = structuredClone(pending);
    if (!pending.tracks[0]) throw new Error("missing pending microphone");
    pending.tracks[0].fileName = "mutated";
    // The Library can refresh between saving the audio and recognizing it.
    const library = await run(getRecordings());
    expect(library).toEqual([older, stored]);
    if (!library[1]) throw new Error("missing new recording");
    library[1].fileName = "only in the view";
    const parse = vi.spyOn(JSON, "parse");
    context.onTestFinished(() => parse.mockRestore());
    const row = await run(getRecording(pending.id));
    expect(row).toEqual(stored);
    if (!row?.tracks[0]) throw new Error("missing saved microphone");
    row.tracks[0].fileName = "also mutated";
    const patch = { transcripts: { mic: "📆 \n\\\"],こんにちは" }, pendingTranscripts: {} };
    const sync = vi.mocked(fs.fsyncSync);
    sync.mockClear();
    expect(await run(updateRecording(pending.id, patch, true))).toEqual({ ...stored, ...patch });
    expect(sync).toHaveBeenCalledTimes(2);
    expect(parse.mock.calls.some(([json]) => json.length > 256 * 1024)).toBe(false);
    expect(fs.readFileSync(indexPath, "utf8")).toBe(JSON.stringify([older, { ...stored, ...patch }]));
  });

  it.each(["lookup", "update"])("keeps a same-size edit made before %s", async phase => {
    const { older, pending } = await recentDictation();
    if (phase === "update") await run(getRecording(pending.id));
    const edited = {
      ...pending, fileName: "音📆 },[",
      tracks: pending.tracks.map(track => ({ ...track, fileName: "alt.wav" })),
    };
    const previous = { ...older, id: "mod" };
    const replacement = JSON.stringify([previous, edited]);
    const { size, mtime } = fs.statSync(indexPath);
    expect(Buffer.byteLength(replacement)).toBe(size);
    fs.writeFileSync(indexPath, replacement);
    fs.utimesSync(indexPath, mtime, mtime);
    if (phase === "lookup") expect(await run(getRecording(pending.id))).toEqual(edited);
    const patch = { transcripts: { mic: "新しい原文" } };
    expect(await run(updateRecording(pending.id, patch, true))).toEqual({ ...edited, ...patch });
    expect(fs.readFileSync(indexPath, "utf8")).toBe(JSON.stringify([previous, { ...edited, ...patch }]));
  });

  it("retains the first matching id on lookup and update", async () => {
    const { older, pending } = await recentDictation(true);
    expect(await run(getRecording(pending.id))).toEqual(older);
    const patch = { transcripts: { mic: "最初の録音" } };
    await run(updateRecording(pending.id, patch, true));
    expect(await run(getRecordings())).toEqual([{ ...older, ...patch }, pending]);
  });

  it.each(["removed", "corrupt", "expired"])("does not serve or resurrect a %s row", async change => {
    const { pending } = await recentDictation();
    if (change === "expired") {
      const expired = { ...pending, audioStorage: "expired" };
      fs.writeFileSync(indexPath, JSON.stringify([expired]));
      expect(await run(getRecording(pending.id))).toEqual(expired);
      return;
    }
    if (change === "removed") {
      fs.unlinkSync(indexPath);
      expect(await run(getRecording(pending.id))).toBeUndefined();
    } else {
      fs.writeFileSync(indexPath, "[{");
      expect((await Effect.runPromiseExit(getRecording(pending.id)))._tag).toBe("Failure");
    }
    expect((await Effect.runPromiseExit(updateRecording(pending.id, {}, true)))._tag).toBe("Failure");
    if (change === "removed") expect(fs.existsSync(indexPath)).toBe(false);
    else expect(fs.readFileSync(indexPath, "utf8")).toBe("[{");
  });

  it("cleans up a failed durable update and retries from the on-disk row", async () => {
    const { older, pending } = await recentDictation();
    await run(getRecording(pending.id));
    const before = fs.readdirSync(path.dirname(indexPath));
    const patch = { transcripts: { mic: "二度目" } };
    fixture.failRename = true;
    expect((await Effect.runPromiseExit(updateRecording(pending.id, patch, true)))._tag).toBe("Failure");
    fixture.failRename = false;
    expect(fs.readFileSync(indexPath, "utf8")).toBe(JSON.stringify([older, pending]));
    expect(fs.readdirSync(path.dirname(indexPath))).toEqual(before);
    await run(updateRecording(pending.id, patch, true));
    expect(await run(getRecordings())).toEqual([older, { ...pending, ...patch }]);
  });

  it("releases an unused snapshot after the handoff window", async (context) => {
    vi.useFakeTimers();
    const { pending } = await recentDictation();
    vi.advanceTimersByTime(30_001);
    const parse = vi.spyOn(JSON, "parse");
    context.onTestFinished(() => parse.mockRestore());
    expect(await run(getRecording(pending.id))).toEqual(pending);
    expect(parse.mock.calls.some(([json]) => json.length > 256 * 1024)).toBe(true);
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
