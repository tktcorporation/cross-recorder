import { Effect } from "effect";
import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it, type TestContext, vi } from "vitest";
import type { DictationResult, TranscriptionResult } from "../../shared/types.js";
import { DictationService } from "./DictationService.js";
import { finalizeRecording, startSession, writeChunk } from "./FileService.js";
import { addRecording, getRecordings, updateRecording } from "./RecordingManager.js";
import { startTranscription } from "./TranscriptionService.js";
import { pinPlatform, restorePlatform } from "./testHelpers/platformMock.js";

const home = await vi.hoisted(async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const os = await vi.importActual<typeof import("node:os")>("node:os");
  const path = await vi.importActual<typeof import("node:path")>("node:path");
  return fs.mkdtempSync(path.join(os.tmpdir(), "long-dictation-"));
});
vi.mock("node:os", async (original) => ({
  ...await original<typeof import("node:os")>(), homedir: () => home,
}));
// Local repairs must use the bundled helper, independent of the launch directory.
vi.mock("node:path", async (original) => {
  const path = await original<typeof import("node:path")>();
  return { ...path, resolve(...parts: string[]) {
    return parts[0] === (import.meta.dir ?? import.meta.dirname) && parts[1] === "../../../build/native" &&
        parts[2] === "transcribe-audio"
      ? path.join(home, "app", parts[2])
      : path.resolve(...parts);
  } };
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

async function run<A, E>(effect: Effect.Effect<A, E>) {
  const exit = await Effect.runPromiseExit(effect);
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  return exit.value;
}

function mockSpeechHelper(context: TestContext, body: string) {
  const platform = pinPlatform("darwin");
  const cwd = process.cwd();
  context.onTestFinished(() => {
    process.chdir(cwd);
    restorePlatform(platform);
  });
  process.chdir(home);
  const bin = join(home, "build", "native");
  fs.mkdirSync(bin, { recursive: true });
  const script = `#!/usr/bin/env bun
const local = process.argv[2].startsWith("--local-only=");
if (local !== (import.meta.dir === process.cwd() + "/app")) process.exit(2);
if (local && process.argv.slice(3).join(" ") !== "--language ja-JP --strict-file-locale") process.exit(3);
const file = local ? process.argv[2].slice("--local-only=".length) : process.argv[2];
const pcm = Buffer.from(await Bun.file(file).arrayBuffer()).subarray(44);
const phrases = ["東京駅。", "図書館。", "青い空。"].filter((_, i) => pcm.includes(i + 1));
${body}
if (local) console.error(JSON.stringify({ status: "completed" }));
`;
  const app = join(home, "app");
  fs.mkdirSync(app, { recursive: true });
  for (const directory of [bin, app]) fs.writeFileSync(join(directory, "transcribe-audio"), script, { mode: 0o755 });
}

it("recovers the middle phrase in dictation and Library and preserves the full text if a retry fails", async (context) => {
  // The recognizer loses the start of a two-minute request and reports no speech
  // for the middle chunk until it is split into shorter requests.
  // Each phrase is identifiable from the PCM, independent of call order and filenames.
  mockSpeechHelper(context, `
const seconds = pcm.length / 32000;
if (phrases.length === 1 && pcm.includes(2)) {
  if (seconds > 30) {
    console.error(JSON.stringify({ error: "No speech detected", reason: "no-speech", onDevice: true }));
    process.exit(1);
  }
  if (await Bun.file("fail-middle").exists()) process.exit(1);
}
console.log(seconds > 60 ? phrases.at(-1) : phrases.join(""));
`);

  const id = "two-minutes";
  const config = {
    sampleRate: 16_000, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null,
  };
  const second = config.sampleRate * 2;
  const pcm = Buffer.alloc(120 * second);
  for (const [index, time] of [1, 60, 118].entries()) {
    pcm.fill(index + 1, time * second, (time + 1) * second);
  }
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", pcm));
  const saved = await run(finalizeRecording(id, config, { mic: 1, system: 0 }));
  expect(saved.durationMs).toBe(120_000);
  await run(addRecording(saved));

  const full = "東京駅。図書館。青い空。";
  const txt = join(saved.filePath, "mic-transcription.txt");
  async function expectFullRecording() {
    const recording = (await run(getRecordings())).find(row => row.id === id);
    expect(recording?.transcription).toEqual({ status: "done", trackKind: "mic", text: full });
    expect(recording?.transcripts?.mic).toBe(full);
    expect(fs.readFileSync(txt, "utf8")).toBe(full);
    expect(fs.readFileSync(join(saved.filePath, "mic.wav")).subarray(44).equals(pcm)).toBe(true);
  }

  const insert = vi.fn(async () => "inserted");
  const service = new DictationService(() => ({ insert, cancel: vi.fn() }));
  context.onTestFinished(() => service.discardCurrentSession());
  const job = service.begin();
  await job.startupSettled;
  const result = await new Promise<DictationResult>((resolve) => {
    expect(service.requestTranscriptionAndInsertion(job.token, id, resolve)).toBe(true);
  });
  expect(result).toMatchObject({ status: "inserted", text: full, raw: full });
  expect(insert).toHaveBeenCalledExactlyOnceWith(full);
  await expectFullRecording();

  // Reproduce the saved suffix from an older client, with the same intact audio.
  const suffix = "青い空。";
  fs.writeFileSync(txt, suffix);
  await run(updateRecording(id, {
    transcription: { status: "done", text: suffix }, transcripts: { mic: suffix },
  }));
  const retry = () => new Promise<TranscriptionResult>((resolve) => {
    startTranscription(id, "mic", (status) => {
      if (status.status !== "transcribing") resolve(status);
    }, { allowNativeFallback: false });
  });
  expect(await retry()).toEqual({ status: "done", trackKind: "mic", text: full });
  await expectFullRecording();

  fs.writeFileSync("fail-middle", "");
  expect(await retry()).toMatchObject({ status: "error", trackKind: "mic" });
  await expectFullRecording();
  expect(insert).toHaveBeenCalledOnce();
});

it("saves both sides of an eight-minute dictation and retries only the missing audio", async (context) => {
  mockSpeechHelper(context, `
import { appendFileSync } from "node:fs";
if (await Bun.file("wrong-language").exists()) {
  if (local) {
    console.error(JSON.stringify({ error: "Wrong language", reason: "language" }));
    process.exit(1);
  }
  console.log("Unrelated speech");
  process.exit(0);
}
if (await Bun.file("retry-middle").exists()) {
  appendFileSync("retried", JSON.stringify([pcm.indexOf(2), pcm.length]) + "\\n");
} else if (pcm.includes(2)) {
  console.error(JSON.stringify({ error: "No speech detected", reason: "no-speech", onDevice: true }));
  process.exit(1);
}
console.log(phrases.join(""));
`);
  const id = "eight-minutes";
  const config = {
    sampleRate: 48_000, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null,
  };
  const second = config.sampleRate * 2;
  const pcm = Buffer.alloc(486_768 * second / 1000);
  const middle = 210;
  for (const [index, time] of [1, middle, 485].entries()) {
    pcm.fill(index + 1, time * second, (time + 1) * second);
  }
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", pcm));
  const recording = await run(finalizeRecording(id, config, { mic: 1, system: 0 }));
  expect(recording.durationMs).toBe(486_768);
  await run(addRecording({
    ...recording, audioStorage: "wav", formattedDictationPending: true, pendingTranscripts: { mic: true },
  }));
  const read = async () => (await run(getRecordings())).find(row => row.id === id);
  const txt = join(recording.filePath, "mic-transcription.txt");
  const open = vi.fn(() => null);
  const copy = vi.fn(() => true);
  const library = vi.fn();
  const service = new DictationService(open);
  const { token } = service.begin(performance.now(), true);
  context.onTestFinished(() => service.discard(token));
  const result = await new Promise<DictationResult>(resolve => {
    expect(service.requestTranscriptionAndInsertion(token, id, resolve, library, undefined, copy)).toBe(true);
  });
  expect(result).toEqual({ token, recordingId: id, status: "error", reason: "incomplete", text: "" });
  service.pasteLast();
  expect(open).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
  const partial = await read();
  const text = fs.readFileSync(txt, "utf8");
  expect(text).toMatch(/^東京駅。\[\d\d:\d\d–\d\d:\d\d 未認識\]青い空。$/);
  expect(partial?.meeting).toBeUndefined();
  expect(partial?.pendingTranscripts).toEqual({ mic: true });
  expect(partial?.transcripts).toEqual({ mic: text });
  expect(partial?.transcription).toEqual({ status: "done", text, trackKind: "mic", incomplete: true });
  expect(library).toHaveBeenCalledExactlyOnceWith({
    ...partial?.transcription, segments: partial?.transcriptSegments?.mic, micRepair: partial?.meetingRepairs?.mic,
  });
  const gaps = partial?.meetingRepairs?.mic?.plan.gaps;
  expect(gaps).toHaveLength(1);
  const gap = gaps?.[0];
  if (!gap) throw new Error("Missing saved gap");
  expect(gap.startFrame).toBeLessThanOrEqual(middle * config.sampleRate);
  expect(gap.endFrame).toBeGreaterThanOrEqual((middle + 1) * config.sampleRate);

  const retry = () => new Promise<TranscriptionResult>(resolve => {
    startTranscription(id, "mic", status => {
      if (status.status !== "transcribing") resolve(status);
    }, { allowNativeFallback: false });
  });
  expect(await retry()).toMatchObject({ status: "error", error: expect.stringContaining("No additional speech") });
  expect(await read()).toEqual(partial);
  expect(fs.readFileSync(txt, "utf8")).toBe(text);

  // Missing timing metadata forces a full pass but never relaxes local recognition.
  await run(updateRecording(id, { transcriptSegments: undefined }));
  fs.writeFileSync("wrong-language", "");
  expect(await retry()).toMatchObject({ status: "error", error: expect.stringContaining("Wrong language") });
  expect((await read())?.transcripts?.mic).toEqual(text);
  expect(fs.readFileSync(txt, "utf8")).toBe(text);
  fs.unlinkSync("wrong-language");
  await run(updateRecording(id, { transcriptSegments: partial?.transcriptSegments }));

  fs.writeFileSync("retry-middle", "");
  const full = { status: "done", trackKind: "mic", text: "東京駅。図書館。青い空。" };
  expect(await retry()).toEqual(full);
  expect(JSON.parse(fs.readFileSync("retried", "utf8"))).toEqual([
    middle * second - gap.startFrame * 2, (gap.endFrame - gap.startFrame) * 2,
  ]);
  const complete = await read();
  expect(complete?.transcription).toEqual(full);
  expect(complete?.pendingTranscripts).toEqual({});
  expect(complete?.meetingRepairs).toBeUndefined();
  expect(complete?.transcriptSegments).toBeUndefined();
  expect(fs.readFileSync(txt, "utf8")).toBe(full.text);
  expect(fs.readFileSync(join(recording.filePath, "mic.wav")).subarray(44).equals(pcm)).toBe(true);
  expect(open).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
});
