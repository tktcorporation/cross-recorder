import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWavHeader } from "../../mainview/audio/WavEncoder.js";
import { transcribeWav } from "./SpeechChunks.js";

let dir: string;
let file: string;
const rate = 16_000;

beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), "speech-test-"));
  file = join(dir, "mic.wav");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function writeRecording(samples: Buffer, channels = 1) {
  const header = createWavHeader({ sampleRate: rate, channels, bitDepth: 16, dataSize: samples.length });
  const audio = Buffer.concat([Buffer.from(header), samples]);
  fs.writeFileSync(file, audio);
  return audio;
}

it("covers two minutes of stereo exactly once, splitting in pauses and preserving Japanese order", async () => {
  const bytesPerSecond = 4 * rate;
  const samples = Buffer.alloc(120 * bytesPerSecond, 7);
  for (const pause of [38, 82]) {
    samples.fill(0, pause * bytesPerSecond, (pause + 1) * bytesPerSecond);
  }
  const original = writeRecording(samples, 2);
  const parts: Buffer[] = [];
  const paths: string[] = [];
  const text = await transcribeWav(file, "ja-JP", async (part) => {
    const wav = fs.readFileSync(part);
    expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
    expect(wav.readUInt16LE(22)).toBe(2);
    expect((wav.length - 44) % 4).toBe(0);
    expect((wav.length - 44) / bytesPerSecond).toBeLessThanOrEqual(45);
    parts.push(wav.subarray(44));
    paths.push(part);
    return [" 最初 ", " 途中 ", " 最後 "][parts.length - 1] ?? "";
  });
  expect(text).toBe("最初途中最後");
  for (const part of parts.slice(0, -1)) expect(part.readInt16LE(part.length - 2)).toBe(0);
  expect(Buffer.concat(parts).equals(samples)).toBe(true);
  expect(fs.readFileSync(file).equals(original)).toBe(true);
  for (const path of paths) expect(fs.existsSync(path)).toBe(false);
});

it("keeps repeated English words and skips only complete digital silence", async () => {
  const samples = Buffer.alloc(120 * rate * 2, 1);
  samples.fill(0, 35 * rate * 2, 85 * rate * 2);
  writeRecording(samples);
  const recognize = vi.fn(async () => "again");
  expect(await transcribeWav(file, "en", recognize)).toBe("again again");
  expect(recognize).toHaveBeenCalledTimes(2);
});

it.each(["error", "empty"])("rejects the whole job on a middle segment %s and cleans up", async (failure) => {
  const original = writeRecording(Buffer.alloc(120 * rate * 2, 5));
  const paths: string[] = [];
  await expect(transcribeWav(file, "ja", async (part) => {
    paths.push(part);
    if (paths.length === 1) return "最初";
    if (failure === "error") throw new Error("Offline");
    return "  ";
  })).rejects.toThrow(failure === "error" ? /Offline/ : /No speech/);
  expect(paths).toHaveLength(2);
  for (const path of paths) expect(fs.existsSync(path)).toBe(false);
  expect(fs.readFileSync(file).equals(original)).toBe(true);
});

it("never sends a truncated WAV to recognition", async () => {
  writeRecording(Buffer.alloc(60 * rate * 2, 1));
  fs.truncateSync(file, 50 * rate * 2);
  const recognize = vi.fn(async () => "only part");
  await expect(transcribeWav(file, "ja", recognize)).rejects.toThrow(/WAV/);
  expect(recognize).not.toHaveBeenCalled();
});

it("balances an extra frame over the request limit instead of submitting a one-frame tail", async () => {
  const samples = Buffer.alloc(45 * rate * 2 + 2, 1);
  writeRecording(samples);
  const lengths: number[] = [];
  await transcribeWav(file, "en-US", async (part) => {
    lengths.push(fs.statSync(part).size - 44);
    return "hello";
  });
  expect(lengths).toHaveLength(2);
  expect(Math.min(...lengths)).toBeGreaterThan(20 * rate * 2);
  expect(lengths.reduce((sum, bytes) => sum + bytes, 0)).toBe(samples.length);
});

it("does not treat a completely silent long recording as a successful transcript", async () => {
  writeRecording(Buffer.alloc(60 * rate * 2));
  const recognize = vi.fn(async () => "spurious result");
  await expect(transcribeWav(file, "ja", recognize)).rejects.toThrow(/No speech/);
  expect(recognize).not.toHaveBeenCalled();
});

it("replaces only the suspect section with two quiet-aligned retries and never repeats its tail", async () => {
  const second = rate * 2;
  const samples = Buffer.alloc(120 * second, 7);
  samples.fill(0, 59 * second, 60 * second);
  writeRecording(samples);
  const accepted: Buffer[] = [];
  const paths: string[] = [];
  const text = await transcribeWav(file, "ja", async (part) => {
    paths.push(part);
    const pcm = fs.readFileSync(part).subarray(44);
    if (paths.length === 2) return { text: "一部", firstWord: 31, lastWordEnd: 39 };
    accepted.push(pcm);
    return ["冒頭", "中", "盤", "結論"][accepted.length - 1] ?? "";
  });
  expect(text).toBe("冒頭中盤結論");
  expect(accepted[1]?.at(-1)).toBe(0);
  expect(Buffer.concat(accepted).equals(samples)).toBe(true);
  expect(paths).toHaveLength(5);
  for (const path of paths) expect(fs.existsSync(path)).toBe(false);
});

it("stops after one retry level if a loud suffix still has no recognized words", async () => {
  const original = writeRecording(Buffer.alloc(40 * rate * 2, 5));
  const recognize = vi.fn(async () => ({ text: "冒頭", firstWord: 0, lastWordEnd: 4 }));
  await expect(transcribeWav(file, "ja", recognize)).rejects.toThrow(/incomplete/i);
  expect(recognize).toHaveBeenCalledTimes(2);
  expect(fs.readFileSync(file).equals(original)).toBe(true);
});

it("allows long quiet bookends, a short loud transient, and absent or invalid timings", async () => {
  const second = rate * 2;
  const pcm = Buffer.alloc(40 * second);
  pcm.fill(1, 0, 20 * second);
  pcm.fill(15, 5 * second, 6 * second);
  pcm.fill(8, 20 * second, 25 * second);
  writeRecording(pcm);
  const recognize = vi.fn(async () => ({ text: "here", firstWord: 20, lastWordEnd: 25 }));
  expect(await transcribeWav(file, "en", recognize)).toBe("here");
  expect(recognize).toHaveBeenCalledOnce();

  writeRecording(Buffer.alloc(40 * second, 7));
  for (const result of ["here", { text: "here", firstWord: 21, lastWordEnd: 20 }]) {
    const recognizeUntimed = vi.fn(async () => result);
    expect(await transcribeWav(file, "en", recognizeUntimed)).toBe("here");
    expect(recognizeUntimed).toHaveBeenCalledOnce();
  }
});
