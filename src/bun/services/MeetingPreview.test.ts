import { existsSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMeetingPreview } from "./MeetingPreview.js";
import { pcmWaveHeader } from "./PcmWave.js";
import { transcribeMeetingWav } from "./SpeechChunks.js";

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
  preview.finish("b");
  expect(signal.aborted).toBe(true);
  expect(preview.has("b")).toBe(false);
  await vi.waitFor(() => expect(existsSync(file)).toBe(false), { timeout: 10000 });
});
