import type { MeetingRepairPlan, TranscriptSegment } from "./types.js";

export function speechSeparator(language: string) {
  return /^(ja|zh)(?:[-_]|$)/i.test(language) ? "" : " ";
}

function timestamp(seconds: number) {
  const rounded = Math.round(seconds);
  return [Math.floor(rounded / 60), rounded % 60].map(n => String(n).padStart(2, "0")).join(":");
}

function timeRange(startFrame: number, endFrame: number, rate: number) {
  return `${timestamp(startFrame / rate)}–${timestamp(endFrame / rate)}`;
}

function gapLabel(language: string) {
  return /^ja(?:[-_]|$)/i.test(language) ? "未認識" : "Unrecognized";
}

export function marker(startFrame: number, endFrame: number, rate: number, language: string) {
  return `[${timeRange(startFrame, endFrame, rate)} ${gapLabel(language)}]`;
}

// Only a generated marker at both saved positions may be replaced. The
// recognized text itself can contain an identical literal, even more than once.
export function validGapPositions(
  text: string, segments: TranscriptSegment[], plan: MeetingRepairPlan, language: string,
) {
  if (!plan || typeof language !== "string" ||
      !Array.isArray(plan.gaps) || !plan.gaps.length || !Array.isArray(segments) || typeof text !== "string") return false;
  const { rate, frames } = plan;
  if (!Number.isSafeInteger(rate) || rate <= 0 || rate > 192_000 || !Number.isSafeInteger(frames) ||
      (plan.channels !== 1 && plan.channels !== 2)) return false;
  let frame = 0;
  let position = 0;
  let index = 0;
  for (const gap of plan.gaps) {
    if (!gap) return false;
    const { startFrame, endFrame, textOffset, segmentIndex } = gap;
    if (![startFrame, endFrame, textOffset, segmentIndex].every(Number.isSafeInteger) ||
        startFrame < frame || endFrame <= startFrame || endFrame > frames ||
        textOffset < position || segmentIndex < index) return false;
    const expected = marker(startFrame, endFrame, rate, language);
    const segment = segments[segmentIndex];
    if (segment?.atMs !== Math.round(1000 * startFrame / rate) || segment.text !== expected ||
        !text.startsWith(expected, textOffset)) return false;
    frame = endFrame;
    position = textOffset + expected.length;
    index = segmentIndex + 1;
  }
  return matchesSegments(text, segments, plan);
}

const wordSegmenter = new Intl.Segmenter("ja", { granularity: "word" });
const graphemeSegmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });

// Han numerals are usually Unicode letters, and even a number like 二万
// can span two Intl segments. Check both sides so 一緒 still joins normally.
const hanNumeral = /[〇零一二三四五六七八九十百千万億兆壱弐参拾壹貳參萬亿两兩贰叁肆伍陆陸柒捌玖佰仟]/u;
// Protect words across scripts. Ordinary Han and kana can join directly
// (東京 + 駅); numeric notation in those scripts is checked separately.
const protectedWord = /\p{N}|(?!\p{scx=Han}|\p{scx=Hiragana}|\p{scx=Katakana})\p{L}/u;
// Intl separates signs, currency and operators from their operands. A repair
// ending in "−" can otherwise silently change an existing "15円" to "−15円".
const affix = /[\p{Sm}\p{Sc}\p{Pd}\p{Pc}#＃%％﹪٪‰‱؉➕➖]/u;
const spacing = /^[\p{Zs}\p{Cf}\t]+$/u;
export const isSpeechDigit = (c: string) => hanNumeral.test(c) || /\p{N}/u.test(c);
// Unicode word boundaries can fall on either side of the punctuation in
// 1/2, ９：３０ or Node.js. Require operands on both sides of an infix.
const infix = /(?![、。！？!?;；])\p{Po}/u;
function beforeSpace(characters: Intl.Segments, end: number) {
  let previous = characters.containing(end - 1);
  while (previous && spacing.test(previous.segment)) previous = characters.containing(previous.index - 1);
  return previous;
}

function joinsNotation(characters: Intl.Segments, boundary: number, addSpace = false) {
  const before = beforeSpace(characters, boundary);
  let after = characters.containing(boundary);
  if (!before || !after) return false;
  // A combining mark, for example, can change the previous letter by itself.
  if (after.index !== boundary) return true;
  // Spaces separate words, but not a sign or currency from its amount.
  // Never look through a line break, which can stand for a missing interval.
  while (after && spacing.test(after.segment)) after = characters.containing(after.index + after.segment.length);
  if (!after) return false;
  const left = before.segment;
  const right = after.segment;
  const spaced = addSpace || before.index + left.length !== after.index;
  const operand = spaced ? isSpeechDigit : (c: string) => hanNumeral.test(c) || protectedWord.test(c);
  if (affix.test(left)) return operand(right) || affix.test(right);
  if (affix.test(right)) return operand(left);
  // In "15 ,000" a repair may have contributed either the comma or
  // the digits. Check both cuts. A space after the comma still separates.
  const next = () => characters.containing(after.index + right.length)?.segment ?? "";
  if (infix.test(right)) return operand(left) && operand(next());
  if (spaced) return false;
  // Word segmentation can split even adjacent numbers, e.g. 1½ and 2².
  // Keep the two scripts distinct as a spoken unit can separate digits (1万5).
  if ((hanNumeral.test(left) && hanNumeral.test(right)) || (/\p{N}/u.test(left) && /\p{N}/u.test(right))) return true;
  const previous = () => characters.containing(before.index - 1)?.segment ?? "";
  if (infix.test(left)) {
    return (operand(previous()) && operand(right)) ||
      (isSpeechDigit(right) && isSpeechDigit(beforeSpace(characters, before.index)?.segment ?? ""));
  }
  // A decimal point can arrive alone in a repair, e.g. 二 | 点 | 五.
  const point = /[点點]/u;
  return (point.test(right) && isSpeechDigit(left) && isSpeechDigit(next())) ||
    (point.test(left) && isSpeechDigit(previous()) && isSpeechDigit(right));
}

// Inspect the same UTF-16 offsets at both granularities. Never normalize the
// text: timed words and saved repair positions refer to its original spelling.
export function speechBoundaries(text: string) {
  const words = wordSegmenter.segment(text);
  const characters = graphemeSegmenter.segment(text);
  function joinsWord(boundary: number) {
    if (boundary <= 0 || boundary >= text.length) return false;
    const joined = words.containing(boundary);
    return Boolean(joined && joined.index < boundary && protectedWord.test(joined.segment)) ||
      joinsNotation(characters, boundary);
  }
  // A space separates two new values ("15 0"). A leading comma in
  // a repair ("15 ,000") can still be part of the original value.
  return { words, joinsWord, joinsAcrossSpace: (offset: number) => joinsNotation(characters, offset, true) };
}

// Match the surrounding speech too. A stale offset could point at a literal
// identical to the marker, even when the saved segment index is still correct.
function matchesSegments(text: string, segments: TranscriptSegment[], plan: MeetingRepairPlan) {
  let position = 0;
  let gap = 0;
  let previous = 0;
  const duration = Math.round(1000 * plan.frames / plan.rate);
  for (const [index, segment] of segments.entries()) {
    if (!Number.isSafeInteger(segment?.atMs) || segment.atMs < previous || segment.atMs > duration ||
        typeof segment.text !== "string" || !segment.text.trim()) return false;
    previous = segment.atMs;
    while (/\s/u.test(text.charAt(position))) position++;
    if (!text.startsWith(segment.text, position)) return false;
    const next = plan.gaps[gap];
    if (next?.segmentIndex === index) {
      if (position !== next.textOffset) return false;
      // Word times use floating-point seconds. A half-millisecond tie can
      // round down there and up in frames. Compare only whole elapsed ms.
      previous = Math.max(previous, Math.floor(1000 * next.endFrame / plan.rate));
      gap++;
    }
    position += segment.text.length;
  }
  return !text.slice(position).trim();
}

// Slice the original UTF-16 string, preserving punctuation, repetitions and
// internal whitespace. Segments are evidence for the offsets, never the prose.
export function readPartialTranscript(
  text: string, segments: TranscriptSegment[] | undefined, plan: MeetingRepairPlan, language: string,
) {
  if (!segments || !validGapPositions(text, segments, plan, language)) return;
  const ranges: string[] = [];
  const parts: string[] = [];
  let position = 0;
  for (const { startFrame, endFrame, textOffset } of plan.gaps) {
    const part = text.slice(position, textOffset).trim();
    if (part) parts.push(part);
    ranges.push(timeRange(startFrame, endFrame, plan.rate));
    position = textOffset + marker(startFrame, endFrame, plan.rate, language).length;
  }
  const tail = text.slice(position).trim();
  if (tail) parts.push(tail);
  if (!parts.length) return;

  // A failed interval can separate unrelated amounts or words. Keep a
  // single transcript without guessing which fragments form a word.
  return { text: parts.join("\n"), ranges, label: gapLabel(language) };
}
