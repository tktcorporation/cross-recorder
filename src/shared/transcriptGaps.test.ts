import { expect, it } from "vitest";
import { readPartialTranscript } from "./transcriptGaps.js";

const gap = { startFrame: 2100, endFrame: 10400, textOffset: 0, segmentIndex: 1 };
const plan = { frames: 20_000, channels: 1, rate: 1000, gaps: [gap] };
const ja = "[00:02–00:10 未認識]";
const en = "[00:02–00:10 Unrecognized]";

it.each([
  ["ja", "それでは", ja, "続きです。", "それでは\n続きです。"],
  ["ja_JP", "前。", ja, "前。", "前。\n前。"],
  ["ja-JP", "東京", ja, "駅で一緒に", "東京\n駅で一緒に"],
  ["ja", "予算は15", ja, "0円", "予算は15\n0円"],
  ["ja", "三割", ja, "五分", "三割\n五分"],
  ["ja", "予算は二", ja, "十万円です。", "予算は二\n十万円です。"],
  ["zh", "共二", en, "点五万元", "共二\n点五万元"],
  ["ja", "pre", ja, "view", "pre\nview"],
  ["ja", "🎙東京", ja, "、大阪へ。", "🎙東京\n、大阪へ。"],
  ["en", "One", en, "two", "One\ntwo"],
  ["en-US", "One.  Two!  ", en, " Three.", "One.  Two!\nThree."],
])("joins %s speech across %j %j %j without changing words or punctuation", (language, before, mark, after, expected) => {
  const segments = [
    { atMs: 0, text: before.trim() }, { atMs: 2100, text: mark }, { atMs: 10400, text: after.trim() },
  ];
  const saved = { ...plan, gaps: [{ ...gap, textOffset: before.length }] };
  const reading = readPartialTranscript(before + mark + after, segments, saved, language);
  expect(reading?.text).toBe(expected);
  expect(reading?.ranges).toEqual(["00:02–00:10"]);
});

it.each([".", "点", "點"])("keeps gaps out of the body, including an isolated %s between gaps", (dot) => {
  const segments = [
    { atMs: 0, text: "[00:00–00:01 未認識]", end: 1000 },
    { atMs: 1000, text: "15" },
    { atMs: 2000, text: "[00:02–00:04 未認識]", end: 4000 },
    { atMs: 5000, text: "[00:05–00:08 未認識]", end: 8000 },
    { atMs: 8000, text: dot },
    { atMs: 9000, text: "[00:09–00:12 未認識]", end: 12000 },
    { atMs: 12000, text: "5" },
    { atMs: 13000, text: "[00:13–00:20 未認識]", end: 20000 },
  ];
  const text = segments.map(s => s.text).join("");
  const gaps = segments.flatMap((s, segmentIndex) => s.end ? [{
    segmentIndex, textOffset: text.indexOf(s.text), startFrame: s.atMs, endFrame: s.end,
  }] : []);
  expect(readPartialTranscript(text, segments, { ...plan, gaps }, "ja")).toEqual({
    text: `15\n${dot}\n5`, label: "未認識", ranges: ["00:00–00:01", "00:02–00:04", "00:05–00:08", "00:09–00:12", "00:13–00:20"],
  });
});

it("accepts speech on a half millisecond boundary measured in seconds or in frames", () => {
  const rate = 48_000;
  const mark = "[00:01–00:32 Unrecognized]";
  const endFrame = 1_536_120;
  const saved = { rate, frames: 40 * rate, channels: 1,
    gaps: [{ startFrame: rate, endFrame, textOffset: 4, segmentIndex: 1 }] };
  const text = "One " + mark + " two";
  const read = (atMs: number) => readPartialTranscript(text, [
    { atMs: 0, text: "One" }, { atMs: 1000, text: mark }, { atMs, text: "two" },
  ], saved, "en");
  expect(read(Math.round(32.0025 * 1000))?.text).toBe("One\ntwo");
  expect(read(Math.round(endFrame * 1000 / rate))?.text).toBe("One\ntwo");
  expect(read(32001)).toBeUndefined();
});

it("retains even identical spoken markers and rejects stale positions that would remove one", () => {
  const before = `🎙  ${en} first`;
  const after = `last ${en}`;
  const text = [before, en, after].join(" ");
  const marker = { atMs: 2100, text: en };
  const segments = [
    { atMs: 0, text: before }, marker, { atMs: 10400, text: after },
  ];
  const current = { ...gap, textOffset: before.length + 1 };
  const saved = { ...plan, gaps: [current] };
  const contradictory = [...segments.slice(0, 2), { atMs: 3000, text: after }];
  expect(readPartialTranscript(text, contradictory, saved, "en")).toBeUndefined();
  expect(readPartialTranscript(text, segments, saved, "en")?.text).toBe(`${before}\n${after}`);
  for (const stale of [
    { ...saved, gaps: [] },
    { ...saved, gaps: [current, current] },
    { ...saved, gaps: [{ ...current, textOffset: text.indexOf(en) }] },
    { ...saved, gaps: [{ ...current, segmentIndex: 0 }] },
    { ...saved, gaps: [{ ...current, startFrame: 2101 }] },
    { ...saved, frames: 10000 },
    { ...saved, channels: 0 },
    { ...saved, rate: NaN },
  ]) expect(readPartialTranscript(text, segments, stale, "en")).toBeUndefined();
  expect(readPartialTranscript(text, undefined, saved, "en")).toBeUndefined();
  expect(readPartialTranscript(text, segments, saved, "ja")).toBeUndefined();
  expect(readPartialTranscript(text + "!", segments, saved, "en")).toBeUndefined();
  expect(readPartialTranscript(en, [marker], { ...plan, gaps: [{ ...gap, segmentIndex: 0 }] }, "en")).toBeUndefined();
});
