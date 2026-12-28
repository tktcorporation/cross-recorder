import { expect, it } from "vitest";
import { readPartialTranscript } from "./transcriptGaps.js";

const gap = { startFrame: 2100, endFrame: 10400, textOffset: 0, segmentIndex: 1 };
const plan = { frames: 20_000, channels: 1, rate: 1000, gaps: [gap] };
const ja = "[00:02–00:10 未認識]";
const en = "[00:02–00:10 Unrecognized]";

it.each([
  ["ja", "それでは", ja, "続きです。", "それでは続きです。"],
  ["ja_JP", "前。", ja, "前。", "前。前。"],
  ["zh-Hant", "早上", en, "好", "早上好"],
  ["ja-JP", "会場は", ja, "ABCです。", "会場はABCです。"],
  ["ja", "予算は15", ja, "0円", "予算は15 0円"],
  ["ja", "予算は二", ja, "十万円です。", "予算は二 十万円です。"],
  ["ja", "3", ja, "千円", "3 千円"],
  ["zh-Hant", "共壹", en, "佰萬", "共壹 佰萬"],
  ["zh", "定价两", en, "万元", "定价两 万元"],
  ["zh", "共二", en, "点五万元", "共二 点五万元"],
  ["zh-Hant", "二點", en, "五", "二點 五"],
  ["ja", "3月", ja, "2日", "3月 2日"],
  ["ja", "一", ja, "緒に", "一緒に"],
  ["ja", "東京", ja, "駅で一緒に", "東京駅で一緒に"],
  ["ja", "東京", ja, "一番街", "東京一番街"],
  ["ja", "第一部では", ja, "第二章を", "第一部では第二章を"],
  ["ja", "一", ja, "京", "一 京"],
  ["ja", "15", ja, ".5", "15 .5"],
  ["ja", "15", ja, ":30", "15 :30"],
  ["ja", "1/", ja, "2", "1/ 2"],
  ["ja", "二・", ja, "五", "二・ 五"],
  ["ja", "can", ja, "’t", "can ’t"],
  ["ja", "pre", ja, "view", "pre view"],
  ["ja", "🎙東京", ja, "、大阪へ。", "🎙東京、大阪へ。"],
  ["en", "One", en, "two", "One two"],
  ["en-US", "One.  Two!  ", en, " Three.", "One.  Two! Three."],
  ["en", "The ( ", en, " second) act.", "The (second) act."],
  ["en", "Ready ", en, " , set, go.", "Ready, set, go."],
  ["en", "One\nTwo ", en, " .", "One\nTwo."],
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
    text: `15 ${dot} 5`, label: "未認識", ranges: ["00:00–00:01", "00:02–00:04", "00:05–00:08", "00:09–00:12", "00:13–00:20"],
  });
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
  expect(readPartialTranscript(text, segments, saved, "en")?.text).toBe(`${before} ${after}`);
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
