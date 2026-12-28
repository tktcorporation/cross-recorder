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
  return true;
}

export const wordSegmenter = new Intl.Segmenter("ja", { granularity: "word" });

// Separately recognized fragments can change a number or Latin word when
// joined without a space, even when one fragment is just a decimal point.
export function joinsWord(words: Intl.Segments, boundary: number) {
  const joined = words.containing(boundary);
  return joined && joined.index < boundary && /[\p{N}\p{Script=Latin}]/u.test(joined.segment);
}

// Han numbers are letters in Unicode. A language-specific word break may
// still turn 二 and 十万円 into a single amount across missing speech.
const numeral = /[\p{N}零〇一二三四五六七八九十百千万億兆两兩亿壱弐参壹貳贰參叁肆伍陸陆柒捌玖拾佰仟萬廿卅]/u;
const numericLink = /[\p{Pd}.,:：/／・．，点點年月日時时分秒京]/u;
function joinsNumber(text: string, at: number) {
  // Only bridge a decimal mark or unit immediately beside a numeral.
  // 京 alone is common in place names. It is a unit after a number.
  const [left, previous] = Array.from(text.slice(Math.max(0, at - 4), at)).reverse();
  const [right, next] = Array.from(text.slice(at, at + 4));
  if (!left || !right) return false;
  const before = numeral.test(left) || (numericLink.test(left) && numeral.test(previous ?? ""));
  const after = numeral.test(right) || right === "京" || (numericLink.test(right) && numeral.test(next ?? ""));
  return before && after;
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
  if (!segments || !validGapPositions(text, segments, plan, language) || !matchesSegments(text, segments, plan)) return;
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

  // Inspect all joins together: two gaps can isolate the dot in a decimal.
  const candidate = parts.join("");
  const words = wordSegmenter.segment(candidate);
  const separator = speechSeparator(language);
  let joined = "";
  let boundary = 0;
  for (const part of parts) {
    if (boundary) {
      if (joinsWord(words, boundary) || joinsNumber(candidate, boundary)) joined += " ";
      else if (!/[\p{Ps}\p{Pi}]$/u.test(joined) && !/^[\p{Pe}\p{Pf},.!?:;、。，！？]/u.test(part)) joined += separator;
    }
    joined += part;
    boundary += part.length;
  }
  return { text: joined, ranges, label: gapLabel(language) };
}
