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
    expect((await readFile(part)).subarray(44).equals(pcm.subarray(0, 40 * rate * 2))).toBe(true);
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
