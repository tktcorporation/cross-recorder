import { existsSync } from "node:fs";
import { expect, it, vi, type TestContext } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMeetingPreview } from "./MeetingPreview.js";
import { pcmWaveHeader } from "./PcmWave.js";
import { NoSpeechError, transcribeMeetingWav, transcribeWav } from "./SpeechChunks.js";

it("reuses only the completed local prefix and still recognizes the end of a meeting", async context => {
  const dir = await mkdtemp(join(tmpdir(), "preview-test-"));
  const rate = 8000;
  const pcm = Buffer.alloc(65 * rate * 2, 7);
  const file = join(dir, "mic.wav");
  await writeFile(file, Buffer.concat([pcmWaveHeader(1, rate, pcm.length), pcm]));
  const tick = vi.spyOn(globalThis, "setInterval");
  const recognize = vi.fn(async (part: string) => {
    expect((await readFile(part)).subarray(44).equals(pcm.subarray(0, 39.9 * rate * 2))).toBe(true);
    return "opening";
  });
  const preview = createMeetingPreview({ recognize, onRelease: vi.fn() });
  context.onTestFinished(async () => {
    tick.mockRestore();
    preview.discard("a");
    await rm(dir, { recursive: true, force: true });
  });
  preview.start("a", dir, { sampleRate: rate, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null }, [{ trackKind: "mic", channels: 1 }], "en");
  const run = tick.mock.calls.at(-1)?.[0];
  if (typeof run !== "function") throw new Error("Missing preview timer");
  run();
  run();
  await vi.waitFor(() => expect(recognize).toHaveResolvedWith("opening"), { timeout: 10000 });
  preview.finish("a");
  const cache = preview.take("a", "mic", "en");
  expect(cache?.size).toBe(1);
  expect(preview.has("a")).toBe(false);
  const finish = vi.fn(async () => "closing");
  const result = await transcribeMeetingWav(file, "en", finish, cache);
  expect(result.text).toBe("opening closing");
  expect(finish).toHaveBeenCalledOnce();
  expect(recognize).toHaveBeenCalledOnce();
});

it("starts each preview at exactly 44 seconds and reuses cuts at the far edge of the pause search", async context => {
  const dir = await mkdtemp(join(tmpdir(), "preview-window-"));
  const file = join(dir, "mic.wav");
  const rate = 100;
  const second = rate * 2;
  const pcm = Buffer.alloc(100 * second, 7);
  const cut = 439 * second / 10;
  // Only the last 200 ms window is quiet. Its midpoint becomes the next offset.
  for (const offset of [0, cut]) pcm.fill(0, offset + cut - second / 10, offset + 44 * second);
  const wav = Buffer.concat([pcmWaveHeader(1, rate, pcm.length), pcm]);
  const timer = vi.spyOn(globalThis, "setInterval");
  const recognize = vi.fn().mockResolvedValueOnce("first").mockResolvedValueOnce("second");
  const preview = createMeetingPreview({ recognize, onRelease: vi.fn() });
  context.onTestFinished(async () => {
    timer.mockRestore();
    preview.discard("window");
    await rm(dir, { recursive: true, force: true });
  });
  preview.start("window", dir, { sampleRate: rate, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null }, [{ trackKind: "mic", channels: 1 }], "en");
  const run = timer.mock.calls.at(-1)?.[0];
  if (typeof run !== "function") throw new Error("Missing preview timer");
  clearInterval(timer.mock.results.at(-1)?.value);
  for (const [index, offset] of [0, cut].entries()) {
    const end = 44 + offset + 44 * second;
    await writeFile(file, wav.subarray(0, end - 2));
    await run();
    expect(recognize).toHaveBeenCalledTimes(index);
    await writeFile(file, wav.subarray(0, end));
    await run();
    expect(recognize).toHaveBeenCalledTimes(index + 1);
  }
  await writeFile(file, wav);
  preview.finish("window");
  const cache = preview.take("window", "mic", "en");
  const finish = vi.fn(async (part: string) => {
    expect((await readFile(part)).subarray(44)).toEqual(pcm.subarray(2 * cut));
    return "closing";
  });
  expect(await transcribeWav(file, "en", finish, cache)).toBe("first second closing");
  expect(finish).toHaveBeenCalledOnce();
});

it("aborts an in-flight local request and removes its temporary WAV on stop", async context => {
  const dir = await mkdtemp(join(tmpdir(), "preview-stop-"));
  const tick = vi.spyOn(globalThis, "setInterval");
  const started = Promise.withResolvers<{ file: string; signal: AbortSignal }>();
  const preview = createMeetingPreview({
    recognize: (file, _language, signal) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      started.resolve({ file, signal });
    }),
    onRelease: vi.fn(),
  });
  context.onTestFinished(async () => {
    tick.mockRestore();
    preview.discard("b");
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, "mic.wav"), Buffer.alloc(46 * 8000 * 2, 8));
  preview.start("b", dir, { sampleRate: 8000, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null }, [{ trackKind: "mic", channels: 1 }], "en");
  const run = tick.mock.calls.at(-1)?.[0];
  if (typeof run !== "function") throw new Error("Missing preview timer");
  run();
  const { file, signal } = await started.promise;
  preview.quiesce("b");
  expect(signal.aborted).toBe(false);
  preview.finish("b");
  expect(signal.aborted).toBe(true);
  expect(preview.has("b")).toBe(false);
  await vi.waitFor(() => expect(existsSync(file)).toBe(false), { timeout: 10000 });
});

async function startHour(context: TestContext, preview: ReturnType<typeof createMeetingPreview>) {
  const dir = await mkdtemp(join(tmpdir(), "preview-listening-"));
  const rate = 100; // Small synthetic PCM. Flat energy gives 39.9s cuts.
  const tracks = [{ trackKind: "mic", channels: 1 }, { trackKind: "system", channels: 2 }] as const;
  context.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  for (const { trackKind, channels } of tracks) {
    const pcm = Buffer.alloc(3600 * rate * channels * 2, 7);
    await writeFile(join(dir, trackKind + ".wav"), Buffer.concat([pcmWaveHeader(channels, rate, pcm.length), pcm]));
  }
  const timer = vi.spyOn(globalThis, "setInterval");
  context.onTestFinished(() => {
    timer.mockRestore();
    preview.discard("hour");
  });
  preview.start("hour", dir, { sampleRate: rate, channels: 2, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: true, micDeviceId: null }, [...tracks], "en");
  const run = timer.mock.calls.at(-1)?.[0];
  if (typeof run !== "function") throw new Error("Missing preview timer");
  clearInterval(timer.mock.results.at(-1)?.value);
  return { run, file: join(dir, "system.wav") };
}

it("keeps a result completed during save without starting another track or tick", async context => {
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<string>();
  const recognize = vi.fn(() => {
    started.resolve();
    return result.promise;
  });
  const preview = createMeetingPreview({ recognize, onRelease: vi.fn() });
  const { run } = await startHour(context, preview);
  const pending = run();
  await started.promise;
  preview.quiesce("hour");
  result.resolve("opening");
  await pending;
  await run();
  expect(recognize).toHaveBeenCalledOnce();
  expect(preview.take("hour", "mic", "en")).toBeUndefined();
  preview.finish("hour");
  expect(preview.take("hour", "mic", "en")?.get(0)?.result).toBe("opening");
  expect(preview.has("hour")).toBe(false);
});

it("does not start recognition if saving begins during the file read", async context => {
  const recognize = vi.fn(async () => "late");
  const preview = createMeetingPreview({ recognize, onRelease: vi.fn() });
  const { run } = await startHour(context, preview);
  const pending = run();
  preview.quiesce("hour");
  await pending;
  preview.finish("hour");
  expect(recognize).not.toHaveBeenCalled();
  expect(preview.has("hour")).toBe(false);
});

it("stops both inputs when local recognition is unavailable", async context => {
  const recognize = vi.fn().mockRejectedValue(new Error("Not authorized"));
  const preview = createMeetingPreview({ recognize, onRelease: vi.fn() });
  const { run } = await startHour(context, preview);
  await run();
  await run();
  expect(recognize).toHaveBeenCalledOnce();
  preview.finish("hour");
  expect(preview.has("hour")).toBe(false);
});

it("keeps up with the system track for an hour of listening and retries only missing speech and the tail", async context => {
  let systemParts = 0;
  const preview = createMeetingPreview({
    recognize: async file => {
      const channels = (await readFile(file)).readUInt16LE(22);
      if (channels === 1) throw new NoSpeechError("Listening", true);
      const part = systemParts++;
      if (part === 13) throw new NoSpeechError("Gap around 520s", true);
      return "turn-" + part;
    },
    onRelease: vi.fn(),
  });
  const { run, file } = await startHour(context, preview);
  for (let i = 0; i < 90; i++) await run();
  preview.finish("hour");
  expect(systemParts).toBe(90);
  expect(preview.take("hour", "mic", "en")).toBeUndefined();
  const cache = preview.take("hour", "system", "en");
  expect(cache?.size).toBe(89);
  const finish = vi.fn().mockResolvedValueOnce("recovered").mockResolvedValueOnce("closing");
  const result = await transcribeMeetingWav(file, "en", finish, cache);
  expect(finish).toHaveBeenCalledTimes(2);
  expect(result.segments?.[13]).toEqual({ atMs: 518700, text: "recovered" });
  expect(result.segments?.at(-1)).toEqual({ atMs: 3591000, text: "closing" });
  const expected = Array.from({ length: 90 }, (_, i) => i === 13 ? "recovered" : "turn-" + i);
  expect(result.text).toBe([...expected, "closing"].join(" "));
}, 30000);
