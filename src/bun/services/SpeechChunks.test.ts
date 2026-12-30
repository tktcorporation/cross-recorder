import { ok } from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWavHeader } from "../../mainview/audio/WavEncoder.js";
import { formatDictation } from "../../shared/formatDictation.js";
import { createMeetingPreview } from "./MeetingPreview.js";
import * as PcmWave from "./PcmWave.js";
import {
  NoSpeechError, SpeechSectionError, type SpeechResult, transcribeDictationWav, transcribeMeetingWav, transcribeWav,
} from "./SpeechChunks.js";

let dir: string;
let file: string;
const rate = 16_000;

beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), "speech-test-"));
  file = join(dir, "mic.wav");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function writeRecording(samples: Buffer, channels = 1, sampleRate = rate) {
  const header = createWavHeader({ sampleRate, channels, bitDepth: 16, dataSize: samples.length });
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

it("keeps repeated English words and skips digital silence", async () => {
  const samples = Buffer.alloc(120 * rate * 2, 1);
  samples.fill(0, 35 * rate * 2, 85 * rate * 2);
  writeRecording(samples);
  const recognize = vi.fn(async () => "again");
  expect(await transcribeWav(file, "en", recognize)).toBe("again again");
  expect(recognize).toHaveBeenCalledTimes(2);
});

it("keeps both ends of a two-minute recording with a long, nonzero noise floor", async () => {
  const second = rate * 2;
  const samples = Buffer.alloc(120 * second, Buffer.from([1, 0, 255, 255])); // PCM16 +1, -1
  samples.fill(5, 0, second);
  samples.fill(7, 119 * second);
  writeRecording(samples);
  const recognize = vi.fn(async (part: string) => {
    const pcm = fs.readFileSync(part).subarray(44);
    if (pcm[0] === 5) return "最初";
    if (pcm.at(-1) === 7) return "最後";
    return "";
  });
  expect(await transcribeWav(file, "ja", recognize)).toBe("最初最後");
  expect(recognize).toHaveBeenCalledTimes(2);
});

it("does not discard a quiet voice on just one channel or mask its recognition failure", async () => {
  const second = rate * 4;
  const samples = Buffer.alloc(120 * second, 1);
  samples.fill(0, 35 * second, 85 * second);
  samples.fill(Buffer.from([0, 0, 4, 0, 0, 0, 252, 255]), 60 * second, 61 * second);
  writeRecording(samples, 2);
  const recognize = vi.fn(async (part: string) => fs.readFileSync(part)[44] ? "voice" : "");
  await expect(transcribeWav(file, "en", recognize)).rejects.toThrow(/No speech/);
  expect(recognize).toHaveBeenCalledTimes(2);
});

it("does not submit a recording containing only low-level dither", async () => {
  writeRecording(Buffer.alloc(rate * 2, Buffer.from([3, 0, 253, 255])));
  const recognize = vi.fn(async () => "spurious result");
  await expect(transcribeWav(file, "en", recognize)).rejects.toThrow(/No speech/);
  expect(recognize).not.toHaveBeenCalled();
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
  const silent = transcribeWav(file, "ja", recognize);
  await expect(silent).rejects.toBeInstanceOf(NoSpeechError);
  await expect(silent).rejects.toThrow("No speech recognized in this recording.");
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

it.each([
  ["meeting", 1], ["meeting", 2], ["dictation", 1], ["dictation", 2],
] as const)("recovers a %s chunk once at a pause with %i channel(s)", async (mode, channels) => {
  const second = rate * channels * 2;
  const samples = Buffer.alloc(120 * second, 7);
  samples.fill(0, 59 * second, 60 * second);
  samples.fill(9, 60 * second);
  const original = writeRecording(samples, channels);
  const accepted: Buffer[] = [];
  const paths: string[] = [];
  const recognize = async (part: string) => {
    paths.push(part);
    const pcm = fs.readFileSync(part).subarray(44);
    expect(pcm.length).toBeLessThanOrEqual(45 * second);
    if (paths.length === 2) throw new NoSpeechError("No speech", true);
    accepted.push(pcm);
    return ["冒頭", "はい", "はい", "結論"][accepted.length - 1] ?? "";
  };
  if (mode === "meeting") {
    expect(await transcribeMeetingWav(file, "ja-JP", recognize)).toMatchObject({ text: "冒頭はいはい結論", incomplete: false });
  } else {
    expect(await transcribeWav(file, "ja-JP", recognize)).toBe("冒頭はいはい結論");
  }
  expect(accepted[1]?.at(-1)).toBe(0);
  expect(Buffer.concat(accepted).equals(samples)).toBe(true);
  expect(paths).toHaveLength(5);
  for (const path of paths) expect(fs.existsSync(path)).toBe(false);
  expect(fs.readFileSync(file).equals(original)).toBe(true);
});

it.each([
  ["ja", true, "前[00:40–01:20 未認識]後"],
  ["en-US", false, "前 [00:40–01:20 Unrecognized] 後"],
] as const)("marks only the missing meeting range in %s", async (language, onDevice, text) => {
  writeRecording(Buffer.alloc(120 * rate * 2, 5));
  const paths: string[] = [];
  const calls = onDevice ? 5 : 3;
  const result = await transcribeMeetingWav(file, language, async part => {
    paths.push(part);
    if (paths.length === 1) return "前";
    if (paths.length === calls) return "後";
    throw new NoSpeechError("No speech", onDevice);
  });
  expect(result).toMatchObject({ text, incomplete: true });
  expect(paths).toHaveLength(calls);
  for (const path of paths) expect(fs.existsSync(path)).toBe(false);
});

it("keeps a recovered half in order and never splits the failed half again", async () => {
  writeRecording(Buffer.alloc(120 * rate * 2, 5));
  const recognize = vi.fn(async () => "again")
    .mockResolvedValueOnce("first")
    .mockRejectedValueOnce(new NoSpeechError("No speech", true))
    .mockRejectedValueOnce(new NoSpeechError("No speech", true));
  expect(await transcribeMeetingWav(file, "en", recognize)).toMatchObject({
    text: "first [00:40–01:00 Unrecognized] again again", incomplete: true,
  });
  expect(recognize).toHaveBeenCalledTimes(5);
});

it.each(["dictation", "meeting"])("発話なしの再認識中に時間切れでも、前後と認識済みの片側を残す（%s）", async mode => {
  writeRecording(Buffer.alloc(120 * 5 * 2, 5), 1, 5);
  const recognize = vi.fn(async () => "後")
    .mockResolvedValueOnce("前")
    .mockRejectedValueOnce(new NoSpeechError("音声なし", true))
    .mockResolvedValueOnce("中")
    .mockRejectedValueOnce(new SpeechSectionError("時間切れ"));
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const result = await transcribe(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(5);
  expect(result).toMatchObject({
    text: "前中[01:00–01:20 未認識]後", incomplete: true,
    plan: { gaps: [{ startFrame: 300, endFrame: 400 }] },
  });
});

it("rejects dictation if the second half still has no speech", async () => {
  writeRecording(Buffer.alloc(120 * rate * 2, 5));
  const error = new NoSpeechError("Missing second half", true);
  const recognize = vi.fn(async () => "unexpected")
    .mockResolvedValueOnce("first")
    .mockRejectedValueOnce(new NoSpeechError("No speech", true))
    .mockResolvedValueOnce("recovered")
    .mockRejectedValueOnce(error);
  await expect(transcribeWav(file, "en", recognize)).rejects.toBe(error);
  expect(recognize).toHaveBeenCalledTimes(4);
});

it.each([
  ["前。", "。", "前。[00:10–00:20 未認識]", 10, 20],
  ["🎙", "続き。", "[00:00–00:10 未認識]続き。", 0, 10],
] as const)("自動再試行で記号しか認識できない側を残す（%s、%s）", async (left, right, text, from, to) => {
  writeRecording(Buffer.alloc(20 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<string> => right)
    .mockRejectedValueOnce(new NoSpeechError("No speech", true))
    .mockResolvedValueOnce(left);
  const partial = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(partial).toMatchObject({ text, incomplete: true,
    plan: { gaps: [{ startFrame: from * 5, endFrame: to * 5 }] } });
  ok(partial.plan && partial.segments);
  const done = await transcribeDictationWav(file, "ja", async path => {
    expect(fs.statSync(path).size).toBe(44 + 10 * 5 * 2);
    return "７。";
  }, undefined, { text, plan: partial.plan, segments: partial.segments });
  expect(done).toEqual({ text: from ? "前。７。" : "７。続き。", incomplete: false, repaired: true });
});

it("keeps both sides of a noisy pause in eight minutes of dictation and retries only the marked audio", async () => {
  const sampleRate = 48_000;
  const second = sampleRate * 2;
  // Nonzero room tone reaches recognition even when the microphone is quiet.
  const pcm = Buffer.alloc(Math.round(486.768 * second), Buffer.from([5, 0]));
  const phrases = ["東京駅", "から", "バスで", "出発。", "公園", "で", "合流。", "青い", "空", "です。"];
  for (const [i, time] of [10, 55, 95, 135, 302, 340, 380, 420, 455, 482].entries()) {
    pcm.fill(i + 10, time * second, (time + 1) * second);
  }
  writeRecording(pcm, 1, sampleRate);
  const recognize = vi.fn(async (part: string) => {
    const samples = fs.readFileSync(part).subarray(44);
    expect(samples.length).toBeLessThanOrEqual(45 * second);
    const text = phrases.filter((_, i) => samples.includes(i + 10)).join("");
    if (!text) throw new NoSpeechError("音声なし", true);
    return text;
  });
  const first = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(13 + 3 * 2); // Three local failures, two shorter attempts each.
  expect(first.text).toBe("東京駅からバスで出発。[02:40–04:39 未認識]公園で合流。青い空です。");
  expect(first.incomplete).toBe(true);
  ok(first.plan && first.segments);
  expect(first.segments.map(part => part.text).join("")).toBe(first.text);
  expect(first.plan.gaps).toEqual([{
    startFrame: 159.6 * sampleRate, endFrame: 279.3 * sampleRate,
    textOffset: "東京駅からバスで出発。".length, segmentIndex: 4,
  }]);
  const retried: Buffer[] = [];
  const done = await transcribeDictationWav(file, "ja", async part => {
    retried.push(fs.readFileSync(part).subarray(44));
    return ["途中で", "一度", "休憩。"][retried.length - 1] ?? "";
  }, undefined, { text: first.text, plan: first.plan, segments: first.segments });
  expect(Buffer.concat(retried).equals(pcm.subarray(159.6 * second, 279.3 * second))).toBe(true);
  expect(done).toEqual({ text: "東京駅からバスで出発。途中で一度休憩。公園で合流。青い空です。", incomplete: false, repaired: true });
});

it.each(["first", "last", "both"])("keeps the timed preview when a split loses %s bookend(s)", async lost => {
  const pcm = Buffer.alloc(40 * 5 * 2, 7);
  writeRecording(pcm, 1, 5);
  const result = { text: " 甲🎙乙。 ", firstWord: 0, lastWordEnd: 40, words: [[1, 0, 2], [4, 34, 40]] };
  const digest = createHash("sha256").update(pcm).digest("hex");
  const preview = new Map([[0, { bytes: pcm.length, digest, result }]]);
  const error = new NoSpeechError("No speech", true);
  const recognize = vi.fn(async () => "別の仮説");
  if (lost === "last") recognize.mockResolvedValueOnce("別の仮説");
  recognize.mockRejectedValueOnce(error);
  if (lost === "both") recognize.mockRejectedValueOnce(error);
  const partial = await transcribeDictationWav(file, "ja", recognize, preview);
  expect(recognize).toHaveBeenCalledTimes(2);
  expect(partial).toMatchObject({
    text: "甲🎙[00:02–00:34 未認識]乙。", incomplete: true,
    segments: [{ atMs: 0, text: "甲🎙" }, { atMs: 2_000, text: "[00:02–00:34 未認識]" }, { atMs: 34_000, text: "乙。" }],
    plan: { gaps: [{ startFrame: 10, endFrame: 170, textOffset: 3, segmentIndex: 1 }] },
  });
});

it.each([
  [15, 25, 15, 25],
  [15, 25, 16, 24],
  [16, 25, 15, 23],
  [15, 24, 17, 25],
  [10, 30, 11, 29],
] as const)("分割後も認識した語が同じで未認識区間が残る場合は元の範囲を保つ（%i–%i 秒から %i–%i 秒）", async (from, to, end, resume) => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "後", firstWord: resume - 20, lastWordEnd: 20 }))
    .mockResolvedValueOnce({ text: "前後", firstWord: 0, lastWordEnd: 40, words: [[0, 0, from], [1, to, 40]] })
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: end });
  const partial = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(partial).toMatchObject({
    text: `前[00:${from}–00:${to} 未認識]後`, incomplete: true,
    plan: { gaps: [{ startFrame: from * 5, endFrame: to * 5, textOffset: 1, segmentIndex: 1 }] },
  });
});

it.each([
  [0, 10, 16, 24, true], [0, 10, 16, 24, false],
  [0, 16.2, 16, 25, true], [0, 16.2, 16, 25, false],
  [0, 16.2, 16, 24, true], [0, 16.2, 16, 24, false],
  [23.8, 40, 16, 24, true], [23.8, 40, 16, 24, false],
  [23.8, 40, 15, 24, true], [23.8, 40, 15, 24, false],
] as const)("分割後に別の位置にできた空白に音声があれば元の範囲を保つ（%s–%s 秒から %s–%s 秒、音声 %s）", async (start, end, left, right, audible) => {
  const pcm = Buffer.alloc(40 * 5 * 2, 7);
  if (!audible) pcm.fill(0, left * 10, right * 10);
  writeRecording(pcm, 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "後", firstWord: right - 20, lastWordEnd: 20 }))
    .mockResolvedValueOnce(start === 0 ? { text: "後", firstWord: end, lastWordEnd: 40 }
      : { text: "前", firstWord: 0, lastWordEnd: start })
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: left });
  const result = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(result).toMatchObject(audible ? {
    text: start === 0 ? `[00:00–00:${Math.round(end)} 未認識]後` : "前[00:24–00:40 未認識]", incomplete: true,
    plan: { gaps: [{ startFrame: start * 5, endFrame: end * 5 }] },
  } : { text: "前後", incomplete: false });
});

it.each([true, false])("音声なしの応答後も分割境界の十秒を音声がある場合だけ未認識とする（音声 %s）", async audible => {
  const pcm = Buffer.alloc(40 * 5 * 2, 7);
  if (!audible) pcm.fill(0, 15 * 10, 25 * 10);
  writeRecording(pcm, 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "後", firstWord: 5, lastWordEnd: 20 }))
    .mockRejectedValueOnce(new NoSpeechError("No speech", true))
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 15 });
  const result = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(result).toMatchObject(audible ? {
    text: "前[00:15–00:25 未認識]後", incomplete: true,
    plan: { gaps: [{ startFrame: 75, endFrame: 125, textOffset: 1, segmentIndex: 1 }] },
  } : { text: "前後", incomplete: false });
});

it("分割後に前半の別の語を認識しても元の冒頭を失ったら元の結果を保持する", async () => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => "後")
    .mockResolvedValueOnce({ text: "前後", firstWord: 0, lastWordEnd: 40, words: [[0, 0, 4], [1, 32, 40]] })
    .mockResolvedValueOnce({ text: "甲乙", firstWord: 8, lastWordEnd: 20, words: [[0, 8, 10], [1, 18, 20]] });
  const partial = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(partial).toMatchObject({
    text: "前[00:04–00:32 未認識]後", incomplete: true,
    plan: { gaps: [{ startFrame: 20, endFrame: 160, textOffset: 1, segmentIndex: 1 }] },
  });
});

it("分割後の未認識区間が元の途中の語を覆う場合は元の結果を保持する", async () => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "末尾", firstWord: 0, lastWordEnd: 20 }))
    .mockResolvedValueOnce({ text: "前中後", firstWord: 0, lastWordEnd: 40, words: [[0, 0, 4], [1, 10, 12], [2, 32, 40]] })
    .mockResolvedValueOnce({ text: "前乙", firstWord: 0, lastWordEnd: 20, words: [[0, 0, 4], [1, 16, 20]] });
  expect(await transcribeDictationWav(file, "ja", recognize)).toMatchObject({
    text: "前中[00:12–00:32 未認識]後", incomplete: true,
  });
});

it.each(["Do it again.", "Do not"])("語の時刻が揃っても既存の文を失ったり語が増えていなければ元の結果を保持する（%s）", async first => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "release.", firstWord: 0, lastWordEnd: 20 }))
    .mockResolvedValueOnce({ text: "Do not release.", firstWord: 0, lastWordEnd: 40,
      words: [[0, 0, 2], [3, 2, 4], [7, 32, 40]] })
    .mockResolvedValueOnce({ text: first, firstWord: 0, lastWordEnd: 20 });
  expect(await transcribeDictationWav(file, "en", recognize)).toMatchObject({
    text: "Do not [00:04–00:32 Unrecognized] release.", incomplete: true,
  });
});

it.each([
  ["Before", "Before,"],
  ["Before", "Beforehand"],
  ["Before", "Beforehand now"],
  ["Before", "Earlier Before"],
  ["Before", "Before 🎙"],
  ["15", "150 now"],
  ["15", "15.5 now"],
  ["can", "can't wait"],
  ["Do not", "Donot wait"],
] as const)("分割後に元の語を置き換えたり、未認識部分の外だけを変えた場合は元の範囲を保つ（%s → %s）", async (first, left) => {
  writeRecording(Buffer.alloc(10 * rate * 2, 7));
  const recognize = vi.fn(async (path: string): Promise<SpeechResult> => {
    const duration = (fs.statSync(path).size - 44) / (rate * 2);
    return { text: "after.", firstWord: duration - 1.2, lastWordEnd: duration };
  })
    .mockResolvedValueOnce({ text: first + " after.", firstWord: 0, lastWordEnd: 10,
      words: [[0, 0, 1], [first.length + 1, 9, 10]] })
    .mockResolvedValueOnce({ text: left, firstWord: 0, lastWordEnd: 1.2 });
  expect(await transcribeDictationWav(file, "en", recognize)).toMatchObject({
    text: first + " [00:01–00:09 Unrecognized] after.", incomplete: true,
    segments: [{ atMs: 0, text: first }, { atMs: 1000, text: "[00:01–00:09 Unrecognized]" }, { atMs: 9000, text: "after." }],
    plan: { gaps: [{ startFrame: rate, endFrame: 9 * rate, textOffset: first.length + 1, segmentIndex: 1 }] },
  });
});

it.each([
  ["15", "0", false],
  ["1万", "5", true],
] as const)("空白なしで連結した数字も未認識区間の前後で別々に照合する（%s、%s）", async (left, right, recovered) => {
  writeRecording(Buffer.alloc(10 * rate * 2, 7));
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({
    text: right, firstWord: 3.7, lastWordEnd: 4.8, words: [[0, 3.7, 4.8]],
  }))
    .mockResolvedValueOnce({ text: "15", firstWord: 0, lastWordEnd: 10, words: [[0, 0, 1], [1, 9, 10]] })
    .mockResolvedValueOnce({ text: left, firstWord: 0, lastWordEnd: 1.3, words: [[0, 0, 0.8], [1, 0.8, 1.3]] });
  expect(await transcribeDictationWav(file, "ja", recognize)).toMatchObject(recovered
    ? { text: "1万5", incomplete: false }
    : { text: "1[00:01–00:09 未認識]5", incomplete: true,
        plan: { gaps: [{ startFrame: rate, endFrame: 9 * rate, textOffset: 1, segmentIndex: 1 }] } });
});

it.each(["15", "150"])("数字の途中で認識時刻を分けても同じ区間の語の一部を追加と数えない（%s）", async left => {
  writeRecording(Buffer.alloc(10 * rate * 2, 7));
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "後", firstWord: 3.7, lastWordEnd: 4.8 }))
    .mockResolvedValueOnce({ text: "15後", firstWord: 0, lastWordEnd: 10, words: [[0, 0, 1], [2, 9, 10]] })
    .mockResolvedValueOnce({ text: left, firstWord: 0, lastWordEnd: 1.3, words: [[0, 0, 0.8], [left.length - 1, 0.8, 1.3]] });
  expect(await transcribeDictationWav(file, "ja", recognize)).toMatchObject({
    text: "15[00:01–00:09 未認識]後", incomplete: true,
  });
});

it.each([
  ["ja", "15", "", "0", "後", "15[00:01–00:09 未認識]後", true],
  ["ja", "予算は二", "", "十", "万円", "予算は二[00:01–00:09 未認識]万円", true],
  ["ja", "予算は二", "十", "", "万円", "予算は二[00:01–00:09 未認識]万円", true],
  ["ja", "予算は二", "十", "", "円", "予算は二[00:01–00:09 未認識]円", true],
  ["ja", "一", "", "緒", "に", "一緒に", false],
  ["zh-CN", "前", "1", "", "50", "前[00:01–00:09 Unrecognized]50", true],
  ["zh-CN", "共二", "", "点", "五万元", "共二[00:01–00:09 Unrecognized]五万元", true],
  ["zh-TW", "共二", "點", "", "五元", "共二[00:01–00:09 Unrecognized]五元", true],
  ["ja", "二", "", "点", "です。", "二点です。", false],
  ["ja", "15", "", ".5", "後", "15[00:01–00:09 未認識]後", true],
  ["ja", "15", "", ".", "0", "15[00:01–00:09 未認識]0", true],
  ["ja", "前", "気温は－", "", "五度", "前[00:01–00:09 未認識]五度", true],
  ["ja", "15", "", "％増", "後", "15[00:01–00:09 未認識]後", true],
  ["ja", "前", "", "残額は−15円", "後", "前残額は−15円後", false],
  ["ja", "C", "++です", "", "後", "C[00:01–00:09 未認識]後", true],
  ["ja", "C+", "+です", "", "後", "C+[00:01–00:09 未認識]後", true],
  ["ja-JP", "can", "", "'t", "後", "can[00:01–00:09 未認識]後", true],
  ["ja", "前", "pre", "", "view", "前[00:01–00:09 未認識]view", true],
  ["ja", "15", "", "、0", "後", "15、0後", false],
  ["ja", "駅", "", "前", "で", "駅前で", false],
  ["en", "15 ", "", "0 ", "after", "15 0 after", false],
] as const)("分割後も未認識区間の再試行でも元の数字や英単語が変わる場合は区間を保つ（%s、%s%s｜%s%s）",
  async (language, before, left, right, after, text, incomplete) => {
    writeRecording(Buffer.alloc(10 * 5 * 2, 7), 1, 5);
    const recognize = vi.fn(async (): Promise<SpeechResult> => ({
      text: right + after, firstWord: right ? 3 : 4, lastWordEnd: 5,
      words: right ? [[0, 3, 4], [right.length, 4, 5]] : [[0, 4, 5]],
    }))
      .mockResolvedValueOnce({ text: before + after, firstWord: 0, lastWordEnd: 10, words: [[0, 0, 1], [before.length, 9, 10]] })
      .mockResolvedValueOnce({ text: before + left, firstWord: 0, lastWordEnd: left ? 2 : 1,
        words: left ? [[0, 0, 1], [before.length, 1, 2]] : [[0, 0, 1]] });
    const first = await transcribeDictationWav(file, language, recognize);
    expect(first).toMatchObject({ text, incomplete });
    if (!incomplete) return;
    ok(first.plan && first.segments);
    const saved = { text: first.text, plan: first.plan, segments: first.segments };
    const retry = vi.fn(async (path: string) => {
      expect(fs.statSync(path).size - 44).toBe(8 * 5 * 2);
      return left + right;
    });
    await expect(transcribeDictationWav(file, language, retry, undefined, saved)).rejects.toThrow(/No additional speech/);
    expect(retry).toHaveBeenCalledOnce();
  });

it.each([
  ["dictation", "15", "0", undefined],
  ["dictation", "二", "万", undefined],
  ["dictation", "15", ".5", undefined],
  ["dictation", "can", "'t", undefined],
  ["dictation", "東京", "駅", { text: "前東京駅後" }],
  ["dictation", "15.5", "秒", { text: "前15.5秒後" }],
  ["meeting", "15", "0", { text: "前15 0後", segments: [
    { atMs: 0, text: "前" }, { atMs: 40_000, text: "15" }, { atMs: 80_000, text: "0" }, { atMs: 120_000, text: "後" },
  ] }],
  ["meeting", "二", "万", { text: "前二 万後" }],
] as const)("長い未認識区間を分割して再認識したときは音声入力の区間内でも連結を検査する（%s、%s｜%s）",
  async (mode, left, right, expected) => {
    writeRecording(Buffer.alloc(160 * 5 * 2, 7), 1, 5);
    const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
    const error = new NoSpeechError("No speech", false);
    const first = await transcribe(file, "ja", vi.fn(async () => "後")
      .mockResolvedValueOnce("前").mockRejectedValueOnce(error).mockRejectedValueOnce(error));
    expect(first.text).toBe("前[00:40–02:00 未認識]後");
    ok(first.plan && first.segments);
    const retry = vi.fn(async (): Promise<SpeechResult> => ({ text: right, firstWord: 0, lastWordEnd: 40 }))
      .mockResolvedValueOnce({ text: left, firstWord: 0, lastWordEnd: 40 });
    const result = transcribe(file, "ja", retry, undefined, { text: first.text, segments: first.segments, plan: first.plan });
    if (expected) expect(await result).toMatchObject({ ...expected, incomplete: false, repaired: true });
    else await expect(result).rejects.toThrow(/No additional speech/);
    expect(retry).toHaveBeenCalledTimes(2);
  });

it("長い未認識区間の途中で数字がつながる場合は元の範囲を残し、別の区間を埋める", async () => {
  writeRecording(Buffer.alloc(240 * 5 * 2, 7), 1, 5);
  const error = new NoSpeechError("No speech", false);
  const first = await transcribeDictationWav(file, "ja", vi.fn(async () => "後")
    .mockResolvedValueOnce("前").mockRejectedValueOnce(error).mockRejectedValueOnce(error)
    .mockResolvedValueOnce("中").mockRejectedValueOnce(error));
  ok(first.plan && first.segments);
  const retry = vi.fn(async () => "休憩").mockResolvedValueOnce("15").mockResolvedValueOnce("0");
  const partial = await transcribeDictationWav(file, "ja", retry, undefined, {
    text: first.text, segments: first.segments, plan: first.plan,
  });
  expect(partial).toMatchObject({ text: "前[00:40–02:00 未認識]中休憩後", incomplete: true, repaired: true,
    plan: { gaps: [{ startFrame: 200, endFrame: 600, textOffset: 1, segmentIndex: 1 }] } });
});

it.each(["dictation", "meeting"])("再認識の片側に時刻がなければその文を未認識区間の外に足さない（%s）", async mode => {
  writeRecording(Buffer.alloc(18 * rate * 2, 7));
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const t = 16.06 - 8.06;
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "賛成。", firstWord: t, lastWordEnd: 11, words: [[0, t, 11]] })
    .mockResolvedValueOnce({ text: "開始。賛成。", firstWord: 1, lastWordEnd: 8.8, words: [[0, 1, 2], [3, 8, 8.8]] })
    .mockResolvedValueOnce("しません。");
  expect(await transcribe(file, "ja", recognize)).toMatchObject({
    text: "[00:00–00:08 未認識]賛成。", incomplete: true,
  });
});

it.each(["dictation", "meeting"])("自動再認識で復元した数字が前後の別区間の数字とつながらない（%s）", async mode => {
  writeRecording(Buffer.alloc(46 * 5 * 2, 7), 1, 5);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const t = 16.06 - 8.06;
  for (const [first, text] of [["予算は15", "予算は15[00:23–00:31 未認識]円でした"], ["予算は", "予算は0円でした"]] as const) {
    const prefix = vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce({ text: first, firstWord: 0, lastWordEnd: 23 })
      .mockResolvedValueOnce({ text: "円でした", firstWord: t, lastWordEnd: 16, words: [[0, t, 9], [1, 15, 16]] })
      .mockResolvedValueOnce({ text: "0円", firstWord: 3, lastWordEnd: 9, words: [[0, 3, 4], [1, 8, 9]] })
      .mockResolvedValueOnce({ text: "でした", firstWord: 3, lastWordEnd: 5 });
    expect(await transcribe(file, "ja", prefix)).toMatchObject({ text, incomplete: first.endsWith("15") });
    expect(prefix).toHaveBeenCalledTimes(4);
  }
  const suffix = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "予算は", firstWord: 0, lastWordEnd: 15, words: [[0, 0, 9], [2, 10, 15]] })
    .mockResolvedValueOnce({ text: "予算", firstWord: 0, lastWordEnd: 9 })
    .mockResolvedValueOnce({ text: "は15", firstWord: 0, lastWordEnd: 8, words: [[0, 0, 3], [1, 7, 8]] })
    .mockResolvedValueOnce({ text: "0円", firstWord: 0, lastWordEnd: 23 });
  expect(await transcribe(file, "ja", suffix)).toMatchObject({
    text: "予算は[00:15–00:23 未認識]0円", incomplete: true,
  });
});

it.each(["dictation", "meeting"])("新しい語が認識結果の途中から始まるときも前の区間の数値を保つ（%s）", async mode => {
  writeRecording(Buffer.alloc(46 * 5 * 2, 7), 1, 5);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "📆 予算は二", firstWord: 0, lastWordEnd: 23 })
    .mockResolvedValueOnce({ text: "点", firstWord: 0, lastWordEnd: 4 })
    .mockResolvedValueOnce({ text: "点五", firstWord: 0, lastWordEnd: 8, words: [[0, 0, 4], [1, 5, 8]] })
    .mockResolvedValueOnce({ text: "円です", firstWord: 1, lastWordEnd: 8 });
  expect(await transcribe(file, "ja", recognize)).toMatchObject({
    text: "📆 予算は二点[00:27–00:46 未認識]", incomplete: true,
  });
});

it.each(["dictation", "meeting"])("初回の小数の途中で再認識が分かれても元の表記を保つ（%s）", async mode => {
  writeRecording(Buffer.alloc(46 * 48000 * 2, 7), 1, 48000);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const start = { text: "金額は二", firstWord: 0, lastWordEnd: 22.8, words: [[0, 0, 5], [2, 7, 14], [3, 21.8, 22.8]] };
  const auto = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce(start)
    .mockResolvedValueOnce({ text: "点五", firstWord: 4.7, lastWordEnd: 12.4, words: [[0, 4.7, 5.3], [1, 11.7, 12.4]] })
    .mockResolvedValueOnce({ text: "点", firstWord: 4.7, lastWordEnd: 5.3 })
    .mockResolvedValueOnce({ text: "五円", firstWord: 0.3, lastWordEnd: 5, words: [[0, 0.3, 1], [1, 4.3, 5]] });
  expect(await transcribe(file, "ja", auto)).toMatchObject({ text: "金額は二点五円", incomplete: false });
  expect(auto).toHaveBeenCalledTimes(4);
});

it.each(["dictation", "meeting"])("履歴からの再試行で見つかった語の中で再分割しても表記を変えない（%s）", async mode => {
  writeRecording(Buffer.alloc(25 * rate * 2, 7));
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const failed = await transcribe(file, "ja", vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "前。", firstWord: 0, lastWordEnd: 2 }).mockRejectedValue(new SpeechSectionError()));
  ok(failed.plan && failed.segments);
  const saved = { text: failed.text, plan: failed.plan, segments: failed.segments };
  for (const [a, b, rest] of [["二点", "五", "円"], ["pn", "pm", "を使う"]] as const) {
    const retry = vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce({ text: a + b, firstWord: 4.7, lastWordEnd: 12.4, words: [[0, 4.7, 5.3], [a.length, 11.7, 12.4]] })
      .mockResolvedValueOnce({ text: a, firstWord: 4.7, lastWordEnd: 5.3 })
      .mockResolvedValueOnce({ text: b + rest, firstWord: 0.3, lastWordEnd: 5, words: [[0, 0.3, 1], [b.length, 4.3, 5]] });
    expect(await transcribe(file, "ja", retry, undefined, saved)).toMatchObject({
      text: "前。" + a + b + rest, incomplete: false, repaired: true,
    });
    expect(retry).toHaveBeenCalledTimes(3);
  }
});

it.each(["dictation", "meeting"])("履歴で新しく認識した語は再分割を見送っても時刻と一緒に残す（%s）", async mode => {
  writeRecording(Buffer.alloc(12 * rate * 2, 7));
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  for (const [prefix, first, left, right, expected, start] of [
    ["前", "15", "15", "0", "前15[00:04–00:12 未認識]", 4],
    ["前", "pn", "pn", "pm", "前pn[00:04–00:12 未認識]", 4],
    ["予算は15", "円", "0", "円", "予算は15[00:02–00:10 未認識]円", 2],
    ["予算は1", "15", "15", "0", "", 4],
  ] as const) {
    const original = await transcribe(file, "ja", vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce({ text: prefix, firstWord: 0, lastWordEnd: 2 })
      .mockRejectedValue(new SpeechSectionError()));
    ok(original.plan && original.segments);
    const t = start === 4 ? 0 : 8;
    const retry = vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce({ text: first, firstWord: t, lastWordEnd: t + 2 })
      .mockResolvedValueOnce({ text: left, firstWord: 0, lastWordEnd: 2 })
      .mockResolvedValueOnce({ text: right, firstWord: 3, lastWordEnd: 4.5 });
    const result = transcribe(file, "ja", retry, undefined, {
      text: original.text, segments: original.segments, plan: original.plan,
    });
    if (!expected) {
      await expect(result).rejects.toThrow(/No additional speech/);
      continue;
    }
    const partial = await result;
    expect(partial).toMatchObject({ text: expected, incomplete: true, repaired: true });
    expect(retry).toHaveBeenCalledTimes(3);
    ok(partial.plan && partial.segments);
    expect(partial.plan.gaps).toMatchObject([{ startFrame: start * rate, endFrame: (start + 8) * rate }]);
    expect(partial.segments.find(s => s.text === first)?.atMs).toBe((2 + t) * 1000);
    const remaining = vi.fn(async (path: string) => {
      expect(fs.statSync(path).size - 44).toBe(8 * rate * 2);
      return "万";
    });
    const final = await transcribe(file, "ja", remaining, undefined, {
      text: partial.text, segments: partial.segments, plan: partial.plan,
    });
    expect(final.text).toBe(expected.replace(/\[.*\]/, "万"));
    expect(remaining).toHaveBeenCalledOnce();
  }
});

it("自動再認識で金額が変わるため初回の文に戻しても次の分割境界の未認識区間を失わない", async () => {
  writeRecording(Buffer.alloc(120 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "予算は15", firstWord: 0, lastWordEnd: 40 })
    .mockResolvedValueOnce({ text: "円でした", firstWord: 8, lastWordEnd: 35, words: [[0, 8, 20], [1, 20, 35]] })
    .mockResolvedValueOnce({ text: "0円", firstWord: 3, lastWordEnd: 20, words: [[0, 3, 4], [1, 8, 20]] })
    .mockResolvedValueOnce({ text: "でした", firstWord: 0, lastWordEnd: 15 })
    .mockResolvedValueOnce({ text: "終わり", firstWord: 5, lastWordEnd: 40 });
  const first = await transcribeDictationWav(file, "ja", recognize);
  expect(first.text).toBe("予算は15[00:40–00:48 未認識]円でした[01:15–01:25 未認識]終わり");
  ok(first.plan && first.segments);
  const retry = vi.fn(async (): Promise<string> => { throw new SpeechSectionError(); }).mockResolvedValueOnce("万");
  expect(await transcribeDictationWav(file, "ja", retry, undefined, {
    text: first.text, segments: first.segments, plan: first.plan,
  })).toMatchObject({ text: "予算は15万円でした[01:15–01:25 未認識]終わり", incomplete: true });
});

it("初回の語に戻したときはその位置で手前の未認識区間を終え、次も二か所だけを認識する", async () => {
  writeRecording(Buffer.alloc(120 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 35 })
    .mockResolvedValueOnce({ text: "予算は", firstWord: 5, lastWordEnd: 32, words: [[0, 5, 20], [2, 20, 32]] })
    .mockResolvedValueOnce({ text: "予算", firstWord: 6, lastWordEnd: 20 })
    .mockResolvedValueOnce({ text: "は15", firstWord: 0, lastWordEnd: 19, words: [[0, 0, 12], [1, 13, 19]] })
    .mockResolvedValueOnce({ text: "0円", firstWord: 0, lastWordEnd: 40 });
  const first = await transcribeDictationWav(file, "ja", recognize);
  expect(first.text).toBe("前[00:35–00:45 未認識]予算は[01:12–01:20 未認識]0円");
  ok(first.plan && first.segments);
  const durations: number[] = [];
  const result = await transcribeDictationWav(file, "ja", async path => {
    durations.push((fs.statSync(path).size - 44) / 10);
    return "。続き。";
  }, undefined, { text: first.text, segments: first.segments, plan: first.plan });
  expect(durations).toEqual([10, 8]);
  expect(result.text).toBe("前。続き。予算は。続き。0円");
});

it.each([true, false])("会議の未認識区間をさらに分割しても同じ区間の数字を残す（後半も再分割 %s）", async both => {
  writeRecording(Buffer.alloc(160 * 5 * 2, 7), 1, 5);
  const error = new SpeechSectionError();
  const first = await transcribeMeetingWav(file, "ja", vi.fn(async () => "後")
    .mockResolvedValueOnce("前").mockRejectedValueOnce(error).mockRejectedValueOnce(error));
  ok(first.plan && first.segments);
  const missing = new NoSpeechError("音声なし", true);
  const retry = vi.fn<() => Promise<string>>()
    .mockRejectedValueOnce(missing).mockResolvedValueOnce("甲").mockResolvedValueOnce("15");
  if (both) retry.mockRejectedValueOnce(missing).mockResolvedValueOnce("0").mockResolvedValueOnce("乙");
  else retry.mockResolvedValueOnce("0乙");
  const result = await transcribeMeetingWav(file, "ja", retry, undefined, {
    text: first.text, segments: first.segments, plan: first.plan,
  });
  expect(result).toMatchObject({ text: "前甲15 0乙後", incomplete: false, repaired: true });
  expect(result.segments?.map(s => s.atMs / 1000)).toEqual(both ? [0, 40, 60, 80, 100, 120] : [0, 40, 60, 80, 120]);
});

it.each(["dictation", "meeting"])("未認識区間以外に余計な語がある場合は追加結果を採用しない（%s）", async mode => {
  writeRecording(Buffer.alloc(16 * 5 * 2, 7), 1, 5);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "進める", firstWord: 0, lastWordEnd: 8 })
    .mockResolvedValueOnce({ text: "進めるな", firstWord: 0, lastWordEnd: 6, words: [[0, 0, 4], [3, 5, 6]] })
    .mockResolvedValueOnce({ text: "以上。", firstWord: 0.5, lastWordEnd: 5 });
  expect(await transcribe(file, "ja", recognize)).toMatchObject({ text: "進める[00:08–00:16 未認識]", incomplete: true });
});

it.each(["dictation", "meeting"])("発話なしの自動再認識が連続したときも復元した数字を両方残す（%s）", async mode => {
  writeRecording(Buffer.alloc(80 * 5 * 2, 7), 1, 5);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const missing = new NoSpeechError("音声なし", true);
  const recognize = vi.fn<() => Promise<string>>()
    .mockRejectedValueOnce(missing).mockResolvedValueOnce("甲").mockResolvedValueOnce("15")
    .mockRejectedValueOnce(missing).mockResolvedValueOnce("0").mockResolvedValueOnce("乙");
  expect(await transcribe(file, "ja", recognize)).toMatchObject({ text: "甲15 0乙", incomplete: false });
});

it.each([
  ["dictation", false], ["dictation", true], ["meeting", false], ["meeting", true],
] as const)("発話なしの再認識で金額につながる側だけを戻し、残った発話を未認識に含める（%s、後半を戻す %s）", async (mode, tail) => {
  const second = 5 * 2;
  const start = tail ? 15 : 55;
  const pcm = Buffer.alloc(80 * second, 7);
  pcm.fill(0, start * second, (start + 7) * second);
  pcm.fill(7, (start + 2) * second, (start + 5) * second);
  writeRecording(pcm, 1, 5);
  const adjacent = { text: tail ? "0円" : "予算は15", firstWord: 0, lastWordEnd: 40 };
  const recognize = vi.fn<() => Promise<SpeechResult>>();
  if (!tail) recognize.mockResolvedValueOnce(adjacent);
  recognize.mockRejectedValueOnce(new NoSpeechError("No speech", true))
    .mockResolvedValueOnce({ text: tail ? "予算は" : "0", firstWord: 0, lastWordEnd: 15 })
    .mockResolvedValueOnce({ text: tail ? "15" : "円", firstWord: 2, lastWordEnd: 20 });
  if (tail) recognize.mockResolvedValueOnce(adjacent);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const partial = await transcribe(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(4);
  expect(partial).toMatchObject({
    text: tail ? "予算は[00:15–00:40 未認識]0円" : "予算は15[00:40–01:02 未認識]円", incomplete: true,
    plan: { gaps: [{ startFrame: (tail ? 15 : 40) * 5, endFrame: (tail ? 40 : 62) * 5 }] },
  });
  expect(partial.segments?.map(segment => segment.atMs / 1000)).toEqual(tail ? [0, 15, 40] : [0, 40, 62]);
});

it("音声入力で最初に発話なしと判定された録音を復元したときは別々の数字を失わない", async () => {
  writeRecording(Buffer.alloc(16 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async () => "0")
    .mockRejectedValueOnce(new NoSpeechError("音声なし", true)).mockResolvedValueOnce("15");
  expect(await transcribeDictationWav(file, "ja", recognize)).toEqual({ text: "15 0", incomplete: false });
});

it.each([
  ["ja", "予算は15", ",000円"], ["ja", "予算は１５", "，０００円"], ["en", "Budget 15", ",000 dollars"],
] as const)("発話なしの再認識でも標準整形で %s の金額の桁を変えない", async (locale, left, right) => {
  writeRecording(Buffer.alloc(16 * rate * 2, 7));
  expect(formatDictation(left + " " + right, undefined, locale)).toBe(left + " " + right);
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockRejectedValueOnce(new NoSpeechError("not detected", true))
    .mockResolvedValueOnce({ text: left, firstWord: 0.5, lastWordEnd: 4 })
    .mockResolvedValueOnce({ text: right, firstWord: 0.8, lastWordEnd: 3 });
  const partial = await transcribeDictationWav(file, locale, recognize);
  expect(partial.incomplete).toBe(true);
  expect(partial.text.startsWith(left)).toBe(true);
  expect(partial.text).not.toContain(right);
  expect(partial.plan?.gaps).toMatchObject([{ endFrame: 16 * rate }]);
  ok(partial.plan && partial.segments);
  const saved = { text: partial.text, segments: partial.segments, plan: partial.plan };
  await expect(transcribeDictationWav(file, locale, async () => right, undefined, saved))
    .rejects.toThrow(/No additional speech/);
  const unit = locale === "ja" ? "円" : "dollars";
  const repaired = await transcribeDictationWav(file, locale, async () => unit, undefined, saved);
  expect(repaired).toMatchObject({
    text: left + (locale === "ja" ? "" : " ") + unit, incomplete: false, repaired: true,
  });
});

it.each(["um ,000円", "Uh ,000円", "um uh ,000円", "Ummm ，０００円"])(
  "再認識した「%s」の前に足す空白で金額が変わるときは元の数字と再試行位置を保つ", async right => {
    writeRecording(Buffer.alloc(16 * rate * 2, 7));
    const left = "予算は15";
    expect(formatDictation(left + " " + right, undefined, "ja-JP")).toMatch(/^予算は15 [,，][0０]{3}円$/);
    const recognize = vi.fn<() => Promise<SpeechResult>>()
      .mockRejectedValueOnce(new NoSpeechError("not detected", true))
      .mockResolvedValueOnce({ text: left, firstWord: 0.5, lastWordEnd: 3 })
      .mockResolvedValueOnce({ text: right, firstWord: 0.5, lastWordEnd: 3 });
    const partial = await transcribeDictationWav(file, "ja-JP", recognize);
    expect(recognize).toHaveBeenCalledTimes(3);
    expect(partial.incomplete).toBe(true);
    expect(partial.text.startsWith(left)).toBe(true);
    expect(partial.text).not.toContain(right);
    expect(partial.plan?.gaps).toMatchObject([{ endFrame: 16 * rate }]);
    ok(partial.plan && partial.segments);
    const saved = { text: partial.text, segments: partial.segments, plan: partial.plan };
    const fixed = await transcribeDictationWav(file, "ja-JP", async () => "円", undefined, saved);
    expect(fixed).toMatchObject({ text: "予算は15円", incomplete: false, repaired: true });
  },
);

it.each([true, false])("標準整形でフィラーが消えても別の応答の桁を連結しない（初回に発話あり %s）", async initial => {
  writeRecording(Buffer.alloc(16 * rate * 2, 7));
  const original = { text: "Budget 15", firstWord: 0.5, lastWordEnd: 2, words: [[0, 0.5, 1], [7, 1, 2]] };
  const left = { ...original, text: "Budget 15 um", lastWordEnd: 4, words: [...original.words, [10, 3, 4]] };
  const right = { text: ",000 dollars", firstWord: 0.8, lastWordEnd: 3, words: [[1, 0.8, 2], [5, 2, 3]] };
  expect(formatDictation(left.text + " " + right.text, undefined, "en")).toBe("Budget 15 ,000 dollars");
  const recognize = vi.fn<() => Promise<SpeechResult>>();
  if (initial) recognize.mockResolvedValueOnce(original);
  else recognize.mockRejectedValueOnce(new NoSpeechError("not detected", true));
  recognize.mockResolvedValueOnce(left).mockResolvedValueOnce(right);
  const partial = await transcribeDictationWav(file, "en", recognize);
  expect(partial.incomplete).toBe(true);
  expect(partial.text.startsWith((initial ? original : left).text + " [")).toBe(true);
  expect(partial.text).not.toContain("000");
  ok(partial.plan && partial.segments);
  const saved = { text: partial.text, segments: partial.segments, plan: partial.plan };
  await expect(transcribeDictationWav(file, "en", async () => right, undefined, saved))
    .rejects.toThrow(/No additional speech/);
  const fixed = await transcribeDictationWav(file, "en", async () => "dollars", undefined, saved);
  expect(formatDictation(fixed.text, undefined, "en")).toBe("Budget 15 dollars");
});

it.each([
  ["en", "Budget 15 um uh", true], ["ja", "予算は15 えー えっと、", true], ["de", "Budget 15 um", false],
  ["en", "Budget 15 “um”", false], ["en", "const budget = 15 um", false],
] as const)(
  "標準整形で桁が隣り合う %s の発話だけを保護する（%s）", async (language, before, risk) => {
    writeRecording(Buffer.alloc(16 * rate * 2, 7));
    const left = before + (language === "ja" ? "" : " ");
    const addition = ",000 dollars";
    expect(formatDictation(left + addition, undefined, language).includes("15 ,000")).toBe(risk);
    const recognize = vi.fn<() => Promise<SpeechResult>>()
      .mockRejectedValueOnce(new NoSpeechError("not detected", true))
      .mockResolvedValueOnce(before).mockResolvedValueOnce(addition);
    const result = await transcribeDictationWav(file, language, recognize);
    expect(result.incomplete).toBe(risk);
  });

it("未認識区間がない音声入力では連続した音声の分割位置で英単語をつなぐ", async () => {
  writeRecording(Buffer.alloc(80 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async () => "view").mockResolvedValueOnce("pre");
  expect(await transcribeDictationWav(file, "ja", recognize)).toEqual({ text: "preview", incomplete: false });
});

it("再認識した二つの区間が小数点を挟んで一つの数になるときは他の区間だけを埋める", async () => {
  writeRecording(Buffer.alloc(28 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => { throw new NoSpeechError("No speech", false); })
    .mockResolvedValueOnce({ text: "🎙駅で.後", firstWord: 0, lastWordEnd: 28,
      words: [[0, 0, 1], [3, 9, 10], [4, 18, 19], [5, 27, 28]] });
  const first = await transcribeDictationWav(file, "ja", recognize);
  ok(first.plan && first.segments);
  const retry = vi.fn(async () => "0").mockResolvedValueOnce("前").mockResolvedValueOnce("15");
  const partial = await transcribeDictationWav(file, "ja", retry, undefined, {
    text: first.text, segments: first.segments, plan: first.plan,
  });
  const before = "🎙駅前で";
  const middle = "[00:10–00:18 未認識]";
  const last = "[00:19–00:27 未認識]";
  expect(partial).toEqual({ text: before + middle + "." + last + "後", incomplete: true, repaired: true,
    segments: [{ atMs: 0, text: "🎙駅" }, { atMs: 1000, text: "前" }, { atMs: 9000, text: "で" },
      { atMs: 10000, text: middle }, { atMs: 18000, text: "." }, { atMs: 19000, text: last }, { atMs: 27000, text: "後" }],
    plan: { rate: 5, channels: 1, frames: 140, gaps: [
      { startFrame: 50, endFrame: 90, textOffset: before.length, segmentIndex: 3 },
      { startFrame: 95, endFrame: 135, textOffset: before.length + middle.length + 1, segmentIndex: 5 },
    ] },
  });
  ok(partial.plan && partial.segments);
  const saved = { text: partial.text, segments: partial.segments, plan: partial.plan };
  retry.mockResolvedValueOnce("15");
  await expect(transcribeDictationWav(file, "ja", retry, undefined, saved)).rejects.toThrow(/No additional speech/);
  retry.mockResolvedValueOnce("15円");
  expect(await transcribeDictationWav(file, "ja", retry, undefined, saved))
    .toEqual({ text: "🎙駅前で15円.0後", incomplete: false, repaired: true });
});

it.each([0, 0.5, 1])("新しい語が元の未認識区間と一フレーム以上重なった場合だけ採用する（%s フレーム）", async frames => {
  writeRecording(Buffer.alloc(10 * rate * 2, 7));
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "after.", firstWord: 3.7, lastWordEnd: 4.9 }))
    .mockResolvedValueOnce({ text: "Before after.", firstWord: 0, lastWordEnd: 10, words: [[0, 0, 1], [7, 9, 10]] })
    .mockResolvedValueOnce({ text: "Before, now", firstWord: 0, lastWordEnd: 1 + frames / rate,
      words: [[0, 0, 0.5], [8, 0.5, 1 + frames / rate]] });
  expect(await transcribeDictationWav(file, "en", recognize)).toMatchObject(frames === 1
    ? { text: "Before, now after.", incomplete: false }
    : { text: "Before [00:01–00:09 Unrecognized] after.", incomplete: true });
});

it.each([
  { timing: "後続の時刻が重なる", words: [[0, 0, 2], [7, 2, 3], [11, 12, 15.1], [17, 15, 19]], recovered: false },
  { timing: "文字位置が戻る", words: [[0, 0, 2], [7, 2, 3], [11, 12, 15], [7, 15, 19]], recovered: false },
  { timing: "終了時刻が一致しない", words: [[0, 0, 2], [7, 2, 3], [11, 12, 15], [17, 15, 18]], recovered: false },
  { timing: "新しい語が区間の直前で終わる", words: [[0, 0, 2], [7, 2, 3], [11, 12, 15], [17, 15, 19]], recovered: false },
  { timing: "新しい語が区間内に続く", words: [[0, 0, 2], [7, 2, 6], [11, 12, 15], [17, 15, 19]], recovered: true },
])("再認識した語の時刻が正しく未認識区間を埋めた場合だけ採用する（$timing）", async ({ words, recovered }) => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "end.", firstWord: 0.2, lastWordEnd: 19.8 }))
    .mockResolvedValueOnce({ text: "Before after the end.", firstWord: 0, lastWordEnd: 40,
      words: [[0, 0, 3], [7, 12, 14], [13, 14, 20], [17, 20, 40]] })
    .mockResolvedValueOnce({ text: "Before now after the", firstWord: 0, lastWordEnd: 19, words });
  expect(await transcribeDictationWav(file, "en", recognize)).toEqual(recovered
    ? { text: "Before now after the end.", incomplete: false }
    : { text: "Before [00:03–00:12 Unrecognized] after the end.", incomplete: true,
        segments: [{ atMs: 0, text: "Before" }, { atMs: 3000, text: "[00:03–00:12 Unrecognized]" },
          { atMs: 12000, text: "after the" }, { atMs: 20000, text: "end." }],
        plan: { rate: 5, channels: 1, frames: 200,
          gaps: [{ startFrame: 15, endFrame: 60, textOffset: 7, segmentIndex: 1 }] } });
});

it.each([
  { timing: "語の時刻がない旧形式", words: undefined, recovered: true },
  { timing: "一語の時刻が正しい", words: [[0, 0, 6]], recovered: true },
  { timing: "一語の時刻が短い", words: [[0, 0, 5]], recovered: false },
  { timing: "空の配列", words: [], recovered: false },
  { timing: "配列以外", words: null, recovered: false },
  { timing: "音声の範囲外", words: [[0, 0, 7]], lastWordEnd: 7, recovered: false },
])("前半に新しい語があっても後半の時刻が不正なら元の結果を保つ（$timing）", async ({ words, lastWordEnd = 6, recovered }) => {
  writeRecording(Buffer.alloc(12 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "later.", firstWord: 0, lastWordEnd, words }))
    .mockResolvedValueOnce({ text: "Before", firstWord: 0, lastWordEnd: 2 })
    .mockResolvedValueOnce({ text: "Before now", firstWord: 0, lastWordEnd: 6, words: [[0, 0, 2], [7, 2, 6]] });
  expect(await transcribeDictationWav(file, "en", recognize)).toMatchObject(recovered
    ? { text: "Before now later.", incomplete: false }
    : { text: "Before [00:02–00:12 Unrecognized]", incomplete: true });
});

it.each(["dictation", "meeting"])("前の語の長さが重なっても後続の8秒の空白を見落とさない（%s）", async mode => {
  writeRecording(Buffer.alloc(10.2 * rate * 2, 7));
  const recognize = vi.fn(async () => ({
    text: "Do not send. Again.", firstWord: 0.1, lastWordEnd: 10.2,
    words: [[0, 0.1, 0.4 + 1 / 48000], [3, 0.4, 1.2], [7, 1.2, 1.7], [13, 9.7, 10.2]],
  }));
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const partial = await transcribe(file, "en", recognize);
  expect(partial).toMatchObject({
    text: "Do not send. [00:02–00:10 Unrecognized] Again.", incomplete: true,
    plan: { gaps: [{ startFrame: 1.7 * rate, endFrame: 9.7 * rate }] },
  });
  expect(recognize).toHaveBeenCalledOnce();
  ok(partial.plan && partial.segments);
  const saved = { text: partial.text, segments: partial.segments, plan: partial.plan };
  const retry = await transcribe(file, "en", async () => "Wait.", undefined, saved);
  expect(retry).toMatchObject({ text: "Do not send. Wait. Again.", incomplete: false, repaired: true });
});

it.each(["dictation", "meeting"])("訂正前後の語が同時に終わっても、その後の8秒だけを再試行する（%s）", async mode => {
  writeRecording(Buffer.alloc(10.2 * rate * 2, 7));
  const recognize = vi.fn(async () => ({
    text: "Do not do it. Again.", firstWord: 0.1, lastWordEnd: 10.2,
    words: [[0, 0.1, 0.4], [3, 0.4, 1.2], [7, 1.1, 1.2], [10, 1.2, 1.7], [14, 9.7, 10.2]],
  }));
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const partial = await transcribe(file, "en", recognize);
  expect(partial).toMatchObject({
    text: "Do not do it. [00:02–00:10 Unrecognized] Again.", incomplete: true,
    plan: { gaps: [{ startFrame: 1.7 * rate, endFrame: 9.7 * rate }] },
  });
  expect(recognize).toHaveBeenCalledOnce();
  ok(partial.plan && partial.segments);
  const retry = await transcribe(file, "en", async () => "Wait.", undefined, {
    text: partial.text, segments: partial.segments, plan: partial.plan,
  });
  expect(retry).toMatchObject({ text: "Do not do it. Wait. Again.", incomplete: false, repaired: true });
});

it.each(["dictation", "meeting"])("最後の語が前の語に収まっても、認識済みの末尾から空白を測る（%s）", async mode => {
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  for (const [duration, coveredEnd, lastStart, lastWordEnd] of [
    [10, 9 + 0.3, 9.1, 9.1 + 0.2],
    [12.1, 12.1, 11.9, 12],
    [20, 12.1, 9, 12],
    [20.1, 12.1, 11.9, 12],
  ] as const) {
    writeRecording(Buffer.alloc(duration * rate * 2, 7));
    const recognize = vi.fn(async () => ({
      text: "甲乙丙", firstWord: 0, lastWordEnd,
      words: [[0, 0, 1], [1, 9, coveredEnd], [2, lastStart, lastWordEnd]],
    }));
    const result = await transcribe(file, "ja", recognize);
    expect(recognize).toHaveBeenCalledOnce();
    const gaps = [{ startFrame: rate, endFrame: 9 * rate }];
    if (duration === 20.1) gaps.push({ startFrame: coveredEnd * rate, endFrame: duration * rate });
    expect(result).toMatchObject({
      incomplete: true, plan: { gaps },
      segments: expect.arrayContaining([{ atMs: 0, text: "甲" }, { atMs: 9000, text: "乙丙" }]),
    });
    ok(result.plan && result.segments);
    const retry = vi.fn(async () => "補");
    const repaired = await transcribe(file, "ja", retry, undefined, {
      text: result.text, segments: result.segments, plan: result.plan,
    });
    expect(repaired).toMatchObject({ text: duration === 20.1 ? "甲補乙丙補" : "甲補乙丙", incomplete: false });
    expect(retry).toHaveBeenCalledTimes(gaps.length);
  }
});

it.each(["dictation", "meeting"])("内側の語から数えて8秒でも認識済みの区間を空白に含めない（%s）", async mode => {
  writeRecording(Buffer.alloc(14 * rate * 2, 7));
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  for (const start of [13 - 1 / rate, 13]) {
    const recognize = vi.fn(async () => ({
      text: "甲乙丙丁", firstWord: 0, lastWordEnd: 14,
      words: [[0, 0, 5], [1, 1, 5], [2, 2, 3], [3, start, 14]],
    }));
    const result = await transcribe(file, "ja", recognize);
    expect(result).toMatchObject(start < 13 ? { text: "甲乙丙丁", incomplete: false } : {
      text: "甲乙丙[00:05–00:13 未認識]丁", incomplete: true,
      plan: { gaps: [{ startFrame: 5 * rate, endFrame: 13 * rate }] },
    });
    expect(recognize).toHaveBeenCalledOnce();
  }
});

it.each(["dictation", "meeting"])("最初の単語時刻が不正なら発言全体の時刻で語の一致を推測しない（%s）", async mode => {
  writeRecording(Buffer.alloc(16 * rate * 2, 7));
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "甲乙丙", firstWord: 0, lastWordEnd: 8, words: [[0, 0, 1.1], [1, 1, 2], [2, 7, 8]] })
    .mockResolvedValueOnce({ text: "甲乙丙", firstWord: 0, lastWordEnd: 3, words: [[0, 0, 1], [1, 1, 2], [2, 2, 3]] })
    .mockResolvedValueOnce({ text: "丁", firstWord: 1, lastWordEnd: 2 });
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  expect(await transcribe(file, "ja", recognize)).toMatchObject({
    text: "甲乙丙[00:08–00:16 未認識]", incomplete: true,
  });
  expect(recognize).toHaveBeenCalledOnce();
});

it.each([true, false])("分割で複数の未認識区間を埋めるには各区間に新しい語が必要（後半の追加 %s）", async recovered => {
  writeRecording(Buffer.alloc(20 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: recovered ? "乙後" : "後、", firstWord: 7.8, lastWordEnd: 10 }))
    .mockResolvedValueOnce({ text: "前中後", firstWord: 0, lastWordEnd: 20, words: [[0, 0, 1], [1, 9, 10], [2, 18, 20]] })
    .mockResolvedValueOnce({ text: "前甲中", firstWord: 0, lastWordEnd: 10, words: [[0, 0, 1], [1, 4, 5], [2, 9, 10]] });
  expect(await transcribeDictationWav(file, "ja", recognize)).toMatchObject(recovered
    ? { text: "前甲中乙後", incomplete: false }
    : { text: "前[00:01–00:09 未認識]中[00:10–00:18 未認識]後", incomplete: true });
});

it.each([true, false])("分割位置をまたいで未認識のままの区間があっても別の発言を復旧する（冒頭 %s）", async prefix => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 7), 1, 5);
  const first = prefix
    ? { text: "中後", firstWord: 8, lastWordEnd: 40, words: [[0, 8, 10], [1, 30, 40]] }
    : { text: "前中", firstWord: 0, lastWordEnd: 32, words: [[0, 0, 10], [1, 30, 32]] };
  const left = prefix
    ? { text: "前中", firstWord: 0, lastWordEnd: 10, words: [[0, 0, 8], [1, 8, 10]] }
    : { text: "前", firstWord: 0, lastWordEnd: 10 };
  const right = prefix
    ? { text: "後", firstWord: 10, lastWordEnd: 20 }
    : { text: "中後", firstWord: 10, lastWordEnd: 20, words: [[0, 10, 12], [1, 12, 20]] };
  const recognize = vi.fn(async (): Promise<SpeechResult> => right)
    .mockResolvedValueOnce(first).mockResolvedValueOnce(left);
  const partial = await transcribeDictationWav(file, "ja", recognize);
  expect(partial).toMatchObject({
    text: prefix ? "前中[00:10–00:30 未認識]後" : "前[00:10–00:30 未認識]中後",
    incomplete: true, plan: { gaps: [{ startFrame: 50, endFrame: 150 }] },
  });
  ok(partial.plan && partial.segments);
  const done = await transcribeDictationWav(file, "ja", async path => {
    expect(fs.statSync(path).size).toBe(44 + 20 * 5 * 2);
    return "甲";
  }, undefined, { text: partial.text, segments: partial.segments, plan: partial.plan });
  expect(done.text).toBe(prefix ? "前中甲後" : "前甲中後");
});

it.each(["dictation", "meeting"])("冒頭だけを回復するときに元の末尾の金額を変えない（%s）", async mode => {
  writeRecording(Buffer.alloc(10 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "予算は二", firstWord: 8, lastWordEnd: 9, words: [[0, 8, 8.4], [2, 8.4, 8.6], [3, 8.6, 9]] })
    .mockResolvedValueOnce({ text: "開始", firstWord: 2, lastWordEnd: 3 })
    .mockResolvedValueOnce({ text: "予算は二万", firstWord: 3, lastWordEnd: 4.5,
      words: [[0, 3, 3.4], [2, 3.4, 3.6], [3, 3.6, 4], [4, 4, 4.5]] });
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  expect(await transcribe(file, "ja", recognize)).toMatchObject({ text: "[00:00–00:08 未認識]予算は二", incomplete: true });
});

it.each([
  ["1", "/2"], ["１", "／２"], ["二/", "三"], ["9", ":30"], ["９：", "３０"],
  ["Node", ".js"], ["A/", "B"], ["user", "@example.org"],
  ["1", "½倍"], ["２", "²"], ["5", "③"], ["3", "𝟜"], ["Ⅲ", "Ⅲ"],
  ["José", "@example.org"], ["Jose\u0301", "@example.org"], ["A/", "e\u0301"],
  ["𝟙", "/2"], ["1/", "𝟚"], ["𝟙", "点𝟚"], ["𝟙点", "𝟚"], ["−", "𝟙円"],
  ["か", "\u3099後"], ["一\u{E0100}", "万"],
] as const)("再認識した記号の前後で別々の数や英字をつなげない（%s｜%s）", async (original, addition) => {
  writeRecording(Buffer.alloc(10 * 5 * 2, 7), 1, 5);
  for (const transcribe of [transcribeDictationWav, transcribeMeetingWav]) {
    const recognize = vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce({ text: original, firstWord: 0, lastWordEnd: 2 })
      .mockResolvedValueOnce({ text: original, firstWord: 0, lastWordEnd: 2 })
      .mockResolvedValueOnce({ text: addition, firstWord: 0, lastWordEnd: 4 });
    const partial = await transcribe(file, "ja", recognize);
    expect(partial).toMatchObject({ text: original + "[00:02–00:10 未認識]", incomplete: true });
    ok(partial.plan && partial.segments);
    const saved = { text: partial.text, segments: partial.segments, plan: partial.plan };
    await expect(transcribe(file, "ja", async () => addition, undefined, saved))
      .rejects.toThrow(/No additional speech/);
  }
});

it.each([[",000 dollars", 5], ["，０００円", 4]] as const)("標準整形の有無にかかわらず元の15に %s を連結しない", async (addition, unit) => {
  expect(formatDictation("15 " + addition)).toBe("15 " + addition);
  writeRecording(Buffer.alloc(Math.round(10.04 * 48_000) * 2, 7), 1, 48_000);
  for (const transcribe of [transcribeDictationWav, transcribeMeetingWav]) {
    const original = { text: "15", firstWord: 0, lastWordEnd: 2.04 };
    const recognize = vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce(original).mockResolvedValueOnce(original)
      .mockResolvedValueOnce({ text: addition, firstWord: 0, lastWordEnd: 4, words: [[1, 0, 2], [unit, 2, 4]] });
    const partial = await transcribe(file, "en", recognize);
    expect(partial).toMatchObject({ text: "15 [00:02–00:10 Unrecognized]", incomplete: true });
    ok(partial.plan && partial.segments);
    const saved = { text: partial.text, segments: partial.segments, plan: partial.plan };
    await expect(transcribe(file, "en", async () => addition, undefined, saved))
      .rejects.toThrow(/No additional speech/);
    expect(await transcribe(file, "en", async () => ", 20 dollars", undefined, saved))
      .toMatchObject({ text: "15 , 20 dollars", repaired: true });
  }
});

it.each(["15 ,", "１５　，", "15 えー ,", "15 \t えっと、　，", "𝟙𝟝　,"])(
  "語の末尾 %s の空白を整えても元の金額に再認識した桁を加えない", async ending => {
    const before = "予算は" + ending;
    const addition = "000円";
    expect(formatDictation(before + addition, undefined, "ja")).toMatch(/(15|１５|𝟙𝟝) [,，]000円$/);
    writeRecording(Buffer.alloc(10 * rate * 2, 7));
    const original = { text: before, firstWord: 0, lastWordEnd: 2 };
    const recognize = vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce(original).mockResolvedValueOnce(original)
      .mockResolvedValueOnce({ text: addition, firstWord: 0, lastWordEnd: 4 });
    const partial = await transcribeDictationWav(file, "ja", recognize);
    expect(partial).toMatchObject({ text: before + "[00:02–00:10 未認識]", incomplete: true });
    ok(partial.plan && partial.segments);
    const saved = { text: partial.text, segments: partial.segments, plan: partial.plan };
    await expect(transcribeDictationWav(file, "ja", async () => addition, undefined, saved))
      .rejects.toThrow(/No additional speech/);
    const repaired = await transcribeDictationWav(file, "ja", async () => "続き", undefined, saved);
    expect(repaired).toMatchObject({ text: before + "続き", repaired: true, incomplete: false });
  });

it.each(["−", "-", "+", "￥", "− "])("再認識で元の金額に %j を付けない", async sign => {
  writeRecording(Buffer.alloc(10 * 5 * 2, 7), 1, 5);
  for (const transcribe of [transcribeDictationWav, transcribeMeetingWav]) {
    const recognize = vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce({ text: "15円", firstWord: 8, lastWordEnd: 10 })
      .mockResolvedValueOnce({ text: "残額は", firstWord: 0, lastWordEnd: 4 })
      .mockResolvedValueOnce({ text: sign + "15円", firstWord: 3, lastWordEnd: 5 });
    const partial = await transcribe(file, "ja", recognize);
    expect(partial).toMatchObject({ text: "[00:00–00:08 未認識]15円", incomplete: true });
    ok(partial.plan && partial.segments);
    const saved = { text: partial.text, segments: partial.segments, plan: partial.plan };
    await expect(transcribe(file, "ja", async () => "残額は" + sign, undefined, saved))
      .rejects.toThrow(/No additional speech/);
    expect(await transcribe(file, "ja", async () => "残額は", undefined, saved))
      .toMatchObject({ text: "残額は15円", incomplete: false, repaired: true });
  }
});

it.each(["− ", "－\u3000", "+\t", "￥\u00a0", "$\u202f"])(
  "未認識区間で独立した時刻の符号 %j が空白を挟んでも元の金額を保つ", async sign => {
    writeRecording(Buffer.alloc(10 * rate * 2, 7));
    for (const transcribe of [transcribeDictationWav, transcribeMeetingWav]) {
      for (const [language, amount, prefix, expected] of [
        ["ja", "15円", "残額は", "[00:00–00:08 未認識]15円"],
        ["en", "15", "Balance", "[00:00–00:08 Unrecognized] 15"],
      ] as const) {
        const recognize = vi.fn<() => Promise<SpeechResult>>()
          .mockResolvedValueOnce({ text: amount, firstWord: 8, lastWordEnd: 10, words: [[0, 8, 10]] })
          .mockResolvedValueOnce({ text: prefix, firstWord: 0, lastWordEnd: 4, words: [[0, 0, 4]] })
          .mockResolvedValueOnce({ text: sign + amount, firstWord: 1, lastWordEnd: 5,
            words: [[0, 1, 2], [sign.length, 3.1, 5]] });
        const partial = await transcribe(file, language, recognize);
        expect(partial).toMatchObject({ text: expected, incomplete: true });
        ok(partial.plan && partial.segments);
        const saved = { text: partial.text, segments: partial.segments, plan: partial.plan };
        await expect(transcribe(file, language, async () => prefix + " " + sign, undefined, saved))
          .rejects.toThrow(/No additional speech/);
        expect(await transcribe(file, language, async () => prefix, undefined, saved))
          .toMatchObject({ text: prefix + (language === "en" ? " " : "") + amount, repaired: true });
      }
    }
  },
);

it.each([
  ["ko", "아버지가 방에", "아버지 가방에", "있다"],
  ["ru", "за то", "зато", "потом"],
  ["ru", "зато", "за то", "потом"],
  ["ja", "利用者 ID", "利用者ID", "です"],
] as const)("再認識で既存の語の間の空白を動かさない（%s、%s → %s）", async (language, original, changed, next) => {
  writeRecording(Buffer.alloc(10 * 5 * 2, 7), 1, 5);
  for (const transcribe of [transcribeDictationWav, transcribeMeetingWav]) {
    for (const reply of [original, changed]) {
      const recognize = vi.fn<() => Promise<SpeechResult>>()
        .mockResolvedValueOnce({ text: original, firstWord: 0, lastWordEnd: 2 })
        .mockResolvedValueOnce({ text: reply, firstWord: 0, lastWordEnd: 2 })
        .mockResolvedValueOnce({ text: next, firstWord: 1, lastWordEnd: 2 });
      const result = await transcribe(file, language, recognize);
      expect(result.incomplete).toBe(reply !== original);
      expect(result.text.startsWith(original)).toBe(true);
      if (reply === original) expect(result.text.endsWith(next)).toBe(true);
    }
  }
});

it.each([
  ["ru-RU", "за", "то"], ["ko", "아버지", "가"], ["el", "καλή", "μερα"],
  ["ar", "كتاب", "ة"], ["hi", "किताब", "ें"], ["he", "שלום", "לך"],
] as const)("再認識で既存の語を別の語に延ばさない（%s、%s｜%s）", async (language, original, suffix) => {
  writeRecording(Buffer.alloc(10 * rate * 2, 7));
  for (const transcribe of [transcribeDictationWav, transcribeMeetingWav]) {
    const recognize = vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce({ text: original, firstWord: 1.4, lastWordEnd: 2 })
      .mockResolvedValueOnce({ text: original + suffix, firstWord: 1.4, lastWordEnd: 2.3 })
      .mockResolvedValueOnce({ text: "OK", firstWord: 0.5, lastWordEnd: 1 });
    expect(await transcribe(file, language, recognize)).toMatchObject({
      text: original + " [00:02–00:10 Unrecognized]", incomplete: true,
    });
  }
});

it.each(["150", "pnpm"])("単語としては一つの %s に複数の認識時刻があれば末尾の位置も照合する", async text => {
  writeRecording(Buffer.alloc(12 * rate * 2, 7));
  for (const transcribe of [transcribeDictationWav, transcribeMeetingWav]) {
    const recognize = vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce({ text, firstWord: 0, lastWordEnd: 4, words: [[0, 0, 1], [2, 3, 4]] })
      .mockResolvedValueOnce({ text: text + "追加", firstWord: 0, lastWordEnd: 5,
        words: [[0, 0, 1], [2, 1, 2], [text.length, 3, 5]] })
      .mockResolvedValueOnce({ text: "後", firstWord: 0, lastWordEnd: 5.5 });
    expect(await transcribe(file, "ja", recognize)).toMatchObject({
      text: text + "[00:04–00:12 未認識]", incomplete: true,
    });
  }
});

it("元の語が別の時刻に移り、その時刻を別の語が覆っている場合は元の結果を保つ", async () => {
  writeRecording(Buffer.alloc(10 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({
    text: "now after. Later.", firstWord: 1, lastWordEnd: 5, words: [[0, 1, 2], [4, 2, 3], [11, 4, 5]],
  }))
    .mockResolvedValueOnce({ text: "Before after.", firstWord: 0, lastWordEnd: 10, words: [[0, 0, 1], [7, 9, 10]] })
    .mockResolvedValueOnce({ text: "Before", firstWord: 0, lastWordEnd: 1 });
  expect(await transcribeDictationWav(file, "en", recognize)).toMatchObject({
    text: "Before [00:01–00:09 Unrecognized] after.", incomplete: true,
  });
});

it("冒頭が未認識のままならその範囲を残して回復した末尾を採用する", async () => {
  writeRecording(Buffer.alloc(20 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "後", firstWord: 2, lastWordEnd: 10 }))
    .mockResolvedValueOnce({ text: "中", firstWord: 8, lastWordEnd: 12 })
    .mockResolvedValueOnce({ text: "中", firstWord: 8, lastWordEnd: 10 });
  expect(await transcribeDictationWav(file, "ja", recognize)).toMatchObject({
    text: "[00:00–00:08 未認識]中後", incomplete: true,
    plan: { gaps: [{ startFrame: 0, endFrame: 40, textOffset: 0, segmentIndex: 0 }] },
  });
});

it.each([0, 0.5, 1])("元の語を保持したとみなすには一フレーム以上の重なりが必要（%s フレーム）", async frames => {
  writeRecording(Buffer.alloc(12 * rate * 2, 7));
  const next = frames ? 0.7 - frames / rate : 3;
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({
    text: "Please release.", firstWord: 1.5, lastWordEnd: 5.5, words: [[0, 1.5, 1.8], [7, 5.1, 5.5]],
  }))
    .mockResolvedValueOnce({ text: "Do not release.", firstWord: 0, lastWordEnd: 11.4,
      words: [[0, 0, 0.3], [3, 0.3, 0.7], [7, 11, 11.4]] })
    .mockResolvedValueOnce({ text: "Do not wait.", firstWord: 0.1, lastWordEnd: 3.4,
      words: [[0, 0.1, 0.1 + 0.2], [3, next, 3.4]] });
  const result = await transcribeDictationWav(file, "en", recognize);
  expect(result).toMatchObject(frames === 1
    ? { text: "Do not wait. Please release.", incomplete: false }
    : { text: "Do not [00:01–00:11 Unrecognized] release.", incomplete: true });
});

it("分割後に後半の別の語を認識しても元の末尾を失ったら元の結果を保持する", async () => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "途中", firstWord: 0, lastWordEnd: 12 }))
    .mockResolvedValueOnce({ text: "前後", firstWord: 0, lastWordEnd: 40, words: [[0, 0, 4], [1, 36, 40]] })
    .mockResolvedValueOnce({ text: "前半", firstWord: 0, lastWordEnd: 20 });
  expect(await transcribeDictationWav(file, "ja", recognize)).toMatchObject({
    text: "前[00:04–00:36 未認識]後", incomplete: true,
  });
});

it.each([4, 14])("分割後も元の語が残る場合は回復できた区間を採用する（再開 %i 秒）", async resume => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "乙後", firstWord: 0, lastWordEnd: 20 }))
    .mockResolvedValueOnce({ text: "前後", firstWord: 0, lastWordEnd: 40, words: [[0, 0, 4], [1, 32, 40]] })
    .mockResolvedValueOnce({ text: "前甲", firstWord: 0, lastWordEnd: 20, words: [[0, 0, 4], [1, resume, 20]] });
  const result = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(result).toMatchObject(resume === 4
    ? { text: "前甲乙後", incomplete: false }
    : { text: "前[00:04–00:14 未認識]甲乙後", incomplete: true });
});

it.each([5, 10])("分割境界で未認識部分が縮まったときは回復した語を残す（後半の再開 %i 秒）", async resume => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "乙後", firstWord: resume, lastWordEnd: 20 }))
    .mockResolvedValueOnce({ text: "前後", firstWord: 0, lastWordEnd: 40, words: [[0, 0, 4], [1, 32, 40]] })
    .mockResolvedValueOnce({ text: "前甲", firstWord: 0, lastWordEnd: 10 });
  expect(await transcribeDictationWav(file, "ja", recognize)).toMatchObject({
    text: `前甲[00:10–00:${20 + resume} 未認識]乙後`, incomplete: true,
    plan: { gaps: [{ startFrame: 50, endFrame: (20 + resume) * 5, textOffset: 2, segmentIndex: 1 }] },
  });
});

it("分割境界の両側で回復した語を残し、残った未認識区間だけを再認識する", async () => {
  const pcm = Buffer.alloc(40 * 5 * 2, 7);
  pcm.fill(9, 150, 250);
  writeRecording(pcm, 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({
    text: "乙後", firstWord: 5, lastWordEnd: 20, words: [[0, 5, 12], [1, 12, 20]],
  }))
    .mockResolvedValueOnce({ text: "前後", firstWord: 0, lastWordEnd: 40, words: [[0, 0, 4], [1, 32, 40]] })
    .mockResolvedValueOnce({ text: "前甲", firstWord: 0, lastWordEnd: 15, words: [[0, 0, 4], [1, 4, 15]] });
  const partial = await transcribeDictationWav(file, "ja", recognize);
  expect(partial).toMatchObject({
    text: "前甲[00:15–00:25 未認識]乙後", incomplete: true,
    plan: { gaps: [{ startFrame: 75, endFrame: 125, textOffset: 2, segmentIndex: 1 }] },
  });
  ok(partial.plan && partial.segments);
  const retried: Buffer[] = [];
  const done = await transcribeDictationWav(file, "ja", async path => {
    retried.push(fs.readFileSync(path).subarray(44));
    return "中";
  }, undefined, { text: partial.text, plan: partial.plan, segments: partial.segments });
  expect(retried).toEqual([pcm.subarray(150, 250)]);
  expect(done).toEqual({ text: "前甲中乙後", incomplete: false, repaired: true });
});

it.each([0, 3, 4])("分割後の長い空白がほぼ無音なら復旧した語と手前の未認識区間を残す（PCM16 振幅 %i）", async level => {
  const second = 5 * 2;
  const pcm = Buffer.alloc(40 * second);
  for (const at of [0, 5, 10, 30]) pcm.fill(7, at * second, (at + 3) * second);
  pcm.fill(Buffer.from([level, 0]), 13 * second, 30 * second);
  writeRecording(pcm, 1, 5);
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "前後", firstWord: 0, lastWordEnd: 33, words: [[0, 0, 3], [1, 30, 33]] })
    .mockResolvedValueOnce({ text: "前中", firstWord: 0, lastWordEnd: 13, words: [[0, 0, 3], [1, 10, 13]] })
    .mockResolvedValueOnce({ text: "後", firstWord: 10, lastWordEnd: 13 });
  const partial = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(partial).toMatchObject({
    text: level < 4 ? "前[00:03–00:10 未認識]中後" : "前[00:03–00:30 未認識]後", incomplete: true,
    plan: { gaps: [{ startFrame: 3 * 5, endFrame: (level < 4 ? 10 : 30) * 5 }] },
  });
});

it.each([
  [true, -3, -3, "序前[00:43–00:50 未認識]中後"], [false, -3, -3, "序前中後"],
  [true, -4, -3, "序前[00:43–01:10 未認識]後"], [true, -3, 4, "序前[00:43–01:10 未認識]後"],
] as const)("録音途中の無音判定に両端の端数フレームの右チャンネルも含める（手前に発話 %s、先頭 %i、末尾 %i）",
  async (earlier, first, last, text) => {
    const frame = 4, second = 5 * frame;
    const pcm = Buffer.alloc(80 * second, 7);
    pcm.fill(0, 40 * second, 40 * second + frame);
    pcm.fill(0, 43 * second, 50 * second).fill(0, 53 * second, 70 * second).fill(0, 73 * second);
    if (earlier) pcm.fill(7, 45 * second, 48 * second);
    // The uncovered 53.15–69.85 s interval starts and ends inside these two stereo frames.
    pcm.writeInt16LE(first, 53 * second + 2);
    pcm.writeInt16LE(last, 70 * second - frame + 2);
    writeRecording(pcm, 2, 5);
    const recognize = vi.fn<(path: string) => Promise<SpeechResult>>()
      .mockResolvedValueOnce({ text: "序", firstWord: 0, lastWordEnd: 40 })
      .mockResolvedValueOnce({ text: "前後", firstWord: 0, lastWordEnd: 33, words: [[0, 0, 3], [1, 30, 33]] })
      .mockResolvedValueOnce({ text: "前中", firstWord: 0, lastWordEnd: 13.15, words: [[0, 0, 3], [1, 10, 13.15]] })
      .mockResolvedValueOnce({ text: "後", firstWord: 9.85, lastWordEnd: 13 });
    const result = await transcribeDictationWav(file, "ja", recognize);
    expect(recognize.mock.calls.map(([path]) => Number(basename(path, ".wav")) / second)).toEqual([0, 40, 40, 60]);
    expect(result).toMatchObject({ text, incomplete: earlier });
  });

it.each([
  ["発話", 22, 15], ["発話", 23 - 1 / rate, 15], ["発話", 23, 15],
  ["発話", 23 - 1 / rate, 14.9], ["発話", 23, 14.9], ["無音", 23 - 1 / rate, 14.9],
  ["無音", 22, 15], ["クリック", 22, 15], ["小さな雑音", 22, 15], ["全て復旧", 22, 15],
] as const)("分割後に元の未認識区間に残った発話だけを次の再認識に残す（%s、再開 %s 秒、前の語の末尾 %s 秒）", async (sound, resume, end) => {
  const second = rate * 2;
  const pcm = Buffer.alloc(40 * second);
  for (const at of [12, resume, 27]) pcm.fill(7, Math.round(at * second), Math.round((at + 3) * second));
  if (sound === "発話" || sound === "全て復旧") pcm.fill(7, 17 * second, 20 * second);
  if (sound === "小さな雑音") pcm.fill(3, 17 * second, 20 * second);
  if (sound === "クリック") pcm.writeInt16LE(32_767, 18 * second);
  writeRecording(pcm);
  const recognize = vi.fn<(path: string) => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "はい。後。", firstWord: 12, lastWordEnd: 30, words: [[0, 12, 15], [3, 27, 30]] })
    .mockResolvedValueOnce(sound === "全て復旧"
      ? { text: "はい。はい。", firstWord: 12, lastWordEnd: 20, words: [[0, 12, 15], [3, 17, 20]] }
      : { text: "はい。", firstWord: 12, lastWordEnd: end })
    .mockImplementationOnce(async path => {
      const cut = Number(basename(path, ".wav")) / second;
      return { text: "はい。後。", firstWord: resume - cut, lastWordEnd: 30 - cut,
        words: [[0, resume - cut, resume + 3 - cut], [3, 27 - cut, 30 - cut]] };
    });
  const result = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  if (sound !== "発話") {
    expect(result).toEqual({ text: sound === "全て復旧" ? "はい。はい。はい。後。" : "はい。はい。後。", incomplete: false });
    return;
  }
  expect(result).toMatchObject({
    text: `はい。[00:15–00:${Math.round(resume)} 未認識]はい。後。`, incomplete: true,
    plan: { gaps: [{ startFrame: 15 * rate, endFrame: Math.round(resume * rate) }] },
  });
  ok(result.segments && result.plan);
  const retry = vi.fn(async (path: string) => {
    const expected = pcm.subarray(15 * second, Math.round(resume * second));
    expect(fs.readFileSync(path).subarray(44).equals(expected)).toBe(true);
    return "はい。";
  });
  const done = await transcribeDictationWav(file, "ja", retry, undefined, {
    text: result.text, segments: result.segments, plan: result.plan,
  });
  expect(retry).toHaveBeenCalledOnce();
  expect(done).toEqual({ text: "はい。はい。はい。後。", repaired: true, incomplete: false });
});

it.each([
  ["分割境界で前の語が短くなる", 40, 14.9, 22, 27, 15],
  ["後半で後の語が遅く始まる", 32, 15, 17, 27.1, 20],
  ["初回が発話なし", 40, 15, 22, 27, 15],
] as const)("再認識で復旧した語を残し、元の範囲内だけを未認識とする（%s）", async (scenario, duration, end, middle, resume, start) => {
  const second = rate * 2;
  const pcm = Buffer.alloc(duration * second);
  for (const at of [12, 17, 22, 27]) pcm.fill(7, at * second, (at + 3) * second);
  writeRecording(pcm);
  const recognize = vi.fn<(path: string) => Promise<SpeechResult>>();
  if (scenario === "初回が発話なし") recognize.mockRejectedValueOnce(new NoSpeechError("No speech", true));
  else recognize.mockResolvedValueOnce({ text: "前後", firstWord: 12, lastWordEnd: 30, words: [[0, 12, 15], [1, 27, 30]] });
  recognize.mockResolvedValueOnce({ text: "前", firstWord: 12, lastWordEnd: end })
    .mockImplementationOnce(async path => {
      const cut = Number(basename(path, ".wav")) / second;
      return { text: "中後", firstWord: middle - cut, lastWordEnd: 30 - cut,
        words: [[0, middle - cut, middle + 3 - cut], [1, resume - cut, 30 - cut]] };
    });
  const partial = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(partial).toMatchObject({
    text: start === 15 ? "前[00:15–00:22 未認識]中後" : "前中[00:20–00:27 未認識]後", incomplete: true,
    plan: { gaps: [{ startFrame: start * rate, endFrame: (start + 7) * rate }] },
  });
});

it.each([
  ["冒頭", false], ["末尾", false], ["冒頭", true], ["末尾", true],
] as const)("分割と履歴の再認識で録音の%sに残る発話を連続音と区別する（連続音 %s）", async (edge, continuous) => {
  const prefix = edge === "冒頭";
  const second = 5 * 2;
  const pcm = Buffer.alloc(20 * second, continuous ? 7 : 0);
  for (const at of prefix ? [0, 7, 13] : [4, 10, 17]) pcm.fill(7, at * second, (at + 3) * second);
  writeRecording(pcm, 1, 5);
  const word = (text: string, firstWord: number) => ({ text, firstWord, lastWordEnd: firstWord + 3 });
  const first = prefix ? word("後", 13) : word("前", 4);
  const split = vi.fn(async (path: string) => {
    const offset = Number(basename(path, ".wav")) / second;
    if (offset === 0) return prefix ? word("中", 7) : first;
    return prefix ? word("後", 13 - offset) : word("中", 10 - offset);
  }).mockResolvedValueOnce(first);
  const auto = await transcribeDictationWav(file, "ja", split);
  expect(split).toHaveBeenCalledTimes(3);
  const saved = await transcribeDictationWav(file, "ja", vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce(first).mockRejectedValue(new SpeechSectionError()));
  ok(saved.plan && saved.segments);
  expect(saved.plan.gaps).toMatchObject([{ startFrame: (prefix ? 0 : 7) * 5, endFrame: (prefix ? 13 : 20) * 5 }]);
  const retry = vi.fn(async () => word("中", prefix ? 7 : 3));
  const manual = await transcribeDictationWav(file, "ja", retry, undefined, {
    text: saved.text, plan: saved.plan, segments: saved.segments,
  });
  expect(retry).toHaveBeenCalledOnce();
  const expected = continuous ? { text: prefix ? "中後" : "前中", incomplete: false } : {
    text: prefix ? "[00:00–00:07 未認識]中後" : "前中[00:13–00:20 未認識]", incomplete: true,
    plan: { gaps: [{ startFrame: (prefix ? 0 : 13) * 5, endFrame: (prefix ? 7 : 20) * 5 }] },
  };
  expect([auto, manual]).toMatchObject([expected, { ...expected, repaired: true }]);
});

it("初回に未認識としなかった短い空白は別の区間の再認識でもそのままにする", async () => {
  const second = rate * 2;
  const pcm = Buffer.alloc(40 * second);
  for (const at of [1, 6, 11, 17, 22]) pcm.fill(7, at * second, (at + 3) * second);
  writeRecording(pcm);
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "前中後", firstWord: 1, lastWordEnd: 25, words: [[0, 1, 4], [1, 11, 14], [2, 22, 25]] })
    .mockResolvedValueOnce({ text: "前中続", firstWord: 1, lastWordEnd: 20, words: [[0, 1, 4], [1, 11, 14], [2, 17, 20]] })
    .mockResolvedValueOnce({ text: "後", firstWord: 1.9, lastWordEnd: 4.9 });
  expect(await transcribeDictationWav(file, "ja", recognize)).toEqual({ text: "前中続後", incomplete: false });
  expect(recognize).toHaveBeenCalledTimes(3);
});

it("短い空白を調べても長い空白の音量基準を変えて再分割しない", async () => {
  const second = rate * 2;
  const pcm = Buffer.alloc(20 * second, 4);
  pcm.fill(7, 0, 10 * second);
  pcm.fill(14, 3 * second, 9 * second);
  writeRecording(pcm);
  const first = await transcribeDictationWav(file, "ja", vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 2 }).mockRejectedValue(new SpeechSectionError()));
  ok(first.plan && first.segments);
  const retry = vi.fn(async () => ({ text: "中後", firstWord: 0, lastWordEnd: 8, words: [[0, 0, 1], [1, 7, 8]] }));
  const result = await transcribeDictationWav(file, "ja", retry, undefined, {
    text: first.text, plan: first.plan, segments: first.segments,
  });
  expect(retry).toHaveBeenCalledOnce();
  expect(result).toEqual({ text: "前中後", repaired: true, incomplete: false });
});

it.each(["dictation", "meeting"])("履歴から再認識する範囲が長くても分割位置をまたぐ発話を残す（%s）", async mode => {
  const second = 5 * 2;
  const pcm = Buffer.alloc(120 * second, 7);
  pcm.fill(0, 77 * second, 84 * second);
  pcm.fill(7, 79 * second, 82 * second);
  writeRecording(pcm, 1, 5);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const first = await transcribe(file, "ja", vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce("前").mockRejectedValue(new SpeechSectionError()));
  ok(first.plan && first.segments);
  const retry = vi.fn(async (path: string) => {
    const start = Number(basename(path, ".wav")) / second;
    return start === 40 ? { text: "中", firstWord: 0, lastWordEnd: 37 }
      : { text: "後", firstWord: 84 - start, lastWordEnd: 120 - start };
  });
  const result = await transcribe(file, "ja", retry, undefined, {
    text: first.text, plan: first.plan, segments: first.segments,
  });
  expect(retry).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({ text: "前中[01:17–01:24 未認識]後", incomplete: true, repaired: true,
    plan: { gaps: [{ startFrame: 77 * 5, endFrame: 84 * 5 }] } });
});

it.each([
  ["dictation", true], ["dictation", false], ["meeting", true], ["meeting", false],
] as const)("履歴の再分割で数字が並ぶとき、分割境界の未認識区間を残す（%s、発話 %s）", async (mode, audible) => {
  const pcm = Buffer.alloc(120 * 10, 7).fill(0, 770, 840);
  if (audible) pcm.fill(7, 790, 820);
  writeRecording(pcm, 1, 5);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const first = await transcribe(file, "ja", vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce("前").mockRejectedValue(new SpeechSectionError()));
  ok(first.plan && first.segments);
  const middle = { text: "中", firstWord: 0, lastWordEnd: 18 };
  const retry = vi.fn<(path: string) => Promise<SpeechResult>>()
    .mockResolvedValueOnce(middle).mockResolvedValueOnce(middle)
    .mockResolvedValueOnce({ text: "15", firstWord: audible ? 1.6 : 1, lastWordEnd: audible ? 17.6 : 17 })
    .mockResolvedValueOnce({ text: "0円", firstWord: audible ? 5.2 : 4, lastWordEnd: audible ? 41.2 : 40 });
  const result = await transcribe(file, "ja", retry, undefined, {
    text: first.text, plan: first.plan, segments: first.segments,
  });
  expect(retry.mock.calls.map(([path]) => Number(basename(path, ".wav")) / 10))
    .toEqual(audible ? [40, 40, 59.4, 78.8] : [40, 40, 60, 80]);
  expect(result).toMatchObject({
    text: audible ? "前中15[01:17–01:24 未認識]0円" : "前中[00:58–01:24 未認識]0円", incomplete: true, repaired: true,
    plan: { gaps: [{ startFrame: (audible ? 77 : 58) * 5, endFrame: 84 * 5 }] },
  });
  if (!audible) return;
  ok(result.plan && result.segments);
  const remaining = vi.fn(async (path: string) => {
    expect(fs.readFileSync(path).subarray(44)).toEqual(pcm.subarray(770, 840));
    return "と";
  });
  const done = await transcribe(file, "ja", remaining, undefined, {
    text: result.text, plan: result.plan, segments: result.segments,
  });
  expect(remaining).toHaveBeenCalledOnce();
  expect(done).toMatchObject({ text: "前中15と0円", incomplete: false, repaired: true });
});

it.each(["dictation", "meeting"])("履歴の再認識で冒頭、途中、末尾に残った発話を未認識とする（%s）", async mode => {
  const second = rate * 2;
  const pcm = Buffer.alloc(40 * second);
  for (const at of [12, 17, 22, 27, 32]) pcm.fill(7, at * second, (at + 3) * second);
  writeRecording(pcm);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const first = await transcribe(file, "ja", vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "前後", firstWord: 12, lastWordEnd: 35, words: [[0, 12, 15], [1, 32, 35]] })
    .mockRejectedValue(new SpeechSectionError()));
  ok(first.plan && first.segments);
  const saved = { text: first.text, plan: first.plan, segments: first.segments };
  for (const [left, right, text, start] of [
    [7, 12, "前[00:15–00:22 未認識]甲乙後", 15],
    [2, 12, "前甲[00:20–00:27 未認識]乙後", 20],
    [2, 7, "前甲乙[00:25–00:32 未認識]後", 25],
  ] as const) {
    const retry = vi.fn(async () => ({ text: "甲乙", firstWord: left, lastWordEnd: right + 3,
      words: [[0, left, left + 3], [1, right, right + 3]] }));
    const partial = await transcribe(file, "ja", retry, undefined, saved);
    expect(retry).toHaveBeenCalledOnce();
    expect(partial).toMatchObject({ text, repaired: true, incomplete: true,
      plan: { gaps: [{ startFrame: start * rate, endFrame: (start + 7) * rate }] } });
    ok(partial.plan && partial.segments);
    const done = await transcribe(file, "ja", async () => "中", undefined, {
      text: partial.text, plan: partial.plan, segments: partial.segments,
    });
    expect(done).toMatchObject({ text: text.replace(/\[.*\]/, "中"), repaired: true, incomplete: false });
  }
});

it.each([
  ["en", "Before ", "after.", ".", "again!", "Before again! after."],
  ["ja", "前", "後", "🎙️", "「東京」", "前「東京」後"],
  ["ja", "前", "後", "、…！", "７。", "前７。後"],
] as const)("音声入力の再試行で記号だけなら未認識のままにし、語に付く記号は残す（%s、%s｜%s、%s）",
  async (language, before, after, symbols, words, text) => {
    writeRecording(Buffer.alloc(10 * 5 * 2, 7), 1, 5);
    const first = await transcribeDictationWav(file, language, async path => {
      if (path !== file) throw new NoSpeechError("No speech", false);
      return { text: before + after, firstWord: 0, lastWordEnd: 10, words: [[0, 0, 1], [before.length, 9, 10]] };
    });
    ok(first.plan && first.segments);
    const saved = { text: first.text, plan: first.plan, segments: first.segments };
    await expect(transcribeDictationWav(file, language, async () => symbols, undefined, saved))
      .rejects.toThrow(/No additional speech/);
    expect(await transcribeDictationWav(file, language, async () => words, undefined, saved))
      .toEqual({ text, incomplete: false, repaired: true });
  });

it("再試行で絵文字しか返らない区間は残し、別の区間で認識した語と元の句読点を保つ", async () => {
  writeRecording(Buffer.alloc(20 * 5 * 2, 7), 1, 5);
  const first = await transcribeDictationWav(file, "ja", async path => {
    if (path !== file) throw new NoSpeechError("No speech", false);
    return { text: "前！中。後", firstWord: 0, lastWordEnd: 20, words: [[0, 0, 1], [2, 9, 10], [4, 18, 20]] };
  });
  ok(first.plan && first.segments);
  const retry = vi.fn(async () => ({ text: "🎙", firstWord: 0, lastWordEnd: 8 }))
    .mockResolvedValueOnce({ text: "はい、", firstWord: 0, lastWordEnd: 8 });
  const partial = await transcribeDictationWav(file, "ja", retry, undefined, {
    text: first.text, segments: first.segments, plan: first.plan,
  });
  expect(partial).toMatchObject({ text: "前！はい、中。[00:10–00:18 未認識]後", incomplete: true, repaired: true,
    plan: { gaps: [{ startFrame: 50, endFrame: 90, textOffset: 7, segmentIndex: 3 }] } });
});

it.each([
  [160, 40, 80, "前[00:40–01:20 未認識]続き。後", ["！", "続き。"]],
  [120, 40, 60, "前[00:40–01:00 未認識]続き。後", [new NoSpeechError("No speech", true), "！", "続き。"]],
  [120, 40, 49, "前[00:40–00:49 未認識]続き。後",
    [{ text: "！続き。", firstWord: 0, lastWordEnd: 40, words: [[0, 0, 1], [1, 9, 40]] }]],
  [120, 71, 80, "前続き。[01:11–01:20 未認識]後",
    [{ text: "続き。！", firstWord: 0, lastWordEnd: 40, words: [[0, 0, 31], [3, 39, 40]] }]],
] as const)("長い区間の再試行で記号しか認識できない音声を残す（全%i秒のうち%i–%i秒）", async (seconds, from, to, text, replies) => {
  writeRecording(Buffer.alloc(seconds * 5 * 2, 7), 1, 5);
  const error = new NoSpeechError("No speech", false);
  const recognize = vi.fn(async () => "後").mockResolvedValueOnce("前").mockRejectedValueOnce(error);
  if (seconds === 160) recognize.mockRejectedValueOnce(error);
  const first = await transcribeDictationWav(file, "ja", recognize);
  ok(first.plan && first.segments);
  const retry = vi.fn(async (): Promise<SpeechResult> => { throw error; });
  for (const reply of replies) {
    if (reply instanceof NoSpeechError) retry.mockRejectedValueOnce(reply);
    else retry.mockResolvedValueOnce(reply);
  }
  const partial = await transcribeDictationWav(file, "ja", retry, undefined, {
    text: first.text, segments: first.segments, plan: first.plan,
  });
  expect(partial).toMatchObject({ text, incomplete: true, repaired: true,
    plan: { gaps: [{ startFrame: from * 5, endFrame: to * 5 }] } });
});

it.each([
  { words: [[0, 0, 1], [1, 18, 19.1], [2, 19, 20]], lastWordEnd: 20 },
  { words: [], lastWordEnd: 20 },
  { words: undefined, lastWordEnd: 22 },
])("履歴から再試行した時刻が不正なら、その部分だけを再試行可能なまま残す（$words, $lastWordEnd）",
  async ({ words, lastWordEnd }) => {
    writeRecording(Buffer.alloc(120 * 5 * 2, 7), 1, 5);
    const missing = new NoSpeechError("No speech", true);
    const recognize = vi.fn(async () => "後").mockResolvedValueOnce("前").mockRejectedValueOnce(missing)
      .mockRejectedValueOnce(missing).mockRejectedValueOnce(missing);
    const first = await transcribeDictationWav(file, "ja", recognize);
    ok(first.plan && first.segments);
    const repair = { text: first.text, segments: first.segments, plan: first.plan };
    const rejected = { text: "甲乙丙", firstWord: 0, lastWordEnd, words };
    await expect(transcribeDictationWav(file, "ja", async () => ({ ...rejected, lastWordEnd: lastWordEnd * 2 }),
      undefined, repair)).rejects.toThrow("No additional speech");
    const retry = vi.fn(async (): Promise<SpeechResult> => "中").mockRejectedValueOnce(missing)
      .mockResolvedValueOnce(rejected);
    const partial = await transcribeDictationWav(file, "ja", retry, undefined, repair);
    expect(partial).toMatchObject({ text: "前[00:40–01:00 未認識]中後", incomplete: true, repaired: true,
      plan: { gaps: [{ startFrame: 200, endFrame: 300 }] } });
    ok(partial.plan && partial.segments);
    await expect(transcribeDictationWav(file, "ja", async () => ({ text: "甲", firstWord: 0, lastWordEnd: 20 }),
      undefined, { text: partial.text, segments: partial.segments, plan: partial.plan }))
      .resolves.toEqual({ text: "前甲中後", incomplete: false, repaired: true });
  });

function speechAcrossCut(resume = 5) {
  return vi.fn(async () => ({ text: "後", firstWord: resume, lastWordEnd: 40 }))
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 35 });
}

it.each([
  ["ja-JP", "予算は15", "0円です", "予算は15 0円です"],
  ["zh-Hans", "用NPM", "PM发布", "用NPM PM发布"],
  ["ja", "NPM", "P Mです", "NPM P Mです"],
  ["ja", "N P M", "PMです", "N P M PMです"],
  ["zh", "用Ｎ　Ｐ　Ｍ", "Ｐ Ｍ发布", "用Ｎ　Ｐ　Ｍ Ｐ Ｍ发布"],
  ["ja", "金額は１５", "，０００円", "金額は１５ ，０００円"],
  ["zh", "時間是９：", "３０", "時間是９： ３０"],
  ["ja", "値は二", "点五です。", "値は二 点五です。"],
  ["ja", "番号は𝟙𝟝", "０です。", "番号は𝟙𝟝 ０です。"],
  ["ja", "東京", "駅で150円です。", "東京駅で150円です。"],
  ["ja", "金額は15", "万円。", "金額は15万円。"],
  ["ja", "Wi-", "Fiです。", "Wi-Fiです。"],
  ["ja", "OpenAI", "SDKです。", "OpenAISDKです。"],
  ["ja", "XML", "Parserです。", "XMLParserです。"],
  ["ja", "15、", "0です。", "15、0です。"],
] as const)("長い音声入力で独立した認識結果の境界を保つ（%s、%s と %s）", async (language, left, right, text) => {
  writeRecording(Buffer.alloc(800, 7).fill(0, 390, 410), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: right, firstWord: 1, lastWordEnd: 40 }))
    .mockResolvedValueOnce({ text: left, firstWord: 0, lastWordEnd: 39 });
  const result = await transcribeDictationWav(file, language, recognize);
  expect(recognize).toHaveBeenCalledTimes(2);
  expect(result).toEqual({ text, incomplete: false });
  // Standard cleanup normalizes wide spaces. The raw result above keeps them.
  expect(formatDictation(result.text, undefined, language)).toBe(text.replaceAll("　", " "));
});

it.each([
  ["予算は15", "0円です。"], ["時刻は９：", "３０"], ["使うのはPN", "PMです"], ["計算は二", "点五"],
] as const)("発話の切れ目が分からないときは %s と %s を分けない", async (left, right) => {
  writeRecording(Buffer.alloc(800, 7), 1, 5);
  for (const transcribe of [transcribeDictationWav, transcribeMeetingWav]) {
    const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: right, firstWord: 0, lastWordEnd: 40 }))
      .mockResolvedValueOnce({ text: left, firstWord: 0, lastWordEnd: 40 });
    expect((await transcribe(file, "ja", recognize)).text).toBe(left + right);
    const untimed = vi.fn(async (): Promise<string> => right).mockResolvedValueOnce(left);
    expect((await transcribe(file, "ja", untimed)).text).toBe(left + right);
  }
});

it("会議のプレビューと無音区間後の発言が一語にならず、認識時刻と表記を保つ", async () => {
  const pcm = Buffer.alloc(1200, 7).fill(0, 400, 802);
  writeRecording(pcm, 1, 5);
  const digest = createHash("sha256").update(pcm.subarray(0, 400)).digest("hex");
  const cache = new Map([[0, { bytes: 400, digest, result: "NPM" }]]);
  const recognize = vi.fn(async () => "PM  150");
  expect(await transcribeMeetingWav(file, "ja", recognize, cache)).toEqual({
    text: "NPM PM  150", incomplete: false,
    segments: [{ atMs: 0, text: "NPM" }, { atMs: 80_000, text: "PM  150" }],
  });
  expect(recognize).toHaveBeenCalledOnce();
});

it.each([1.8, 2, 9])("数値を含む録音を履歴から全体再認識しても発話の区切りは同じ（%s 秒）", async pause => {
  writeRecording(Buffer.alloc(800, 7).fill(0, 400, 400 + pause * 10), 1, 5);
  for (const retry of [undefined, "partial", "complete"] as const) {
    const recognize = vi.fn(async () => ({ text: "0円", firstWord: pause, lastWordEnd: 40 }))
      .mockResolvedValueOnce({ text: "15", firstWord: 0, lastWordEnd: 40 });
    expect(await transcribeDictationWav(file, "ja", recognize, undefined, retry))
      .toEqual({ text: pause < 2 ? "150円" : "15 0円", incomplete: false });
    expect(recognize).toHaveBeenCalledTimes(2);
  }
});

it("音声入力で認識時刻がなくても、無音の区間を挟んだ発話は区切る", async () => {
  writeRecording(Buffer.alloc(1200, 7).fill(0, 400, 802), 1, 5);
  const recognize = vi.fn(async () => "0円").mockResolvedValueOnce("15");
  expect(await transcribeDictationWav(file, "ja", recognize)).toEqual({ text: "15 0円", incomplete: false });
  expect(recognize).toHaveBeenCalledTimes(2);
});

it.each([
  [0, 0, "二点五", "15.5円"],
  [4, 0, "二 点五", "15 .5円"],
  [0, 4, "二点 五", "15. 5円"],
  [4, 4, "二 点 五", "15 . 5円"],
] as const)("単独の小数点の前後で、それぞれの長い間に空白を置く（前 %s 秒・後 %s 秒）", async (before, after, text, amount) => {
  const pcm = Buffer.alloc(1200, 7);
  pcm.fill(0, 400, 400 + before * 10).fill(0, 800, 800 + after * 10);
  writeRecording(pcm, 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "五", firstWord: after, lastWordEnd: 40 }))
    .mockResolvedValueOnce("二").mockResolvedValueOnce({ text: "点", firstWord: before, lastWordEnd: 40 });
  expect(await transcribeDictationWav(file, "ja", recognize)).toEqual({ text, incomplete: false });
  const meeting = vi.fn(async (): Promise<SpeechResult> => ({ text: "5円", firstWord: after, lastWordEnd: 40 }))
    .mockResolvedValueOnce("15").mockResolvedValueOnce({ text: ".", firstWord: before, lastWordEnd: 40 });
  const result = await transcribeMeetingWav(file, "ja", meeting);
  expect(result.text).toBe(amount);
  // Standard cleanup can attach a trailing full stop to the prior sentence.
  // It must never turn the second amount into a fraction across a pause.
  expect(formatDictation(result.text, undefined, "ja")).toBe(after ? "15. 5円" : amount);
  expect(result.segments?.map(segment => segment.text)).toEqual(["15", ".", "5円"]);
});

it.each(["dictation", "meeting"])("片側だけを再認識したときも反対端の数字と別の発話を区切る（%s）", async mode => {
  writeRecording(Buffer.alloc(800, 7).fill(0, 390, 410), 1, 5);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "金額は15", firstWord: 10, lastWordEnd: 39, words: [[0, 10, 16], [3, 20, 39]] })
    .mockResolvedValueOnce({ text: "先ほど。金額は", firstWord: 0, lastWordEnd: 16, words: [[0, 0, 10], [4, 10, 16]] })
    .mockResolvedValueOnce({ text: "15", firstWord: 0, lastWordEnd: 19 })
    .mockResolvedValueOnce({ text: "0円", firstWord: 1, lastWordEnd: 40 });
  expect(await transcribe(file, "ja", recognize)).toMatchObject({ text: "先ほど。金額は15 0円", incomplete: false });
  expect(recognize).toHaveBeenCalledTimes(4);
  const suffix = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "金額は15", firstWord: 0, lastWordEnd: 39 })
    .mockResolvedValueOnce({ text: "0円", firstWord: 1, lastWordEnd: 30, words: [[0, 1, 18], [1, 20, 30]] })
    .mockResolvedValueOnce({ text: "0", firstWord: 1, lastWordEnd: 18 })
    .mockResolvedValueOnce({ text: "円です。", firstWord: 0, lastWordEnd: 20, words: [[0, 0, 10], [1, 10, 20]] });
  expect(await transcribe(file, "ja", suffix)).toMatchObject({ text: "金額は15 0円です。", incomplete: false });
  expect(suffix).toHaveBeenCalledTimes(4);
});

it.each([
  ["NPM", "P", "M", "NPM PM"],
  ["NPM", "XML", "Parser", "NPMXMLParser"],
  ["NPM", "Ｐ", "Ｍ", "NPM ＰＭ"],
] as const)("再認識で %s の後の %s と %s が分割されても一語として判定する", async (left, a, b, expected) => {
  writeRecording(Buffer.alloc(800, 7).fill(0, 390, 410), 1, 5);
  for (const transcribe of [transcribeDictationWav, transcribeMeetingWav]) {
    const recognize = vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce({ text: left, firstWord: 0, lastWordEnd: 39 })
      .mockResolvedValueOnce({ text: a + b, firstWord: 1, lastWordEnd: 30, words: [[0, 1, 18], [a.length, 20, 30]] })
      .mockResolvedValueOnce({ text: a, firstWord: 1, lastWordEnd: 18 })
      .mockResolvedValueOnce({ text: b + "終わり。", firstWord: 0, lastWordEnd: 20, words: [[0, 0, 10], [b.length, 10, 20]] });
    expect(await transcribe(file, "ja", recognize)).toMatchObject({ text: expected + "終わり。", incomplete: false });
    expect(recognize).toHaveBeenCalledTimes(4);
  }
});

it.each([
  ["NP", "M", "NPM PM"],
  ["Open", "AI", "OpenAIPM"],
] as const)("再認識で %s と %s が分割されても次の発話との区切りを保つ", async (a, b, expected) => {
  writeRecording(Buffer.alloc(800, 7).fill(0, 390, 410), 1, 5);
  for (const transcribe of [transcribeDictationWav, transcribeMeetingWav]) {
    const recognize = vi.fn<() => Promise<SpeechResult>>()
      .mockResolvedValueOnce({ text: a + b, firstWord: 10, lastWordEnd: 39, words: [[0, 10, 16], [a.length, 20, 39]] })
      .mockResolvedValueOnce({ text: "前。" + a, firstWord: 0, lastWordEnd: 16, words: [[0, 0, 10], [2, 10, 16]] })
      .mockResolvedValueOnce({ text: b, firstWord: 0, lastWordEnd: 19 })
      .mockResolvedValueOnce({ text: "PM", firstWord: 1, lastWordEnd: 40 });
    expect(await transcribe(file, "ja", recognize)).toMatchObject({ text: "前。" + expected, incomplete: false });
    expect(recognize).toHaveBeenCalledTimes(4);
  }
});

it.each(["dictation", "meeting"])("別々の数字の間に空白を入れても後の未認識区間だけを復旧する（%s）", async mode => {
  writeRecording(Buffer.alloc(1200, 7).fill(0, 390, 410), 1, 5);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "📆  15", firstWord: 0, lastWordEnd: 39 })
    .mockResolvedValueOnce({ text: "0円。", firstWord: 1, lastWordEnd: 40 }).mockRejectedValueOnce(new SpeechSectionError());
  const first = await transcribe(file, "ja", recognize);
  const prefix = "📆  15 0円。";
  expect(first.text).toBe(prefix + "[01:20–02:00 未認識]");
  ok(first.plan && first.segments);
  expect(first.plan.gaps).toEqual([{ startFrame: 400, endFrame: 600, textOffset: prefix.length, segmentIndex: 2 }]);
  const retry = vi.fn(async () => "終わり。");
  const repaired = await transcribe(file, "ja", retry, undefined, {
    text: first.text, plan: first.plan, segments: first.segments,
  });
  expect(retry).toHaveBeenCalledOnce();
  expect(repaired).toMatchObject({ text: prefix + "終わり。", incomplete: false, repaired: true });
});

it("通常の認識境界をまたぐ十秒の音声を未認識とし、その範囲だけ再認識する", async () => {
  const pcm = Buffer.alloc(800, 7);
  writeRecording(pcm, 1, 5);
  const recognize = speechAcrossCut();
  const first = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(2);
  expect(first).toMatchObject({
    text: "前[00:35–00:45 未認識]後", incomplete: true,
    segments: [{ atMs: 0, text: "前" }, { atMs: 35_000, text: "[00:35–00:45 未認識]" }, { atMs: 45_000, text: "後" }],
    plan: { gaps: [{ startFrame: 175, endFrame: 225, textOffset: 1, segmentIndex: 1 }] },
  });
  ok(first.plan && first.segments);
  const retried: Buffer[] = [];
  const repaired = await transcribeDictationWav(file, "ja", async path => {
    retried.push(fs.readFileSync(path).subarray(44));
    return "中";
  }, undefined, { text: first.text, plan: first.plan, segments: first.segments });
  expect(retried).toEqual([pcm.subarray(350, 450)]);
  expect(repaired).toEqual({ text: "前中後", incomplete: false, repaired: true });
});

it.each([0, 1])("プレビュー後の境界では累積時刻で八秒以上の未認識区間だけを残す（不足 %i フレーム）", async short => {
  const bytes = 40 * 5 * 4;
  const pcm = Buffer.alloc(4 * bytes, 7);
  writeRecording(pcm, 2, 5);
  const digest = createHash("sha256").update(pcm.subarray(0, bytes)).digest("hex");
  const cache = new Map<number, { bytes: number; digest: string; result: SpeechResult }>([
    [0, { bytes, digest, result: "序" }], [bytes, { bytes, digest, result: "章" }],
    [2 * bytes, { bytes, digest, result: { text: "前", firstWord: 0, lastWordEnd: 40 - 4.02 } }],
  ]);
  const recognize = vi.fn(async () => ({ text: "後", firstWord: 8 - 4.02 - short / 5, lastWordEnd: 40 }));
  const result = await transcribeDictationWav(file, "ja", recognize, cache);
  expect(recognize).toHaveBeenCalledOnce();
  expect(result).toMatchObject(short ? { text: "序章前後", incomplete: false } : {
    text: "序章前[01:56–02:04 未認識]後", incomplete: true,
    plan: { gaps: [{ startFrame: 580, endFrame: 619, textOffset: 3, segmentIndex: 3 }] },
  });
});

it.each(["無音", "クリック音", "小さな雑音"])("通常の認識境界にある%sを未認識にしない", async noise => {
  const pcm = Buffer.alloc(800, 7);
  pcm.fill(noise === "小さな雑音" ? 3 : 0, 350, 450);
  if (noise === "クリック音") pcm.writeInt16LE(32_767, 370);
  writeRecording(pcm, 1, 5);
  expect(await transcribeDictationWav(file, "ja", speechAcrossCut())).toEqual({ text: "前後", incomplete: false });
});

it("八秒未満の空白や会議と通常の文字起こしでは境界の音声を再読しない", async context => {
  writeRecording(Buffer.alloc(800, 7), 1, 5);
  const reads = vi.spyOn(PcmWave, "readExactly");
  context.onTestFinished(() => reads.mockRestore());
  expect(await transcribeDictationWav(file, "ja", speechAcrossCut(2))).toEqual({ text: "前後", incomplete: false });
  expect(await transcribeWav(file, "ja", speechAcrossCut())).toBe("前後");
  expect(await transcribeMeetingWav(file, "ja", speechAcrossCut())).toMatchObject({ text: "前後", incomplete: false });
  expect(reads.mock.calls.filter(([, , size]) => size > 450)).toHaveLength(0);
  await transcribeDictationWav(file, "ja", speechAcrossCut());
  expect(reads.mock.calls.filter(([, , size]) => size > 450)).toHaveLength(1);
});

it.each([true, false])("境界に隣接する再分割結果の時刻がなければ隣の語の時刻で補わない（前半を再分割 %s）", async left => {
  writeRecording(Buffer.alloc(800, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => "中");
  if (!left) recognize.mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 35 });
  recognize.mockRejectedValueOnce(new NoSpeechError("No speech", true))
    .mockResolvedValueOnce(left ? { text: "前", firstWord: 0, lastWordEnd: 20 } : "中")
    .mockResolvedValueOnce(left ? "中" : { text: "後", firstWord: 0, lastWordEnd: 20 });
  if (left) recognize.mockResolvedValueOnce({ text: "後", firstWord: 5, lastWordEnd: 40 });
  expect(await transcribeDictationWav(file, "ja", recognize)).toEqual({ text: "前中後", incomplete: false });
});

it.each([true, false])("再分割で末尾の無音を飛ばしても次の認識までの音声を確認する（音声 %s）", async audible => {
  writeRecording(Buffer.alloc(800, 7).fill(0, 200, audible ? 410 : 450), 1, 5);
  const recognize = vi.fn(async () => ({ text: "後", firstWord: 5, lastWordEnd: 40 }))
    .mockRejectedValueOnce(new NoSpeechError("No speech", true))
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 20 });
  const result = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(result).toMatchObject(audible ? {
    text: "前[00:20–00:45 未認識]後", incomplete: true,
    plan: { gaps: [{ startFrame: 100, endFrame: 225, textOffset: 1, segmentIndex: 1 }] },
  } : { text: "前後", incomplete: false });
});

it.each([true, false])("再分割で冒頭の無音を飛ばしても前の認識からの音声を確認する（音声 %s）", async audible => {
  writeRecording(Buffer.alloc(800, 7).fill(0, audible ? 390 : 350, 610), 1, 5);
  const recognize = vi.fn(async () => ({ text: "後", firstWord: 0, lastWordEnd: 20 }))
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 35 })
    .mockRejectedValueOnce(new NoSpeechError("No speech", true));
  const result = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(result).toMatchObject(audible ? {
    text: "前[00:35–01:00 未認識]後", incomplete: true,
    plan: { gaps: [{ startFrame: 175, endFrame: 300, textOffset: 1, segmentIndex: 1 }] },
  } : { text: "前後", incomplete: false });
});

it("再分割した区間の間に長い無音が続いても隣接する二区間を超えて再読しない", async context => {
  writeRecording(Buffer.alloc(6000, 7).fill(0, 200, 5810), 1, 5);
  const reads = vi.spyOn(PcmWave, "readExactly");
  context.onTestFinished(() => reads.mockRestore());
  const error = new NoSpeechError("No speech", true);
  const recognize = vi.fn(async () => ({ text: "後", firstWord: 1, lastWordEnd: 20 }))
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 20 })
    .mockRejectedValueOnce(error);
  expect(await transcribeDictationWav(file, "ja", recognize)).toEqual({ text: "前後", incomplete: false });
  expect(recognize).toHaveBeenCalledTimes(4);
  expect(reads.mock.calls.every(([, , size]) => size <= 2 * 45 * 5 * 2)).toBe(true);
});

it("再分割後の未認識区間と次の認識までの短い空白を一つの範囲にまとめる", async () => {
  writeRecording(Buffer.alloc(800, 7), 1, 5);
  const recognize = vi.fn(async () => ({ text: "後", firstWord: 5, lastWordEnd: 40 }))
    .mockRejectedValueOnce(new NoSpeechError("No speech", true))
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 20 })
    .mockResolvedValueOnce({ text: "中", firstWord: 0, lastWordEnd: 10 });
  expect(await transcribeDictationWav(file, "ja", recognize)).toMatchObject({
    text: "前中[00:30–00:45 未認識]後", incomplete: true,
    plan: { gaps: [{ startFrame: 150, endFrame: 225, textOffset: 2, segmentIndex: 2 }] },
  });
});

it.each([
  ["先の末尾", 20, 45, 80],
  ["次の冒頭", 35, 60, 80],
  ["両方の内側", 18, 62, 80],
  ["中央のリクエスト全体", 35, 85, 120],
  ["連続するリクエスト全体", 35, 165, 200],
] as const)("%sで発話検出に失敗しても隣の短い音声を含めて再試行する", async (_, from, to, duration) => {
  const pcm = Buffer.alloc(duration * 10, 7);
  writeRecording(pcm, 1, 5);
  // Every 40-second request containing a failure splits once at its midpoint.
  const first = await transcribeDictationWav(file, "ja", async path => {
    const start = Number(basename(path, ".wav")) / 10;
    const end = start + (fs.statSync(path).size - 44) / 10;
    if (end <= from + 5) return { text: "前", firstWord: 0, lastWordEnd: from - start };
    if (start >= to - 5) return { text: "後", firstWord: to - start, lastWordEnd: end - start };
    throw new NoSpeechError("No speech", true);
  });
  expect(first).toMatchObject({ incomplete: true,
    plan: { gaps: [{ startFrame: from * 5, endFrame: to * 5, textOffset: 1, segmentIndex: 1 }] } });
  ok(first.plan && first.segments);
  const retried: Buffer[] = [];
  const result = await transcribeDictationWav(file, "ja", async path => {
    retried.push(fs.readFileSync(path).subarray(44));
    return "中";
  }, undefined, { text: first.text, segments: first.segments, plan: first.plan });
  expect(Buffer.concat(retried)).toEqual(pcm.subarray(from * 10, to * 10));
  expect(result).toEqual({ text: "前" + "中".repeat(retried.length) + "後", incomplete: false, repaired: true });
});

it.each([true, false])("失敗した半分を拡張するとき、時刻のない反対側の発言を含めない（左側 %s）", async left => {
  writeRecording(Buffer.alloc(800, 7), 1, 5);
  const missing = new NoSpeechError("No speech", true);
  const recognize = vi.fn(async (): Promise<SpeechResult> => "後");
  if (!left) recognize.mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 35 });
  recognize.mockRejectedValueOnce(missing);
  if (left) recognize.mockResolvedValueOnce("前");
  recognize.mockRejectedValueOnce(missing);
  if (left) recognize.mockResolvedValueOnce({ text: "後", firstWord: 5, lastWordEnd: 40 });
  const result = await transcribeDictationWav(file, "ja", recognize);
  expect(result.text).toBe(left ? "前[00:20–00:45 未認識]後" : "前[00:35–01:00 未認識]後");
});

it.each([true, false])("欠落扱いの記号の時刻で隣の音声を確定しない（前の区間を分割 %s）", async left => {
  writeRecording(Buffer.alloc(800, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "後", firstWord: 5, lastWordEnd: 40 }));
  if (!left) recognize.mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 35 });
  recognize.mockRejectedValueOnce(new NoSpeechError("No speech", true));
  if (left) recognize.mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 20 })
    .mockResolvedValueOnce({ text: "中！", firstWord: 0, lastWordEnd: 20, words: [[0, 0, 11], [1, 19, 20]] });
  else recognize.mockResolvedValueOnce({ text: "！中", firstWord: 0, lastWordEnd: 20, words: [[0, 0, 1], [1, 9, 20]] })
    .mockResolvedValueOnce({ text: "後", firstWord: 0, lastWordEnd: 20 });
  const result = await transcribeDictationWav(file, "ja", recognize);
  expect(result.text).toBe(left ? "前中[00:31–00:45 未認識]後" : "前[00:35–00:49 未認識]中後");
});

it("無音のリクエストに隣接する両端の音声だけを残し、長い無音を再試行に含めない", async () => {
  writeRecording(Buffer.alloc(1200, 7).fill(0, 400, 800), 1, 5);
  const recognize = vi.fn(async (path: string) => {
    const start = Number(basename(path, ".wav")) / 10;
    return start === 0 ? { text: "前", firstWord: 0, lastWordEnd: 35 }
      : { text: "後", firstWord: 85 - start, lastWordEnd: 120 - start };
  });
  const result = await transcribeDictationWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(2);
  expect(result.text).toBe("前[00:35–00:40 未認識][01:20–01:25 未認識]後");
});

it("別々の未認識区間を再認識するときは保存した中間の語をまたいで空白を作らない", async () => {
  writeRecording(Buffer.alloc(1200, 7), 1, 5);
  const error = new NoSpeechError("No speech", false);
  const first = await transcribeDictationWav(file, "ja", vi.fn(async () => "中")
    .mockRejectedValueOnce(error).mockResolvedValueOnce("中").mockRejectedValueOnce(error));
  ok(first.plan && first.segments);
  const repaired = await transcribeDictationWav(file, "ja", speechAcrossCut(), undefined, {
    text: first.text, plan: first.plan, segments: first.segments,
  });
  expect(repaired).toEqual({ text: "前中後", incomplete: false, repaired: true });
});

it("never returns a dictation containing only gaps, or replaces a partial with another failed repair", async () => {
  writeRecording(Buffer.alloc(80 * 5 * 2, 7), 1, 5);
  const error = new NoSpeechError("No speech", false);
  const recognize = vi.fn(async () => { throw error; });
  await expect(transcribeDictationWav(file, "ja", recognize)).rejects.toBe(error);
  expect(recognize).toHaveBeenCalledTimes(2);
  const partial = await transcribeDictationWav(file, "ja", vi.fn(async () => "後").mockRejectedValueOnce(error));
  ok(partial.plan && partial.segments);
  await expect(transcribeDictationWav(file, "ja", recognize, undefined, {
    text: partial.text, plan: partial.plan, segments: partial.segments,
  })).rejects.toThrow(/no additional speech/i);
  expect(recognize).toHaveBeenCalledTimes(3);
});

it.each([
  [15, true], [40, false],
] as const)("does not resubmit %i seconds of dictation with onDevice=%s", async (seconds, onDevice) => {
  writeRecording(Buffer.alloc(seconds * rate * 2, 5));
  const error = new NoSpeechError("No speech", onDevice);
  const recognize = vi.fn(async () => { throw error; });
  await expect(transcribeWav(file, "en", recognize)).rejects.toBe(error);
  expect(recognize).toHaveBeenCalledOnce();
});

it("rejects meeting gaps alone and skips silence", async () => {
  const error = new NoSpeechError("No speech", true);
  const recognize = vi.fn(async () => { throw error; });
  writeRecording(Buffer.alloc(120 * rate * 2));
  await expect(transcribeMeetingWav(file, "ja", recognize)).rejects.toThrow(/No speech/);
  expect(recognize).not.toHaveBeenCalled();
  writeRecording(Buffer.alloc(8 * rate * 2, 5));
  await expect(transcribeMeetingWav(file, "ja", recognize)).rejects.toBe(error);
  expect(recognize).toHaveBeenCalledOnce();
  writeRecording(Buffer.alloc(120 * rate * 2, 5));
  await expect(transcribeMeetingWav(file, "ja", recognize)).rejects.toBe(error);
  expect(recognize).toHaveBeenCalledTimes(10);
});

it("keeps an hour of meeting audio in order after a partial retry at 520s", async () => {
  // One sample per 200 ms analysis window keeps the fixture small and the cuts exact.
  const sampleRate = 5;
  const second = sampleRate * 2;
  const samples = Buffer.alloc(3600 * second, 5);
  writeRecording(samples, 1, sampleRate);
  let offset = 0;
  const recognize = vi.fn(async (part: string) => {
    const length = (fs.statSync(part).size - 44) / second;
    const start = offset;
    if (start === 520 && length === 40) return { text: "540", firstWord: 30, lastWordEnd: 39 };
    offset += length;
    if (start === 520) return { text: "middle", firstWord: 9, lastWordEnd: 11 };
    if (start === 540) return { text: "540", firstWord: 0, lastWordEnd: 19 };
    return String(start);
  });
  const result = await transcribeMeetingWav(file, "en", recognize);
  const expected = Array.from({ length: 90 }, (_, i) => String(i * 40));
  expected[13] = "[08:40–08:49 Unrecognized] middle [08:51–09:00 Unrecognized] 540";
  expect(result).toMatchObject({ text: expected.join(" "), incomplete: true });
  expect(result.segments?.slice(13, 17)).toEqual([
    { atMs: 520_000, text: "[08:40–08:49 Unrecognized]" },
    { atMs: 529_000, text: "middle" },
    { atMs: 531_000, text: "[08:51–09:00 Unrecognized]" },
    { atMs: 540_000, text: "540" },
  ]);
  expect(offset).toBe(3600);
  expect(recognize).toHaveBeenCalledTimes(92);
});

it("merges adjacent missing meeting edges after a no-speech retry", async () => {
  writeRecording(Buffer.alloc(40 * rate * 2, 5));
  const recognize = vi.fn(async () => ({ text: "後", firstWord: 10, lastWordEnd: 18 }))
    .mockRejectedValueOnce(new NoSpeechError("No speech", true))
    .mockResolvedValueOnce({ text: "前", firstWord: 1, lastWordEnd: 4 });
  expect(await transcribeMeetingWav(file, "ja", recognize)).toMatchObject({
    text: "前[00:04–00:30 未認識]後", incomplete: true,
  });
  expect(recognize).toHaveBeenCalledTimes(3);
});

it.each(["empty", "error"])("aborts on %s during a meeting retry", async failure => {
  writeRecording(Buffer.alloc(120 * rate * 2, 5));
  const paths: string[] = [];
  await expect(transcribeMeetingWav(file, "en", async part => {
    paths.push(part);
    if (paths.length === 1) return "first";
    if (paths.length === 2) throw new NoSpeechError("No speech", true);
    if (failure === "empty") return " ";
    throw new Error("No speech");
  })).rejects.toThrow(/No speech/);
  expect(paths).toHaveLength(3);
  for (const path of paths) expect(fs.existsSync(path)).toBe(false);
});

it("aligns cached speech and fresh speech on the recording clock, preserving a shorter final chunk", async () => {
  const second = 5 * 2;
  const pcm = Buffer.alloc(115 * second, 7);
  writeRecording(pcm, 1, 5);
  const digest = createHash("sha256").update(Buffer.alloc(40 * second, 7)).digest("hex");
  const cache = new Map<number, { bytes: number; digest: string; result: SpeechResult }>([
    [0, { bytes: 40 * second, digest, result: "冒頭。" }],
    [40 * second, { bytes: 40 * second, digest, result: { text: "早い。", firstWord: 1.25, lastWordEnd: 38 } }],
  ]);
  const recognize = vi.fn(async () => ({ text: "最後。", firstWord: 2, lastWordEnd: 32 }));
  const result = await transcribeMeetingWav(file, "ja", recognize, cache);
  expect(result).toEqual({
    text: "冒頭。早い。最後。", incomplete: false,
    segments: [{ atMs: 0, text: "冒頭。" }, { atMs: 41_250, text: "早い。" }, { atMs: 82_000, text: "最後。" }],
  });
  expect(recognize).toHaveBeenCalledOnce();
});

it.each([
  [4, false, []],
  [5, false, []],
  [6, true, [23, 23]],
  [6, false, []],
  [8, true, [8]],
] as const)("finishes a cached hour with a %ss tail (audible %s)", async (tail, audible, requests) => {
  const second = 5 * 2;
  const bytes = 40 * second;
  const samples = Buffer.alloc((3600 + tail) * second, 7);
  if (!audible) samples.fill(0, 3600 * second);
  writeRecording(samples, 1, 5);
  const digest = createHash("sha256").update(samples.subarray(0, bytes)).digest("hex");
  const cache = new Map(Array.from({ length: 90 }, (_, i) =>
    [i * bytes, { bytes, digest, result: String(i * 40) }] as const));
  const durations: number[] = [];
  const result = await transcribeMeetingWav(file, "en", async part => {
    const length = (fs.statSync(part).size - 44) / second;
    durations.push(length);
    if (length < 8) throw new NoSpeechError("too short", true);
    return `fresh${durations.length}`;
  }, cache);
  const expected = Array.from({ length: 90 }, (_, i) => ({ atMs: i * 40_000, text: String(i * 40) }));
  if (requests.length === 2) expected.splice(89, 1, { atMs: 3_560_000, text: "fresh1" }, { atMs: 3_583_000, text: "fresh2" });
  if (requests.length === 1) expected.push({ atMs: 3_600_000, text: "fresh1" });
  expect(durations).toEqual(requests);
  expect(result).toEqual({ incomplete: false, segments: expected, text: expected.map(s => s.text).join(" ") });
});

it("rechecks cached incomplete results and does not reuse them for a retry", async () => {
  const second = 5 * 2;
  writeRecording(Buffer.alloc(80 * second, 7), 1, 5);
  const digest = createHash("sha256").update(Buffer.alloc(40 * second, 7)).digest("hex");
  const cache = new Map<number, { bytes: number; digest: string; result: SpeechResult }>([
    [0, { bytes: 40 * second, digest, result: { text: "next", firstWord: 29, lastWordEnd: 37 } }],
    [40 * second, { bytes: 38 * second, digest, result: "wrong length" }],
  ]);
  const recognize = vi.fn(async (): Promise<SpeechResult> => "next")
    .mockResolvedValueOnce({ text: "first", firstWord: 0, lastWordEnd: 19 })
    .mockResolvedValueOnce({ text: "next", firstWord: 0, lastWordEnd: 19 });
  const result = await transcribeMeetingWav(file, "en", recognize, cache);
  expect(result.text).toBe("first next next");
  expect(recognize).toHaveBeenCalledTimes(3);
});

it("discards cached text if the same-length PCM changed", async () => {
  const second = 5 * 2;
  writeRecording(Buffer.alloc(50 * second, 7), 1, 5);
  const digest = createHash("sha256").update(Buffer.alloc(40 * second, 8)).digest("hex");
  const cache = new Map([[0, { bytes: 40 * second, digest, result: "stale" }]]);
  const recognize = vi.fn(async (part: string) => String((fs.statSync(part).size - 44) / second));
  const result = await transcribeMeetingWav(file, "en", recognize, cache);
  expect(result.text).toBe("40 10");
  expect(recognize).toHaveBeenCalledTimes(2);
});

it("reuses later speech after an uncached gap and cuts long speech only at measured word starts", async () => {
  const second = 5 * 2;
  writeRecording(Buffer.alloc(110 * second, 7), 1, 5);
  const digest = createHash("sha256").update(Buffer.alloc(40 * second, 7)).digest("hex");
  const cached = {
    text: "One two three.", firstWord: 1, lastWordEnd: 39,
    words: [[0, 1, 4], [4, 4, 7], [8, 7, 39]],
  };
  const cache = new Map([[40 * second, { bytes: 40 * second, digest, result: cached }]]);
  const recognize = vi.fn(async () => "end").mockRejectedValueOnce(new NoSpeechError("silence", false));
  const result = await transcribeMeetingWav(file, "en", recognize, cache);
  expect(result.segments).toEqual([
    { atMs: 0, text: "[00:00–00:40 Unrecognized]" },
    { atMs: 41_000, text: "One two" },
    { atMs: 47_000, text: "three." },
    { atMs: 80_000, text: "end" },
  ]);
  expect(recognize).toHaveBeenCalledTimes(2);
});

it("repairs only the exact stereo gaps, preserving a literal marker, spacing and earlier turns", async () => {
  const samples = Buffer.alloc(120 * 5 * 4, 5);
  writeRecording(samples, 2, 5);
  const literal = "🎙  [00:40–01:20 Unrecognized]";
  const noSpeech = new NoSpeechError("No speech", false);
  const first = await transcribeMeetingWav(file, "en", vi.fn(async () => literal)
    .mockResolvedValueOnce(literal).mockRejectedValueOnce(noSpeech).mockRejectedValueOnce(noSpeech));
  expect(first.plan).toEqual({ rate: 5, channels: 2, frames: 600, gaps: [
    { startFrame: 200, endFrame: 600, textOffset: literal.length + 1, segmentIndex: 1 },
  ] });
  const retry = vi.fn(async (path: string) => {
    expect(fs.statSync(path).size).toBe(44 + 40 * 5 * 4);
    if (retry.mock.calls.length === 2) throw noSpeech;
    return "again  again";
  });
  ok(first.segments && first.plan);
  const second = await transcribeMeetingWav(file, "en", retry, undefined, {
    text: first.text, segments: first.segments, plan: first.plan,
  });
  expect(retry).toHaveBeenCalledTimes(2);
  expect(second).toMatchObject({ repaired: true, incomplete: true,
    text: literal + " again  again [01:20–02:00 Unrecognized]",
    segments: [{ atMs: 0, text: literal }, { atMs: 40000, text: "again  again" },
      { atMs: 80000, text: "[01:20–02:00 Unrecognized]" }],
    plan: { gaps: [{ startFrame: 400, endFrame: 600, textOffset: literal.length + 14, segmentIndex: 2 }] },
  });
  ok(second.segments && second.plan);
  const pending = { text: second.text, segments: second.segments, plan: second.plan };
  await expect(transcribeMeetingWav(file, "en", async () => { throw noSpeech; }, undefined, pending))
    .rejects.toThrow(/no additional speech/i);
  const done = await transcribeMeetingWav(file, "en", async () => "last", undefined, pending);
  expect(done).toMatchObject({ repaired: true, incomplete: false, text: literal + " again  again last" });
  expect(done.plan).toBeUndefined();
});

it("未認識区間と同じ文言を発言中に見つけても古い位置で置き換えない", async () => {
  writeRecording(Buffer.alloc(20 * 5 * 2, 5), 1, 5);
  const tag = "[00:10–00:20 Unrecognized]";
  const spoken = `🎙 ${tag} first`;
  const pending = {
    text: `${spoken} ${tag}`,
    segments: [{ atMs: 0, text: spoken }, { atMs: 10_000, text: tag }],
    plan: { rate: 5, channels: 1, frames: 100,
      gaps: [{ startFrame: 50, endFrame: 100, textOffset: spoken.indexOf(tag), segmentIndex: 1 }] },
  };
  const result = await transcribeDictationWav(file, "en", async () => "Full transcript", undefined, pending);
  expect(result).toEqual({ text: "Full transcript", incomplete: false });
});

it("preserves frame precision across split retries and rejects stale retry metadata", async () => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 5), 1, 5);
  const first = await transcribeMeetingWav(file, "ja", vi.fn(async (): Promise<SpeechResult> => "後")
    .mockRejectedValueOnce(new NoSpeechError("No speech", true))
    .mockResolvedValueOnce({ text: "中", firstWord: 9.2, lastWordEnd: 11.4 }));
  expect(first.plan?.gaps).toEqual([
    { startFrame: 0, endFrame: 46, textOffset: 0, segmentIndex: 0 },
    { startFrame: 57, endFrame: 100, textOffset: first.text.indexOf("中") + 1, segmentIndex: 2 },
  ]);
  ok(first.segments && first.plan);
  const pending = { text: first.text, segments: first.segments, plan: first.plan };
  const sizes: number[] = [];
  const repaired = await transcribeMeetingWav(file, "ja", async path => {
    sizes.push(fs.statSync(path).size - 44);
    return String(sizes.length);
  }, undefined, pending);
  expect(sizes).toEqual([92, 86]);
  expect(repaired).toMatchObject({ repaired: true, text: "1中2後" });
  expect(repaired.segments?.map(s => s.atMs)).toEqual([0, 9200, 11400, 20000]);
  for (const stale of [{ ...pending, text: "!" + pending.text },
    { ...pending, plan: { ...pending.plan, channels: 2 } }, { ...pending, segments: [] }]) {
    const result = await transcribeMeetingWav(file, "ja", async () => "全部", undefined, stale);
    expect(result.text).toBe("全部");
    expect(result.repaired).toBeUndefined();
  }
});

it("never delivers stale, incomplete or partial dictation from a preview", async () => {
  const second = 5 * 2;
  const bytes = 40 * second;
  writeRecording(Buffer.alloc(120 * second, 7), 1, 5);
  const digest = createHash("sha256").update(Buffer.alloc(bytes, 7)).digest("hex");
  const cache = new Map<number, { bytes: number; digest: string; result: SpeechResult }>([
    [0, { bytes, digest: "stale", result: "wrong" }],
    [bytes, { bytes, digest, result: { text: "discard", firstWord: 29, lastWordEnd: 37 } }],
  ]);
  const recognize = vi.fn(async (part: string) => String((fs.statSync(part).size - 44) / second));
  expect(await transcribeWav(file, "en", recognize, cache)).toBe("40 20 20 40");
  await expect(transcribeWav(file, "en", async () => ({ text: "tail", firstWord: 15, lastWordEnd: 18 }), cache))
    .rejects.toThrow(/Incomplete speech/);
  cache.set(0, { bytes, digest, result: "first" });
  cache.set(bytes, { bytes, digest, result: "second" });
  await expect(transcribeWav(file, "en", async () => { throw new NoSpeechError("missing end", false); }, cache))
    .rejects.toThrow("missing end");
});

it.each([
  [44, "silent", "preview", 0],
  [45, "silent", "preview", 0],
  [43, "silent", "43", 1],
  [45, "last sample audible", "45", 1],
  [44, "stale preview", "44", 1],
  [45, "missing preview", "45", 1],
  [45, "wrong cut", "45", 1],
  [44, "missing opening", "20 20", 2],
  [46, "silent", "preview", 0],
  [46, "last sample audible", "23 23", 2],
  [46, "stale preview", "23 23", 2],
  [46, "missing opening", "20 20", 2],
] as const)("checks the entire %ss dictation and preview before reuse (%s)", async (duration, scenario, text, calls) => {
  const second = 5 * 2 * 2; // At 5 Hz, the pause search cuts exactly at 40 seconds.
  const bytes = (scenario === "wrong cut" ? 41 : 40) * second;
  const samples = Buffer.alloc(duration * second);
  samples.fill(7, 0, 40 * second);
  const digest = createHash("sha256").update(samples.subarray(0, bytes)).digest("hex");
  if (scenario === "stale preview") samples[0] = 8;
  // Right channel, including the last frame beyond the 45-second read window.
  samples.writeInt16LE(scenario === "last sample audible" ? -4 : -3, samples.length - 2);
  writeRecording(samples, 2, 5);
  const result = scenario === "missing opening" ? { text: "preview", firstWord: 20, lastWordEnd: 40 } : "preview";
  const cache = new Map([[scenario === "missing preview" ? bytes : 0, { bytes, digest, result }]]);
  const recognize = vi.fn(async (part: string) => String((fs.statSync(part).size - 44) / second));
  expect(await transcribeWav(file, "en", recognize, cache)).toBe(text);
  expect(recognize).toHaveBeenCalledTimes(calls);
});

it.each([44, 45, 46, 47, 48])("キャッシュ末尾の未認識音声を無音の長さにかかわらず保護する（%i 秒）", async duration => {
  const pcm = Buffer.alloc(duration * 10, 7).fill(0, 400);
  writeRecording(pcm, 1, 5);
  const digest = createHash("sha256").update(pcm.subarray(0, 400)).digest("hex");
  const cache = new Map([[0, { bytes: 400, digest, result: { text: "前", firstWord: 0, lastWordEnd: 35 } }]]);
  const recognize = vi.fn(async () => "unexpected");
  const result = await transcribeDictationWav(file, "ja", recognize, cache);
  expect(recognize).not.toHaveBeenCalled();
  expect(result).toMatchObject({ text: "前[00:35–00:40 未認識]", incomplete: true,
    plan: { gaps: [{ startFrame: 175, endFrame: 200 }] } });
});

it("rebalances dictation when a taken preview is revoked during the silent tail read", async context => {
  const second = 5 * 2;
  writeRecording(Buffer.alloc(46 * second).fill(7, 0, 40 * second), 1, 5);
  const scope = new AbortController();
  const get = () => ["SyntheticTerm"];
  const timer = vi.spyOn(globalThis, "setInterval");
  const preview = createMeetingPreview({ recognize: async () => "preview", onRelease: vi.fn() });
  context.onTestFinished(() => {
    timer.mockRestore();
    preview.discard("clip");
  });
  preview.start("clip", dir, { sampleRate: 5, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null }, [{ trackKind: "mic", channels: 1 }], "en",
    { terms: { get, signal: scope.signal } });
  const tick = timer.mock.calls.at(-1)?.[0];
  if (typeof tick !== "function") throw new Error("Missing preview timer");
  await tick();
  preview.finish("clip");
  const cache = preview.take("clip", "mic", "en-US", { getTerms: get });
  expect(cache?.get(0)?.result).toBe("preview");

  const read = PcmWave.readExactly;
  const spy = vi.spyOn(PcmWave, "readExactly").mockImplementation((input, position, size) => {
    const pending = read(input, position, size);
    if (position === 44 + 45 * second) scope.abort();
    return pending;
  });
  context.onTestFinished(() => spy.mockRestore());
  const duration = async (part: string) => String((fs.statSync(part).size - 44) / second);
  const result = await transcribeDictationWav(file, "en-US", duration, cache);
  expect(cache?.size).toBe(0);
  expect(result.text).toBe("23 23");
});

it("rebalances dictation when the last preview would leave too little speech context", async () => {
  const bytes = 40 * 5 * 2;
  writeRecording(Buffer.alloc(46 * 5 * 2, 7), 1, 5);
  const digest = createHash("sha256").update(Buffer.alloc(bytes, 7)).digest("hex");
  const cache = new Map([[0, { bytes, digest, result: "too long" }]]);
  const duration = async (part: string) => String((fs.statSync(part).size - 44) / 10);
  expect(await transcribeWav(file, "en", duration, cache)).toBe("23 23");
});

it.each([false, true])("replaces a dictation missing speech between words once (cached %s)", async cached => {
  const samples = Buffer.alloc(40 * rate * 2, 7);
  writeRecording(samples);
  const partial = { text: "冒頭。末尾。", firstWord: 0, lastWordEnd: 40, words: [[0, 0, 16], [3, 24, 40]] };
  const digest = createHash("sha256").update(samples).digest("hex");
  const preview = cached ? new Map([[0, { bytes: samples.length, digest, result: partial }]]) : undefined;
  const accepted: Buffer[] = [];
  const text = await transcribeWav(file, "ja", async part => {
    if (part === file) return partial;
    accepted.push(fs.readFileSync(part).subarray(44));
    return accepted.length === 1 ? "冒頭。はい、" : "はい。末尾。";
  }, preview);
  expect(text).toBe("冒頭。はい、はい。末尾。");
  expect(accepted).toHaveLength(2);
  expect(Buffer.concat(accepted).equals(samples)).toBe(true);
  const recognize = vi.fn(async () => partial);
  const meeting = await transcribeMeetingWav(file, "ja", recognize, preview);
  expect(meeting).toMatchObject({ text: "冒頭。[00:16–00:24 未認識]末尾。", incomplete: true });
  expect(recognize).toHaveBeenCalledTimes(cached ? 0 : 1);
});

it("repairs only the audible gaps inside a meeting turn at 520s", async () => {
  const second = 5 * 4;
  const samples = Buffer.alloc(560 * second, 7);
  samples.fill(9, 544 * second, 555 * second);
  writeRecording(samples, 2, 5);
  const partial = { text: "🎙Hi!  One. End", firstWord: 0, lastWordEnd: 40,
    words: [[0, 0, 4], [7, 15, 24], [12, 35, 40]] };
  const digest = createHash("sha256").update(samples.subarray(0, 40 * second)).digest("hex");
  const preview = new Map(Array.from({ length: 13 }, (_, i) =>
    [i * 40 * second, { bytes: 40 * second, digest, result: String(i) }] as const));
  const first = await transcribeMeetingWav(file, "en", async () => partial, preview);
  ok(first.plan && first.segments);
  expect(first.segments.slice(13)).toEqual([
    { atMs: 520000, text: "🎙Hi!" },
    { atMs: 524000, text: "[08:44–08:55 Unrecognized]" },
    { atMs: 535000, text: "One." },
    { atMs: 544000, text: "[09:04–09:15 Unrecognized]" },
    { atMs: 555000, text: "End" },
  ]);
  const audio: Buffer[] = [];
  const done = await transcribeMeetingWav(file, "en", async path => {
    audio.push(fs.readFileSync(path).subarray(44));
    return audio.length === 1 ? "yes" : "no";
  }, undefined, { text: first.text, plan: first.plan, segments: first.segments });
  expect(audio).toEqual([samples.subarray(524 * second, 535 * second), samples.subarray(544 * second, 555 * second)]);
  expect(done.text).toBe("0 1 2 3 4 5 6 7 8 9 10 11 12 🎙Hi!  yes One. no End");
  expect(done.incomplete).toBe(false);
  expect(done.segments?.map(s => s.atMs)).toEqual(first.segments.map(s => s.atMs));
});

it.each([
  { text: "0", firstWord: 0, lastWordEnd: 4 },
  { text: "。", firstWord: 0, lastWordEnd: 4 },
  { text: "分", firstWord: 0, lastWordEnd: 4, words: [] },
])("会議の履歴からの再試行でも数字の連結・記号だけ・不正な時刻で未認識区間を消さない（$text）", async reply => {
  writeRecording(Buffer.alloc(10 * rate * 2, 7));
  const first = await transcribeMeetingWav(file, "ja", vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "15", firstWord: 0, lastWordEnd: 2 })
    .mockResolvedValueOnce({ text: "15", firstWord: 0, lastWordEnd: 2 })
    .mockResolvedValueOnce(reply));
  ok(first.plan && first.segments);
  expect(first.text).toBe("15[00:02–00:10 未認識]");
  const saved = { text: first.text, segments: first.segments, plan: first.plan };
  await expect(transcribeMeetingWav(file, "ja", async () => reply, undefined, saved))
    .rejects.toThrow(/No additional speech/);
  expect(await transcribeMeetingWav(file, "ja", async () => "分", undefined, saved))
    .toMatchObject({ text: "15分", incomplete: false, repaired: true });
});

it.each(["dictation", "meeting"])("長音符や繰り返し記号だけで未認識区間を消さない（%s）", async mode => {
  writeRecording(Buffer.alloc(10 * 5 * 2, 7), 1, 5);
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const first = await transcribe(file, "ja", vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 2 })
    .mockRejectedValue(new NoSpeechError("音声なし", true)));
  ok(first.plan && first.segments);
  const saved = { text: first.text, segments: first.segments, plan: first.plan };
  for (const text of ["ー", "々", "ゝ。"]) {
    await expect(transcribe(file, "ja", async () => ({ text, firstWord: 1, lastWordEnd: 2 }), undefined, saved))
      .rejects.toThrow(/No additional speech/);
  }
  expect(await transcribe(file, "ja", async () => "トーク", undefined, saved))
    .toMatchObject({ text: "前トーク", incomplete: false, repaired: true });
});

it.each([true, false])("議事録の未認識区間を再分割しても新しく取れた二つの数字を時刻ごとに残す（初回に発話あり %s）", async partial => {
  const retry = () => {
    const recognize = vi.fn<() => Promise<SpeechResult>>();
    if (partial) recognize.mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 1 });
    else recognize.mockRejectedValueOnce(new NoSpeechError("音声なし", true));
    return recognize.mockResolvedValueOnce({ text: "前15", firstWord: 0, lastWordEnd: 7, words: [[0, 0, 1], [1, 6, 7]] })
      .mockResolvedValueOnce({ text: "0", firstWord: 0.5, lastWordEnd: 1.5 });
  };
  writeRecording(Buffer.alloc(16 * rate * 2, 7));
  const automatic = await transcribeMeetingWav(file, "ja", retry());
  expect(automatic).toMatchObject({ text: "前15 0", incomplete: false });
  expect(automatic.segments?.map(turn => turn.text)).toEqual(["前", "15", "0"]);

  writeRecording(Buffer.alloc(18 * rate * 2, 7));
  const first = await transcribeMeetingWav(file, "ja", vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "後", firstWord: 16, lastWordEnd: 18 })
    .mockRejectedValue(new NoSpeechError("音声なし", true)));
  ok(first.plan && first.segments);
  const saved = { text: first.text, segments: first.segments, plan: first.plan };
  const result = await transcribeMeetingWav(file, "ja", retry(), undefined, saved);
  expect(result).toMatchObject({ text: "前15 0後", incomplete: false, repaired: true });
  expect(result.segments?.map(turn => turn.text)).toEqual(["前", "15", "0", "後"]);
});

it.each([0, 1])("議事録の再認識で区間両端の換算誤差と %i フレームのはみ出しを区別する", async extra => {
  const hz = 48_000;
  const delta = extra / hz;
  writeRecording(Buffer.alloc(438_720 * 2, 7), 1, hz);
  const trailing = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: 1.14, words: [[0, 0, 1.14]] })
    .mockResolvedValueOnce({ text: "前15", firstWord: 0, lastWordEnd: 2, words: [[0, 0, 1], [1, 1.14 - delta, 2]] })
    .mockResolvedValueOnce({ text: "0", firstWord: 0.5, lastWordEnd: 1.5 });
  expect(await transcribeMeetingWav(file, "ja-JP", trailing)).toMatchObject(extra
    ? { text: "前[00:01–00:09 未認識]", incomplete: true }
    : { text: "前15 0", incomplete: false });

  writeRecording(Buffer.alloc(10 * hz * 2, 7), 1, hz);
  const leading = vi.fn<(part: string) => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "後", firstWord: 8.21, lastWordEnd: 10, words: [[0, 8.21, 10]] })
    .mockResolvedValueOnce({ text: "15", firstWord: 1, lastWordEnd: 2 })
    .mockImplementationOnce(async part => {
      const cut = 10 - (fs.statSync(part).size - 44) / (hz * 2);
      return { text: "0後", firstWord: 1, lastWordEnd: 10 - cut,
        words: [[0, 1, 8.21 - cut + delta], [1, 8.5 - cut, 10 - cut]] };
    });
  expect(await transcribeMeetingWav(file, "ja-JP", leading)).toMatchObject(extra
    ? { text: "[00:00–00:08 未認識]後", incomplete: true }
    : { text: "15 0後", incomplete: false });
});

it("議事録で同じ認識結果の単語時刻から数字の書式を推測しない", async () => {
  writeRecording(Buffer.alloc(10 * rate * 2, 7));
  const first = await transcribeMeetingWav(file, "ja", vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "後", firstWord: 8, lastWordEnd: 10 })
    .mockRejectedValue(new NoSpeechError("音声なし", true)));
  ok(first.plan && first.segments);
  const saved = { text: first.text, segments: first.segments, plan: first.plan };
  const repaired = await transcribeMeetingWav(file, "ja", async () => ({
    text: "150", firstWord: 0, lastWordEnd: 4, words: [[0, 0, 1], [2, 3, 4]],
  }), undefined, saved);
  expect(repaired).toMatchObject({ text: "150後", incomplete: false, repaired: true });
  expect(repaired.segments?.map(turn => turn.atMs)).toEqual([0, 3_000, 8_000]);
});

it("keeps internal gaps alongside a missing edge on a split meeting retry", async () => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 7), 1, 5);
  const recognize = vi.fn(async (): Promise<SpeechResult> => ({ text: "後", firstWord: 0, lastWordEnd: 20 }))
    .mockResolvedValueOnce({ text: "乙後", firstWord: 18, lastWordEnd: 40 })
    .mockResolvedValueOnce({ text: "甲乙", firstWord: 8, lastWordEnd: 20, words: [[0, 8, 10], [1, 18, 20]] });
  const result = await transcribeMeetingWav(file, "ja", recognize);
  expect(result.text).toBe("[00:00–00:08 未認識]甲[00:10–00:18 未認識]乙後");
  expect(recognize).toHaveBeenCalledTimes(3);
});

it("does not slice meeting text at offsets that could have shifted during trimming", async () => {
  writeRecording(Buffer.alloc(18 * rate * 2, 7));
  const partial = { text: " A🎙", firstWord: 0, lastWordEnd: 18, words: [[1, 0, 2], [2, 16, 18]] };
  const recognize = async (part: string) => part === file ? partial : "再";
  expect((await transcribeMeetingWav(file, "ja", recognize)).text).toBe("A🎙");
  expect(await transcribeWav(file, "ja", recognize)).toBe("再再");
});

it("rejects persistent internal gaps without another split or partial dictation", async () => {
  writeRecording(Buffer.alloc(40 * rate * 2, 7));
  const recognize = vi.fn(async (part: string) => {
    const end = (fs.statSync(part).size - 44) / (rate * 2);
    return { text: "最初と最後", firstWord: 0, lastWordEnd: end, words: [[0, 0, 2], [3, end - 2, end]] };
  });
  await expect(transcribeWav(file, "ja", recognize)).rejects.toThrow(/Incomplete speech/);
  expect(recognize).toHaveBeenCalledTimes(2);
});

it("leaves pauses, brief transients and unreliable word timing alone", async () => {
  const second = rate * 2;
  const samples = Buffer.alloc(18 * second, 8);
  const partial = { text: "🎙開始、終了", firstWord: 0, lastWordEnd: 18, words: [[0, 0, 2], [5, 16, 18]] };
  for (const noise of [0, 3]) {
    samples.fill(noise, 2 * second, 16 * second);
    samples.fill(12, 8 * second, 9 * second);
    writeRecording(samples);
    const recognize = vi.fn(async () => partial);
    expect(await transcribeWav(file, "ja", recognize)).toBe(partial.text);
    expect(recognize).toHaveBeenCalledOnce();
    expect((await transcribeMeetingWav(file, "ja", recognize)).incomplete).toBe(false);
  }
  writeRecording(samples.fill(8));
  for (const words of [
    [[0, 0, 2], [1, 16, 18]], [[0, 0, 2], [5, 16, 17]], [[0, 1, 2], [5, 16, 18]],
    [[0, 0, 2], [5, 16, 17], [6, 15, 18]], [[0, 0, 2], [5, 16, 17], [6, NaN, 18]],
  ]) {
    const recognize = vi.fn(async () => ({ ...partial, words }));
    expect(await transcribeWav(file, "ja", recognize)).toBe(partial.text);
    expect(recognize).toHaveBeenCalledOnce();
    expect((await transcribeMeetingWav(file, "ja", recognize)).incomplete).toBe(false);
  }
});

it("does not use a second long pause to lower the threshold for background noise", async () => {
  const samples = Buffer.alloc(30 * rate * 2, 8);
  samples.fill(3, 2 * rate * 2, 14 * rate * 2);
  samples.fill(0, 16 * rate * 2, 28 * rate * 2);
  writeRecording(samples);
  const recognize = vi.fn(async () => ({
    text: "one two three", firstWord: 0, lastWordEnd: 30, words: [[0, 0, 2], [4, 14, 16], [8, 28, 30]],
  }));
  expect(await transcribeWav(file, "en", recognize)).toBe("one two three");
  expect(recognize).toHaveBeenCalledOnce();
});

it.each(["prefix", "suffix"])("ignores soft %s noise even with a long pause between words", async edge => {
  const second = rate * 2;
  const samples = Buffer.alloc(36 * second);
  samples.fill(8, 8 * second, 10 * second);
  samples.fill(8, 26 * second, 28 * second);
  const start = edge === "prefix" ? 0 : 28;
  samples.fill(3, start * second, (start + 8) * second);
  writeRecording(samples);
  const result = { text: "one two", firstWord: 8, lastWordEnd: 28, words: [[0, 8, 10], [4, 26, 28]] };
  const recognize = vi.fn(async (part: string) => part === file ? result : "retry");
  expect(await transcribeWav(file, "en", recognize)).toBe(result.text);
  expect(await transcribeMeetingWav(file, "en", recognize)).toMatchObject({ text: result.text, incomplete: false });
  expect(recognize).toHaveBeenCalledTimes(2);
});

it("does not let loud unrecognized audio between words mask a missing meeting ending", async () => {
  const second = rate * 2;
  const samples = Buffer.alloc(28 * second, 8);
  samples.fill(24, 2 * second, 18 * second);
  samples.fill(6, 20 * second);
  writeRecording(samples);
  const result = { text: "one two", firstWord: 0, lastWordEnd: 20, words: [[0, 0, 2], [4, 18, 20]] };
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce({ text: "one middle", firstWord: 0, lastWordEnd: 13, words: [[0, 0, 2], [4, 3, 13]] })
    .mockResolvedValueOnce({ text: "two ending", firstWord: 4, lastWordEnd: 12, words: [[0, 4, 6], [4, 8, 12]] });
  expect(await transcribeMeetingWav(file, "en", recognize)).toMatchObject({ text: "one middle two ending", incomplete: false });
  expect(recognize).toHaveBeenCalledTimes(3);
});

it.each(["dictation", "meeting"])("末尾の八秒を再認識できなくても元の語と未認識区間をフレーム単位で残す（%s）", async mode => {
  // 38.8 - 30.8 rounds just below eight seconds.
  writeRecording(Buffer.alloc(1_862_400 * 2, 7), 1, 48_000);
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "前。", firstWord: 0, lastWordEnd: 30.8 })
    .mockRejectedValue(new NoSpeechError("音声なし", true));
  const transcribe = mode === "dictation" ? transcribeDictationWav : transcribeMeetingWav;
  const partial = await transcribe(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(partial).toMatchObject({
    text: "前。[00:31–00:39 未認識]", incomplete: true,
    segments: [{ atMs: 0, text: "前。" }, { atMs: 30_800, text: "[00:31–00:39 未認識]" }],
    plan: { gaps: [{ startFrame: 1_478_400, endFrame: 1_862_400, textOffset: 2, segmentIndex: 1 }] },
  });
});

it.each([
  ["元の語に未認識の印が重なる", "追加", [[0, 15, 15.5]]],
  ["印が消えても三語を失う", "追加", [[0, 6, 6.5], [1, 12, 12.5]]],
  ["時刻だけ残り発言が変わる", "別の語追加", [[0, 1.7, 2.2], [1, 6.7, 7.2], [2, 11, 11.5], [3, 15, 15.5]]],
  ["三語と新しい発言を認識する", "己庚辛追加", [[0, 1.7, 2.2], [1, 6.7, 7.2], [2, 11, 11.5], [3, 15, 15.5]]],
] as const)("会議の再認識で最初の発言が残る場合だけ追加の発言を採用する（%s）", async (_, text, words) => {
  writeRecording(Buffer.alloc(1_862_400 * 2, 7), 1, 48_000);
  const original = [0, 4, 8, 12, 16, 21, 26, 30.3].map((t, i) => [i, t, t + 0.5]);
  const last = words.at(-1);
  ok(last);
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "甲乙丙丁戊己庚辛", firstWord: 0, lastWordEnd: 30.8, words: original })
    .mockResolvedValueOnce({ text: "甲乙丙丁戊", firstWord: 0, lastWordEnd: 16.5, words: original.slice(0, 5) })
    .mockResolvedValueOnce({ text, firstWord: words[0][1], lastWordEnd: last[2], words });
  const result = await transcribeMeetingWav(file, "ja", recognize);
  expect(recognize).toHaveBeenCalledTimes(3);
  expect(result).toMatchObject(text === "己庚辛追加" ? {
    text: "甲乙丙丁戊己庚辛追加", incomplete: false,
  } : {
    text: "甲乙丙丁戊己庚辛[00:31–00:39 未認識]", incomplete: true,
    plan: { gaps: [{ startFrame: 1_478_400, endFrame: 1_862_400 }] },
  });
});

it.each([0, 1])("会議の分割再認識で元の発言がある片側だけ失敗しても初回の文を残す（%i）", async failedHalf => {
  writeRecording(Buffer.alloc(40 * 5 * 2, 7), 1, 5);
  let half = 0;
  const recognize = async (path: string) => {
    if (path === file) return { text: "元の発言。", firstWord: 0, lastWordEnd: 32 };
    if (half++ === failedHalf) throw new NoSpeechError("音声なし", true);
    return "一部。";
  };
  expect(await transcribeMeetingWav(file, "ja", recognize)).toMatchObject({
    text: "元の発言。[00:32–00:40 未認識]", incomplete: true,
    plan: { gaps: [{ startFrame: 160, endFrame: 200 }] },
  });
});

it.each(["八秒より一フレーム短い", "無音"])("末尾を再認識しない（%s）", async reason => {
  const pcm = Buffer.alloc(1_862_400 * 2, 7);
  writeRecording(reason === "無音" ? pcm.fill(0, 1_478_400 * 2) : pcm.subarray(0, -2), 1, 48_000);
  const recognize = vi.fn(async () => ({ text: "前。", firstWord: 0, lastWordEnd: 30.8 }));
  expect(await transcribeDictationWav(file, "ja", recognize)).toEqual({ text: "前。", incomplete: false });
  expect(recognize).toHaveBeenCalledOnce();
});

it("丸め誤差より短い語でも基準音声を一フレーム残す", async () => {
  writeRecording(Buffer.alloc(10 * rate * 2, 7));
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "前", firstWord: 0, lastWordEnd: Number.EPSILON })
    .mockRejectedValue(new NoSpeechError("音声なし", true));
  expect((await transcribeDictationWav(file, "ja", recognize)).plan?.gaps)
    .toMatchObject([{ startFrame: 1, endFrame: 10 * rate }]);
});

it("冒頭・単語間・末尾の八秒の未認識区間を丸め誤差で一フレーム縮めない", async () => {
  writeRecording(Buffer.alloc(385_920 * 2, 7));
  const firstWord = 16.06 - 8.06;
  const recognize = vi.fn<() => Promise<SpeechResult>>()
    .mockResolvedValueOnce({ text: "前後", firstWord, lastWordEnd: 16.12, words: [[0, firstWord, 8.06], [1, 16.06, 16.12]] })
    .mockRejectedValue(new NoSpeechError("音声なし", true));
  const partial = await transcribeDictationWav(file, "ja", recognize);
  expect(partial.plan?.gaps).toMatchObject([
    { startFrame: 0, endFrame: 128_000 }, { startFrame: 128_960, endFrame: 256_960 },
    { startFrame: 257_920, endFrame: 385_920 },
  ]);
});

it("tolerates rounding at adjacent word boundaries and an eight-second gap only", async () => {
  writeRecording(Buffer.alloc(16 * rate * 2, 7));
  const run = (end: number, resume: number) => transcribeWav(file, "ja", async part => part === file
    ? { text: "甲乙丙", firstWord: 0.1, lastWordEnd: 16,
        words: [[0, 0.1, end], [1, 0.3, 0.7], [2, resume, 16]] }
    : "再");
  expect(await run(0.1 + 0.2, 8.7)).toBe("再再");
  expect(await run(0.3 + 1 / rate, 8.7)).toBe("甲乙丙");
  expect(await run(0.3, 8.7 - 1 / rate)).toBe("甲乙丙");
});

it.each(["prefix", "internal", "suffix"])("ignores isolated clicks in a %s gap but retries sustained audio", async gap => {
  const second = rate * 4;
  const samples = Buffer.alloc(18 * second, 4);
  const firstWord = gap === "prefix" ? 16 : 0;
  const lastWordEnd = gap === "suffix" ? 2 : 18;
  const words = gap === "internal" ? [[0, 0, 2], [1, 16, 18]] : undefined;
  const result = { text: "原文", firstWord, lastWordEnd, words };
  samples.fill(0, (gap === "prefix" ? 0 : 2) * second, (gap === "suffix" ? 18 : 16) * second);
  // Ten 5 ms clicks on the right channel straddle 200 ms boundaries.
  // Each is loud enough to make two otherwise silent windows exceed the floor.
  for (let t = 4; t < 14; t++) {
    const boundary = t * rate;
    for (let i = boundary - 40; i < boundary + 40; i++) samples.writeInt16LE(16000, i * 4 + 2);
  }
  const recognize = vi.fn(async (part: string) => part === file ? result : "再");
  writeRecording(samples, 2);
  expect(await transcribeWav(file, "ja", recognize)).toBe("原文");
  expect(recognize).toHaveBeenCalledOnce();

  for (let i = 6 * rate; i < 8 * rate; i++) samples.writeInt16LE(1024, i * 4 + 2);
  writeRecording(samples, 2);
  expect(await transcribeWav(file, "ja", recognize)).toBe("再再");
});

it.each(["prefix", "internal", "suffix"])("does not let a click in recognized speech mask a quiet %s", async gap => {
  const second = rate * 2;
  const samples = Buffer.alloc(20 * second, 2);
  const firstWord = gap === "prefix" ? 16 : 0;
  const lastWordEnd = gap === "suffix" ? 4 : 20;
  const words = gap === "internal" ? [[0, 0, 2], [1, 16, 20]] : undefined;
  const result = { text: "原文", firstWord, lastWordEnd, words };
  // 5 ms in the recognized portion, spanning two 20 ms analysis slices.
  const click = (firstWord + 1) * second;
  samples.fill(127, click - 80, click + 80);
  const from = (gap === "prefix" ? 0 : gap === "suffix" ? 4 : 2) * second;
  const to = (gap === "suffix" ? 20 : 16) * second;
  samples.fill(0, from, to);
  for (let i = 5 * second; i < 15 * second; i += 2) samples.writeInt16LE(320, i);
  writeRecording(samples);
  const parts: Buffer[] = [];
  const recognize = async (part: string) => {
    if (part === file) return result;
    parts.push(fs.readFileSync(part).subarray(44));
    return "再";
  };
  expect(await transcribeWav(file, "ja", recognize)).toBe("再再");
  expect(Buffer.concat(parts).equals(samples)).toBe(true);
  if (gap !== "internal") {
    // Both halves were retried, but untimed results cannot displace the original words.
    parts.length = 0;
    const meeting = await transcribeMeetingWav(file, "ja", recognize);
    expect(parts).toHaveLength(2);
    expect(Buffer.concat(parts).equals(samples)).toBe(true);
    expect(meeting.text).toBe(gap === "prefix" ? "[00:00–00:16 未認識]原文" : "原文[00:04–00:20 未認識]");
  }
});

it("keeps the floor for room tone and leaves short or consistently loud references alone", async () => {
  const second = rate * 2;
  for (const [duration, level, background] of [[4, 1, 80], [0.5, 2, 320], [4, 8, 600]] as const) {
    const samples = Buffer.alloc(20 * second, level);
    samples.fill(127, 0, 160);
    for (let i = duration * second; i < samples.length; i += 2) samples.writeInt16LE(background, i);
    writeRecording(samples);
    const recognize = vi.fn(async () => ({ text: "原文", firstWord: 0, lastWordEnd: duration }));
    expect(await transcribeWav(file, "ja", recognize)).toBe("原文");
    expect(recognize).toHaveBeenCalledOnce();
  }
});

it("rejects a partial result when the same quiet tail is still missing on retry", async () => {
  const samples = Buffer.alloc(40 * rate * 2, 2);
  samples.fill(127, 0, 160);
  writeRecording(samples);
  const recognize = vi.fn(async () => ({ text: "冒頭", firstWord: 0, lastWordEnd: 4 }));
  await expect(transcribeWav(file, "ja", recognize)).rejects.toThrow(/incomplete/i);
  expect(recognize).toHaveBeenCalledTimes(2);
});
