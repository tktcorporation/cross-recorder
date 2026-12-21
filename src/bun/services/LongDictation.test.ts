import { Effect } from "effect";
import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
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
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

async function run<A, E>(effect: Effect.Effect<A, E>) {
  const exit = await Effect.runPromiseExit(effect);
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  return exit.value;
}

it("recovers the middle phrase in dictation and Library and preserves the full text if a retry fails", async (context) => {
  const platform = pinPlatform("darwin");
  const cwd = process.cwd();
  context.onTestFinished(() => {
    process.chdir(cwd);
    restorePlatform(platform);
  });
  process.chdir(home);
  const bin = join(home, "build", "native");
  fs.mkdirSync(bin, { recursive: true });
  // The recognizer loses the start of a two-minute request and reports no speech
  // for the middle chunk until it is split into shorter requests.
  // Each phrase is identifiable from the PCM, independent of call order and filenames.
  fs.writeFileSync(join(bin, "transcribe-audio"), `#!/usr/bin/env bun
const pcm = Buffer.from(await Bun.file(process.argv[2]).arrayBuffer()).subarray(44);
const phrases = ["東京駅。", "図書館。", "青い空。"].filter((_, i) => pcm.includes(i + 1));
const seconds = pcm.length / 32000;
if (phrases.length === 1 && pcm.includes(2)) {
  if (seconds > 30) {
    console.error(JSON.stringify({ error: "No speech detected", reason: "no-speech", onDevice: true }));
    process.exit(1);
  }
  if (await Bun.file("fail-middle").exists()) process.exit(1);
}
console.log(seconds > 60 ? phrases.at(-1) : phrases.join(""));
`, { mode: 0o755 });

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
    const [recording] = await run(getRecordings());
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
