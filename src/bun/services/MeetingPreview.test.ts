import { existsSync } from "node:fs";
import { expect, it, vi, type TestContext } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMeetingPreview } from "./MeetingPreview.js";
import { inspectPcmWave, pcmWaveHeader } from "./PcmWave.js";
import { NoSpeechError, SpeechSectionError, transcribeMeetingWav, transcribeWav } from "./SpeechChunks.js";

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
  preview.promote("a");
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

it.for(["promotion", "revocation", "take"])("scopes a hinted preview through %s", async (outcome, context) => {
  const dir = await mkdtemp(join(tmpdir(), "preview-dictation-"));
  const timer = vi.spyOn(globalThis, "setInterval");
  const recognize = vi.fn().mockResolvedValueOnce("opening").mockResolvedValueOnce("meeting");
  const onRelease = vi.fn();
  const preview = createMeetingPreview({ recognize, onRelease });
  context.onTestFinished(async () => {
    timer.mockRestore();
    preview.discard("clip");
    await rm(dir, { recursive: true, force: true });
  });
  const scope = new AbortController();
  const get = () => ["SyntheticTerm"];
  await writeFile(join(dir, "mic.wav"), Buffer.alloc(46 * 100 * 2, 8));
  preview.start("clip", dir, { sampleRate: 100, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null }, [{ trackKind: "mic", channels: 1 }], "en",
    { terms: { get, signal: scope.signal } });
  const run = timer.mock.calls.at(-1)?.[0];
  if (typeof run !== "function") throw new Error("Missing preview timer");
  await run();
  expect(recognize).toHaveBeenCalledExactlyOnceWith(expect.any(String), "en", expect.any(AbortSignal),
    { speechTranscriber: false, getTerms: get });
  if (outcome === "promotion") {
    preview.promote("clip");
    scope.abort();
    const next = timer.mock.calls.at(-1)?.[0];
    if (typeof next !== "function" || next === run) throw new Error("Missing meeting timer");
    await next();
    expect(recognize).toHaveBeenLastCalledWith(expect.any(String), "en", expect.any(AbortSignal), undefined);
    preview.finish("clip");
    expect(preview.take("clip", "mic", "en")?.get(0)?.result).toBe("meeting");
    return;
  }
  preview.quiesce("clip");
  preview.promote("clip");
  expect(timer.mock.calls.at(-1)?.[0]).toBe(run);
  preview.finish("clip");
  if (outcome === "revocation") {
    scope.abort();
    expect(preview.has("clip")).toBe(false);
    expect(onRelease).toHaveBeenCalledOnce();
    return;
  }
  expect(preview.take("clip", "mic", "en")).toBeUndefined();
  expect(preview.take("clip", "mic", "en", { getTerms: () => get() })).toBeUndefined();
  const cache = preview.take("clip", "mic", "en", { getTerms: get });
  expect(cache?.get(0)?.result).toBe("opening");
  scope.abort();
  expect(cache?.size).toBe(0);
  expect(onRelease).not.toHaveBeenCalled();
});

it.for(["reuse", "off", "on", "language", "promote", "revoke"])(
  "uses a SpeechTranscriber prefix only for the same dictation settings (%s)", async (change, context) => {
    const dir = await mkdtemp(join(tmpdir(), "preview-model-"));
    const timer = vi.spyOn(globalThis, "setInterval");
    const recognize = vi.fn().mockResolvedValueOnce("dictation").mockResolvedValueOnce("meeting");
    const preview = createMeetingPreview({ recognize, onRelease: vi.fn() });
    context.onTestFinished(async () => {
      timer.mockRestore();
      preview.discard("mic");
      await rm(dir, { recursive: true, force: true });
    });
    const scope = new AbortController();
    const terms = change === "revoke" ? { get: () => ["SyntheticTerm"], signal: scope.signal } : undefined;
    const model = { speechTranscriber: true as const, getTerms: terms?.get };
    await writeFile(join(dir, "mic.wav"), Buffer.alloc(46 * 100 * 2, 8));
    preview.start("mic", dir, { sampleRate: 100, channels: 1, bitDepth: 16, micEnabled: true,
      systemAudioEnabled: false, micDeviceId: null }, [{ trackKind: "mic", channels: 1 }], "ja",
      { terms, speechTranscriber: change !== "on" });
    const run = timer.mock.calls.at(-1)?.[0];
    if (typeof run !== "function") throw new Error("Missing preview timer");
    await run();
    expect(recognize).toHaveBeenCalledExactlyOnceWith(expect.any(String), change === "on" ? "ja" : "ja-JP", expect.any(AbortSignal),
      change === "on" ? undefined : model);
    if (change === "promote") {
      preview.promote("mic");
      const next = timer.mock.calls.at(-1)?.[0];
      if (typeof next !== "function" || next === run) throw new Error("Missing meeting timer");
      await next();
      expect(recognize).toHaveBeenLastCalledWith(expect.any(String), "ja", expect.any(AbortSignal), undefined);
      preview.finish("mic");
      expect(preview.take("mic", "mic", "ja")?.get(0)?.result).toBe("meeting");
      return;
    }
    preview.finish("mic");
    if (terms) expect(preview.take("mic", "mic", "ja-JP", { speechTranscriber: true })).toBeUndefined();
    if (change === "reuse") {
      expect(preview.take("mic", "mic", "ja-JP", { ...model, getTerms: () => ["SyntheticTerm"] })).toBeUndefined();
    }
    const cache = preview.take("mic", "mic", change === "language" ? "en-US" : "ja-JP", change === "off" ? undefined : model);
    if (change === "reuse" || terms) expect(cache?.get(0)?.result).toBe("dictation");
    else expect(cache).toBeUndefined();
    if (terms) {
      scope.abort();
      expect(cache?.size).toBe(0);
    }
  },
);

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

it.for([
  { reason: "no-speech", error: new NoSpeechError("Gap around 520s", true) },
  { reason: "recognition", error: new SpeechSectionError() },
])("1時間の録音で停止後に認識するのは失敗した区間と末尾だけ（$reason）", { timeout: 30_000 }, async ({ error }, context) => {
  let systemParts = 0;
  const preview = createMeetingPreview({
    recognize: async file => {
      const channels = (await readFile(file)).readUInt16LE(22);
      if (channels === 1) throw new NoSpeechError("Listening", true);
      const part = systemParts++;
      if (part === 13) throw error;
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
  const durationsMs: number[] = [];
  const finish = async (part: string) => {
    const { bytes, rate, frame } = await inspectPcmWave(part);
    durationsMs.push(bytes * 1000 / (rate * frame));
    return durationsMs.length === 1 ? "recovered" : "closing";
  };
  const result = await transcribeMeetingWav(file, "en", finish, cache);
  expect(durationsMs).toEqual([39_900, 9_000]);
  const expected = [...Array.from({ length: 90 }, (_, i) => i === 13 ? "recovered" : "turn-" + i), "closing"];
  expect(result.segments).toEqual(expected.map((text, i) => ({ atMs: i * 39_900, text })));
  expect(result.text).toBe(expected.join(" "));
  expect(result.incomplete).toBe(false);
});
