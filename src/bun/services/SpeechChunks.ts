import { createHash } from "node:crypto";
import { mkdtemp, open, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dictationProjection } from "../../shared/formatDictation.js";
import type { MeetingRepairPlan, TranscriptSegment as Segment } from "../../shared/types.js";
import { isSpeechDigit, marker, speechBoundaries, speechSeparator, validGapPositions } from "../../shared/transcriptGaps.js";
import { pcmWaveHeader, readExactly, readPcmWave } from "./PcmWave.js";

// Keep each Speech.framework request below a minute, including some room
// to move a boundary to a pause. No overlap: repeated words are meaningful.
const MAX_SECONDS = 45;
export const CUT_TARGET_SECONDS = 40;
const MAX_PAUSE_RADIUS_SECONDS = 4;
// Require a clear break between separate file requests before adding a space.
const VALUE_PAUSE_SECONDS = 2;
// Once the search window is complete, additional audio cannot change this cut.
export const PREVIEW_WINDOW_SECONDS = CUT_TARGET_SECONDS + MAX_PAUSE_RADIUS_SECONDS;

// Older helpers do not include timings.
export type SpeechResult = string | { text: string; firstWord: number; lastWordEnd: number; words?: unknown };
export type MeetingSpeechCache = ReadonlyMap<number, { bytes: number; digest: string; result: SpeechResult }>;
export type MeetingRetry = { text: string; segments: Segment[]; plan: MeetingRepairPlan };
// With no usable gap positions, identify the transcript being replaced.
// A retry of either kind must recover speech in each section.
export type DictationRetry = MeetingRetry | "partial" | "complete";

// Never rebuild the transcript from recognized words. The formatted string
// contains punctuation and spacing that only survive slicing by UTF-16 offset.
function turns(result: SpeechResult, text: string, offset: number, duration: number): Segment[] {
  const at = (seconds: number) => Math.round(1000 * (offset + seconds));
  if (typeof result === "string" || !(result.firstWord >= 0 &&
      result.firstWord < duration && result.lastWordEnd > result.firstWord &&
      result.lastWordEnd <= duration + 0.5)) {
    return [{ atMs: at(0), text }];
  }
  const { firstWord, lastWordEnd, words } = result;
  const fallback = [{ atMs: at(firstWord), text }];
  if (!Array.isArray(words)) return fallback;
  let start = firstWord;
  let previousEnd = firstWord;
  let previousOffset = -1;
  let cut = 0;
  const items: Segment[] = [];
  for (const word of words) {
    if (!Array.isArray(word) || word.length !== 3 || !word.every(Number.isFinite)) return fallback;
    const [index, time, end] = word;
    if (!Number.isInteger(index) || index <= previousOffset || index >= text.length ||
        time < start || time >= duration || end < time || end > lastWordEnd ||
        (text.charCodeAt(index) & 0xfc00) === 0xdc00) return fallback;
    if (index > cut && (time - previousEnd >= 0.65 || time - start >= 6)) {
      const phrase = text.slice(cut, index).trim();
      if (phrase) items.push({ atMs: at(start), text: phrase });
      cut = index;
      start = time;
    }
    previousEnd = Math.max(previousEnd, end);
    previousOffset = index;
  }
  const tail = text.slice(cut).trim();
  if (tail) items.push({ atMs: at(start), text: tail });
  return items.length ? items : fallback;
}

// Skip only near-digital silence (peak below -80 dBFS in PCM16). A single
// sample above this floor on either channel keeps the whole section, so
// long pauses cannot dilute a quiet phrase as they could with average power.
export function nearSilence(pcm: Buffer) {
  for (let i = 0; i < pcm.length; i += 2) {
    if (Math.abs(pcm.readInt16LE(i)) >= 4) return false;
  }
  return true;
}

function meanSquare(pcm: Buffer, start: number, end: number) {
  let energy = 0;
  for (let i = start; i < end; i += 2) energy += pcm.readInt16LE(i) ** 2;
  return energy / ((end - start) / 2);
}

// Swift adds timestamp + duration. Allow a few floating-point rounding
// errors within this clip, far below one PCM frame.
const TIMING_TOLERANCE = 2 * MAX_SECONDS * Number.EPSILON;
const MIN_GAP_SECONDS = 8;
const MIN_LOUD_SECONDS = 2;
// Ranges use byte offsets in the recording. Gap bounds are local to the PCM
// being checked, keyed by a UTF-16 offset or, across a cut, a range index.
type AudioRange = { start: number; end: number };
type RetryRange = AudioRange & { fileStart: boolean; fileEnd: boolean };
type WordRange = AudioRange & { index: number };
type WordGap = { from: number; to: number; index: number; short: boolean };

// Reject inconsistent timing lists, even if the error follows a suspected gap.
function speechTiming(result: SpeechResult, length: number, offset: number, rate: number, frame: number, repairing = false) {
  if (typeof result === "string") return;
  const { text, words, firstWord, lastWordEnd } = result;
  const second = rate * frame;
  const duration = length / second;
  if (!(firstWord >= 0 && firstWord < duration && lastWordEnd > firstWord && lastWordEnd <= duration + 0.5)) return;
  const range = (time: number, end: number, index = 0) => ({
    start: offset + time * second, end: offset + Math.min(length, end * second), index,
  });
  // A phrase-only helper can supply a usable range. If it supplied a word
  // list that failed validation, keep the phrase bounds for edge detection
  // but never use them to prove that a retry filled a known gap.
  const fallback = { result, ranges: [range(firstWord, lastWordEnd)], gaps: [],
    completeWords: false, usableForRepair: words === undefined };
  if (!Array.isArray(words) || !words.length) return fallback;
  const gaps: WordGap[] = [];
  const ranges: WordRange[] = [];
  let previousStart = firstWord;
  let previousEnd = firstWord;
  let previousOffset = -1;
  let usableForRepair = true;
  for (const word of words) {
    if (!Array.isArray(word) || word.length !== 3) return fallback;
    const [index, time, end] = word;
    if (!Number.isInteger(index) || index <= previousOffset || index >= text.length ||
        (text.charCodeAt(index) & 0xfc00) === 0xdc00 ||
        !Number.isFinite(time) || !Number.isFinite(end) ||
        time < previousStart || time >= duration || end <= time || end > duration + 0.5 ||
        (previousOffset === -1 && time !== firstWord)) return fallback;
    // Overlapping durations cannot prove a replacement, but ordered words
    // still expose later gaps. Keep those gaps available for a Library retry.
    if ((previousOffset !== -1 && time === previousStart) ||
        time < previousEnd - TIMING_TOLERANCE || end <= previousEnd) usableForRepair = false;
    const short = time - previousEnd < MIN_GAP_SECONDS - TIMING_TOLERANCE;
    if (!short || (repairing && time - previousEnd >= MIN_LOUD_SECONDS)) {
      // Inward rounding must not consume the entire neighboring word.
      const from = previousEnd - previousStart > 2 * TIMING_TOLERANCE ? previousEnd - TIMING_TOLERANCE : previousEnd;
      const to = end - time > 2 * TIMING_TOLERANCE ? time + TIMING_TOLERANCE : time;
      gaps.push({ index, short, from: Math.ceil(from * rate) * frame, to: Math.floor(to * rate) * frame });
    }
    // A corrected word may finish with or inside an earlier word. Its
    // text still counts, but it cannot move the coverage boundary back.
    if (end > previousEnd) {
      ranges.push(range(time, end, index));
      previousEnd = end;
    }
    previousStart = time;
    previousOffset = index;
  }
  // Swift reports the end of the last word in text order. That word
  // can finish inside the preceding word, even by just a rounding error.
  // Validate that report before using the full coverage for both pauses
  // and turn boundaries. Do not mutate a cached recognition result.
  if (words.at(-1)?.[2] !== lastWordEnd) return fallback;
  const covered = previousEnd === lastWordEnd ? result : { ...result, lastWordEnd: previousEnd };
  return { result: covered, ranges, gaps, completeWords: true, usableForRepair };
}

export type SpeechClip = { frames: number; rate: number; recovering?: boolean };

/** The new recognizer promises a word list. Apply the same stricter test
 * as processPart before accepting a split or a Library repair. */
export function acceptsTimedDictation(result: SpeechResult, clip: SpeechClip): boolean {
  const timing = speechTiming(result, clip.frames, 0, clip.rate, 1);
  return timing?.completeWords === true && (!clip.recovering || timing.usableForRepair);
}

// Apple can return a final result for only some phrases. A long gap alone
// is normal. Require at least two seconds of audio within 6 dB of the words,
// above a -50 dBFS floor. Exclude a margin for imprecise word timestamps.
function missingSpeech(
  pcm: Buffer, result: string | { firstWord: number; lastWordEnd: number }, rate: number, frame: number, gaps: WordGap[],
  confirmed: RetryRange[], tolerance = TIMING_TOLERANCE,
) {
  if (typeof result === "string") return;
  const { firstWord, lastWordEnd } = result;
  const duration = pcm.length / (rate * frame);
  const checkPrefix = firstWord >= MIN_GAP_SECONDS - tolerance;
  const checkSuffix = duration - lastWordEnd >= MIN_GAP_SECONDS - tolerance;
  if (!gaps.length && !checkPrefix && !checkSuffix && !confirmed.length) return;
  // Keep the original frame if correcting a boundary would erase the
  // reference word between the edge and the next gap.
  let start = Math.floor((firstWord + tolerance) * rate) * frame;
  let end = Math.min(pcm.length, Math.ceil((lastWordEnd - tolerance) * rate) * frame);
  if (start >= (gaps[0]?.from ?? end)) start = Math.floor(firstWord * rate) * frame;
  if (end <= (gaps.at(-1)?.to ?? start)) end = Math.min(pcm.length, Math.ceil(lastWordEnd * rate) * frame);
  if (start >= end) return;

  const window = Math.max(1, Math.floor(rate / 5)) * frame;
  const slice = Math.max(1, Math.floor(rate / 50)) * frame;
  const second = rate * frame;
  const floor = 104 ** 2;

  // A loud click inside the recognized words must not set the level for
  // the whole clip. Count actual bytes so partial slices keep their weight.
  function referencePower(exclude: WordGap[]) {
    const levels: { power: number; bytes: number }[] = [];
    let bytes = 0;
    let pos = start;
    for (const gap of [...exclude, { from: end, to: end }]) {
      while (pos < gap.from) {
        const stop = Math.min(pos + slice, gap.from);
        levels.push({ power: meanSquare(pcm, pos, stop), bytes: stop - pos });
        bytes += stop - pos;
        pos = stop;
      }
      pos = gap.to;
    }
    if (!bytes) return;
    // Cap only extreme peaks (>6 dB above the 95th percentile). Keep the
    // ordinary mean for short or mostly silent references.
    let cap = Infinity;
    if (bytes >= second && levels.length >= 50) {
      let remaining = bytes * 0.95;
      for (const level of levels.sort((a, b) => a.power - b.power)) {
        remaining -= level.bytes;
        if (remaining > 0) continue;
        if (level.power >= floor) cap = level.power * 4;
        break;
      }
    }
    return levels.reduce((sum, level) => sum + Math.min(level.power, cap) * level.bytes, 0) / bytes;
  }

  // Exclude short pauses from the extra check's reference only. Changing the
  // level used for long gaps could trigger a new split during a Library retry.
  const long = gaps.filter(gap => !gap.short);
  const reference = referencePower(gaps);
  if (reference === undefined) return;
  const threshold = Math.max(floor, reference / 4);
  const longThreshold = long.length < gaps.length && (checkPrefix || checkSuffix || long.length)
    ? Math.max(floor, (referencePower(long) ?? reference) / 4) : threshold;
  function sustained(from: number, to: number, level = longThreshold) {
    // A click can light up a whole 200 ms window, or two at a boundary.
    // Also require 500 ms of activity measured in 20 ms slices of loud windows.
    let loud = 0;
    let active = 0;
    for (let pos = from; pos + window <= to; pos += window) {
      if (meanSquare(pcm, pos, pos + window) < level) continue;
      loud += window;
      for (let i = pos; i < pos + window && active < second / 2; i += slice) {
        const stop = Math.min(i + slice, pos + window);
        if (meanSquare(pcm, i, stop) >= level) active += stop - i;
      }
      if (loud >= MIN_LOUD_SECONDS * second && active >= second / 2) return true;
    }
    return false;
  }
  // A short remainder needs separation from neighboring words, except
  // at the physical ends of the recording.
  function isolated(from: number, to: number, range: RetryRange) {
    let left = from, right = to;
    if (!range.fileStart || from > 0) {
      left += window;
      while (left + window <= right && meanSquare(pcm, left, left + window) >= threshold) left += window;
      left += window;
    }
    if (!range.fileEnd || to < pcm.length) {
      right -= window;
      while (right - window >= left && meanSquare(pcm, right - window, right) >= threshold) right -= window;
      right -= window;
    }
    return sustained(left, right, threshold);
  }

  // Keep the ordinary long-pause check on its full audio window. Only
  // timestamp drift within the existing word margins may be clipped to an
  // old gap. A different long omission must still veto the replacement.
  function missing(start: number, end: number, short: boolean) {
    const range = confirmed.find(gap => gap.end > start && gap.start < end);
    const from = range ? Math.max(start, range.start) : start;
    const to = range ? Math.min(end, range.end) : end;
    const clipped = from !== start || to !== end;
    const remainder = short || (clipped && to - from < MIN_GAP_SECONDS * second);
    if (!short) {
      const left = start === 0 ? 0 : start + 2 * window;
      const right = end === pcm.length ? end : end - 2 * window;
      if (sustained(left, right)) {
        if (left < from || right > to) return { from: start, to: end, short: false };
        if (!remainder) return { from, to, short: false };
      }
    }
    if (range && remainder && to - from >= MIN_LOUD_SECONDS * second && isolated(from, to, range)) {
      return { from, to, short: true };
    }
  }
  const prefix = missing(0, start, !checkPrefix);
  const suffix = missing(end, pcm.length, !checkSuffix);
  const internal: WordGap[] = [];
  for (const gap of gaps) {
    const remaining = missing(gap.from, gap.to, gap.short);
    if (remaining) internal.push({ index: gap.index, ...remaining });
  }
  if (prefix || suffix || internal.length) return {
    prefix, suffix, internal,
    longEdge: prefix?.short === false || suffix?.short === false,
  };
}

// Search 200 ms windows around a balanced cut, leaving room on both sides.
export function cutAtPause(pcm: Buffer, target: number, rate: number, frame: number) {
  const radius = Math.min(MAX_PAUSE_RADIUS_SECONDS * rate * frame, target / 3);
  const window = Math.max(1, Math.floor(rate / 5)) * frame;
  const start = Math.floor((target - radius) / frame) * frame;
  const end = Math.min(pcm.length, target + radius);
  let best = Math.floor(target / frame) * frame;
  let quietest = Infinity;
  for (let pos = start; pos + window <= end; pos += window) {
    const energy = meanSquare(pcm, pos, pos + window);
    const midpoint = pos + Math.floor(window / frame / 2) * frame;
    if (energy < quietest || (energy === quietest && Math.abs(midpoint - target) < Math.abs(best - target))) {
      quietest = energy;
      best = midpoint;
    }
  }
  return best;
}

export class NoSpeechError extends Error {
  constructor(message: string, readonly onDevice: boolean) {
    super(message);
  }
}

/** One local file request failed. Keep other sections, but never infer silence or retry the failed task. */
export class SpeechSectionError extends Error {}

export type Recognize = (part: string, clip: SpeechClip) => Promise<SpeechResult>;
type TranscriptPart = {
  text: string;
  segments: Segment[];
  verbatim?: true;
  // These checks follow a split response even inside a larger Library repair.
  editOffsets?: number[];
  continuesOriginal?: true;
  spaceBefore?: true;
} | AudioRange;
type Token = { text: string; range: AudioRange; joinsPrevious: boolean; spaceBefore?: boolean };
type Section = { parts: TranscriptPart[] };
type Choice<T extends Section = Section> = { current: T; original?: T };
type TimedSection = Section & {
  ranges: AudioRange[];
  // Only untimed text blocks a boundary check. A gap has known PCM bounds.
  untimedStart?: boolean;
  untimedEnd?: boolean;
};
type Chunk = TimedSection & {
  original?: TimedSection;
  following?: { start: number; section: TimedSection };
  tokens: Token[];
  cannotReplaceOriginal?: boolean;
};
// A modifier letter can extend a word (e.g. トーク), but ー or 々 alone
// cannot prove that a retry recovered the missing speech.
export function hasSpeechContent(text: string) {
  return /(?!\p{Lm})[\p{L}\p{N}]/u.test(text);
}

// A missing interval can straddle a cut. Validate and store the same
// contiguous ranges, without merging across recognized text or silence.
function appendParts(parts: TranscriptPart[], next: TranscriptPart[]) {
  for (const part of next) {
    const previous = parts.at(-1);
    if ("start" in part && previous && "end" in previous && previous.end === part.start) previous.end = part.end;
    else parts.push(part);
  }
}

// Use exactly the same separators for checking an edit and saving it.
// Saved slices already include their separators on both sides of the gap.
function transcriptText(separator: string, prefix = "") {
  let text = prefix;
  let separate = false;
  return {
    get text() { return text; },
    append(part: TranscriptPart, gap = "\n") {
      const verbatim = "text" in part && part.verbatim;
      if (separate && !verbatim) text += "text" in part && part.spaceBefore ? " " : separator;
      separate = !verbatim && !("text" in part && /\s$/.test(part.text));
      const offset = text.length;
      text += "text" in part ? part.text : gap;
      return offset;
    },
  };
}

type SavedContext = { before: string; after: string };

// Check a repair against the whole transcript. A recovered prefix can
// turn the previous section's "15" into "150", even across a silent clip.
// Revert both the text and its timing before examining adjacent sections.
// A new space can turn part of a word into a removable filler. Each pass
// either retires a candidate or adds the only possible separator before a part.
function reconcileJoins(
  choices: Choice[], separator: string, separateNewTurns: boolean, dictationLanguage?: string, saved?: SavedContext,
) {
  if (!choices.some(choice => choice.original && choice.current !== choice.original)) return false;
  let changed = false;
  const candidate = transcriptText(separator, saved?.before);
  const checks = choices.map((choice, index) => {
    // Adjacent failed requests would form a single marker in Library.
    const previous = choices[index - 1]?.original?.parts.at(-1);
    const first = choice.original?.parts[0];
    const continuesGap = previous && "end" in previous && first && "start" in first && previous.end === first.start;
    const positions = choice.current.parts.map(part => candidate.append(part));
    positions.push(candidate.text.length);
    return { choice, positions, continuesGap };
  });
  // "15 um" and ",000" can become adjacent after cleanup. Inspect
  // both readings without formatting the saved transcript or moving a cut.
  const text = candidate.text + (saved?.after ?? "");
  const projection = dictationLanguage ? dictationProjection(text, dictationLanguage) : undefined;
  if (projection === null) {
    for (const choice of choices) if (choice.original) choice.current = choice.original;
    return true; // Refresh the boundaries at the restored word times.
  }
  const raw = speechBoundaries(text);
  const formatted = projection && speechBoundaries(projection.text);
  function joinsWord(at: number, check: "joinsWord" | "joinsAcrossSpace" = "joinsWord") {
    if (raw[check](at)) return true;
    if (!formatted) return false;
    const position = projection?.offsets[at];
    return position === undefined || formatted[check](position);
  }
  for (const [i, { choice, positions, continuesGap }] of checks.entries()) {
    const { current: { parts }, original } = choice;
    if (!original || choice.current === original) continue;
    // The restored words can also start inside a response. In "二 | 点五"
    // the join between the original 点 and the new 五 needs the earlier 二.
    if (positions.some((position, index) => {
      const part = parts[index];
      return part && "text" in part && part.editOffsets?.some(offset => joinsWord(position + offset));
    })) {
      choice.current = original;
      changed = true;
      continue;
    }
    for (const [index, position] of positions.entries()) {
      if (index === parts.length && checks[i + 1]?.continuesGap) continue;
      const outside = (index === 0 && !continuesGap) || index === parts.length;
      const edge = index === 0 ? original.parts[0] : original.parts.at(-1);
      if (outside && (!edge || !("start" in edge))) continue;
      if (!joinsWord(position)) continue;
      const next = parts[index];
      if (!outside && next && "text" in next && next.continuesOriginal) continue;
      if (outside || !separateNewTurns || !next || !("text" in next) || joinsWord(position, "joinsAcrossSpace")) {
        choice.current = original;
        changed = true;
        break;
      }
      // Separate new turns only in the final pass, after Library has
      // checked the entire saved gap. Keep edit offsets stable until then.
      if (!separator && !saved && !/^\s/u.test(next.text)) {
        next.text = " " + next.text;
        if (next.editOffsets) next.editOffsets = next.editOffsets.map(offset => offset + 1);
        changed = true;
      }
    }
  }
  return changed;
}

// A cut can run through a word (pre | view). Separate all-caps abbreviations
// and numbers, including a decimal or grouping mark on either side of the
// cut as in FileTranscript.separatesValues.
const numericInfix = /^[.,:/'’．，：／٫٬点點]$/u;
// Include spaced initials (N P M, P M). Do not split off the capital
// letters of a mixed-case name such as OpenAI or XMLParser.
const leftAcronym = /(?<![\p{Cased}\p{N}])[A-ZＡ-Ｚ]+[\p{Zs}\t]*[A-ZＡ-Ｚ]$/u;
const rightAcronym = /^[A-ZＡ-Ｚ][\p{Zs}\t]*[A-ZＡ-Ｚ]+(?![\p{Cased}\p{N}])/u;
function separatesNumbers(left: string, right: string) {
  const [, before = "", a = ""] = /(.?)(.)$/su.exec(left) ?? [];
  const [, b = "", after = ""] = /^(.)(.?)/su.exec(right) ?? [];
  if (isSpeechDigit(a) && isSpeechDigit(b)) {
    // A Han unit can follow Arabic digits without changing them (15万円).
    return speechBoundaries(a + b).joinsWord(a.length);
  }
  return (numericInfix.test(a) && isSpeechDigit(before) && isSpeechDigit(b)) ||
    (numericInfix.test(b) && isSpeechDigit(a) && isSpeechDigit(after));
}

// Inspect only retained request edges. An edge that used to be a gap is
// governed by reconcileJoins. The accepted retry may split PM into P | M
// or XMLParser into XML | Parser. Classify the original name in both cases.
// Numeric marks need local context: never reach across an internal retry
// cut that already established a decimal continuation.
function retainedEdge({ current, original }: Choice, side: 0 | -1) {
  const part = current.parts.at(side);
  const source = (original ?? current).parts.at(side);
  if (!part || !("text" in part) || !source || !("text" in source)) return;
  const acronym = (side === 0 ? rightAcronym : leftAcronym).test(source.text);
  return { part, text: part.text, acronym };
}

// A file cut alone is not a pause. Fall back to the file edges for untimed
// requests, so only intervening silent audio can separate their values.
function separatePausedValues(choices: (Choice<TimedSection> & AudioRange)[], minPause: number) {
  let previous: ReturnType<typeof retainedEdge>;
  let lastEnd = 0;
  let pausedMark: Extract<TranscriptPart, { text: string }> | undefined;
  for (const choice of choices) {
    const { current, start, end } = choice;
    if (!current.parts.length) continue; // Skip silence, but never skip a gap.
    const first = retainedEdge(choice, 0), last = retainedEdge(choice, -1);
    const onset = current.ranges[0]?.start ?? start;
    const paused = onset - lastEnd >= minPause;
    if (first && previous && (paused || pausedMark) &&
        ((previous.acronym && first.acronym) || separatesNumbers(previous.text, first.text))) {
      // If the break came before an isolated point, keep the fractional
      // part together unless it also started after a break.
      if (pausedMark) pausedMark.spaceBefore = true;
      if (paused) first.part.spaceBefore = true;
    }
    lastEnd = current.ranges.at(-1)?.end ?? end;
    // A mark can arrive alone (二 | 点 | 五). Keep up to two UTF-16 units
    // for the preceding digit without rescanning the whole transcript.
    pausedMark = undefined;
    if (previous && last && first?.part === last.part && numericInfix.test(last.text)) {
      if (paused) pausedMark = last.part;
      last.text = previous.text.slice(-2) + last.text;
    }
    previous = last;
  }
}

function joinSections(choices: Choice[]) {
  const results: TranscriptPart[] = [];
  for (const { current } of choices) appendParts(results, current.parts);
  return results;
}

// Japanese utterances join without spaces. Segment each side of a confirmed
// gap separately so a number or Latin word cannot span two distant times.
function timedTokens(text: string, ranges: WordRange[], internal: WordGap[]) {
  const tokens: Token[] = [];
  let word = 0;
  let start = 0;
  for (const { index: end } of [...internal, { index: text.length }]) {
    const first = tokens.length;
    const { words, joinsWord } = speechBoundaries(text.slice(start, end));
    for (const { segment, index } of words) {
      if (!segment.trim()) continue;
      // Speech may give several timestamps to one number or identifier.
      // Associate each code point with its own range while keeping word boundaries.
      let position = start + index;
      for (const piece of segment) {
        while ((ranges[word + 1]?.index ?? Infinity) <= position) word++;
        const range = ranges[word];
        if (!range) return [];
        // Spaces within recognized speech distinguish words in every script.
        // The start of a fragment has no preceding word to compare.
        const spaceBefore = tokens.length === first ? undefined : /\s/u.test(text.charAt(position - 1));
        tokens.push({ text: piece, range, spaceBefore, joinsPrevious: joinsWord(position - start) });
        position += piece.length;
      }
    }
    start = end;
  }
  return tokens;
}

// Include rounding in the file offset as well as in the clip's word times.
function byteTolerance(second: number, end: number) {
  return TIMING_TOLERANCE * second + 2 * end * Number.EPSILON;
}

// Exclude every long pause from the reference level, just as in a single request.
function splitGap(
  pcm: Buffer, offset: number, ranges: AudioRange[], split: number, rate: number, frame: number, confirmed: RetryRange[],
) {
  const second = rate * frame;
  const tolerance = byteTolerance(second, offset + pcm.length);
  const threshold = MIN_GAP_SECONDS * second - tolerance;
  const first = ranges[0];
  const last = ranges.at(-1);
  if (!first || !last) return;
  const gaps: WordGap[] = [];
  let previousEnd = first.end;
  for (const [index, range] of ranges.entries()) {
    const short = range.start - previousEnd < threshold;
    if (!short || (confirmed.length && range.start - previousEnd >= MIN_LOUD_SECONDS * second)) {
      gaps.push({ index, short, from: Math.ceil((previousEnd - offset - tolerance) / frame) * frame,
        to: Math.floor((range.start - offset + tolerance) / frame) * frame });
    }
    previousEnd = range.end;
  }
  const timing = { firstWord: (first.start - offset) / second, lastWordEnd: (last.end - offset) / second };
  const missing = missingSpeech(pcm, timing, rate, frame, gaps, confirmed, tolerance / second);
  // An entirely missing request has no reference words. Compare the
  // continuous gap against the timed side, without looking further back.
  const gap = split === 0 ? missing?.prefix : split === ranges.length ? missing?.suffix
    : missing?.internal.find(gap => gap.index === split);
  if (gap) return { start: offset + gap.from, end: offset + gap.to };
}

// Mark UTF-16 boundaries between old and new words, or reject the retry.
function verifyEdits(
  original: Chunk, retry: Chunk, offset: number, pcm: Buffer, rate: number, frame: number, separator: string,
  split: number, meeting: boolean,
) {
  // Untimed text has no tokens to compare. It cannot accompany a verified
  // replacement, even if the other half accounts for every original word.
  if (retry.untimedStart || retry.untimedEnd) return false;
  const { length } = pcm;
  const second = rate * frame;
  // Adjacent words can overlap by rounding alone. Require one PCM frame,
  // allowing for arithmetic on both the timestamp and the file offset.
  const tolerance = byteTolerance(second, offset + length);
  const minimum = frame - tolerance;
  const overlaps = (a: AudioRange, b: AudioRange) => Math.min(a.end, b.end) - Math.max(a.start, b.start) >= minimum;
  const words = retry.ranges.filter(range => range.end - range.start >= minimum);
  const gaps = retry.parts.filter(part => "start" in part);
  const confirmed = original.parts.filter(part => "start" in part);
  // Only count additions between the same original fragments, with timing
  // inside that particular gap. An unchanged marker can stay in a partial retry.
  const edits = new Set<number>();
  let splitInGap = false;
  function accountsForGap(gap: AudioRange, start: number, end = retry.tokens.length) {
    // Apply the same boundary check as a manual repair to both ends of the addition.
    if (start < end && (retry.tokens[start]?.joinsPrevious || retry.tokens[end]?.joinsPrevious)) return false;
    const additions = retry.tokens.slice(start, end);
    if (additions.some(({ text }) => hasSpeechContent(text))) {
      // A comma can belong to the previous phrase. Signs and other symbols
      // must come from the missing audio too, even if a space separates them.
      if (!additions.every(({ text, range }) => /\p{Terminal_Punctuation}/u.test(text) || overlaps(gap, range))) return false;
      edits.add(start);
      edits.add(end);
      if (start < split && split < end) {
        splitInGap = true;
        // Only separate new turns recorded entirely inside the same meeting gap.
        const before = retry.tokens[split - 1]?.range;
        const after = retry.tokens[split]?.range;
        if (!meeting || !before || !after ||
            before.start < gap.start - tolerance || after.end > gap.end + tolerance) edits.add(split);
      }
      return true;
    }
    return start === end && gaps.some(marker => marker.start <= gap.start && marker.end >= gap.end);
  }
  let position = 0;
  let nextGap = 0;
  for (const token of original.tokens) {
    // A new cut can divide an unchanged word, including pn | pm. Match
    // spelling, spacing and time here. Only actual edits need a word check.
    const matches = (candidate?: Token) => candidate?.text === token.text &&
      (token.spaceBefore === undefined || token.spaceBefore === (candidate.spaceBefore ?? Boolean(separator))) &&
      overlaps(token.range, candidate.range);
    const gap = confirmed[nextGap];
    if (gap && gap.end <= token.range.start + tolerance) {
      const start = position;
      while (position < retry.tokens.length && !matches(retry.tokens[position])) position++;
      if (!accountsForGap(gap, start, position)) return false;
      nextGap++;
    }
    if (!matches(retry.tokens[position])) return false;
    position++;
  }
  const suffix = confirmed[nextGap];
  // Without a trailing gap, no extra text belongs after the last matched word.
  if (!suffix && position !== retry.tokens.length) return false;
  if (suffix && !accountsForGap(suffix, position)) return false;
  if (!edits.size) return false;

  let index = 0;
  for (const word of original.ranges) {
    while ((words[index]?.end ?? Infinity) - word.start < minimum) index++;
    const match = words[index];
    if (!match || !overlaps(word, match) || gaps.some(gap => overlaps(word, gap))) return false;
  }

  // Measure uncovered audio inside the same original gaps as missingSpeech.
  // The neighboring words have already been checked against their old times.
  const covered = [...words, ...gaps].sort((a, b) => a.start - b.start);
  const threshold = MIN_GAP_SECONDS * second - tolerance;
  let cursor = offset;
  for (const range of [...covered, { start: offset + length, end: offset + length }]) {
    if (range.start - cursor >= threshold) {
      for (const gap of confirmed) {
        const from = Math.max(gap.start, cursor);
        const to = Math.min(gap.end, range.start);
        if (to - from < threshold) continue;
        // A long digital pause is safe to skip. Include partial frames on
        // both ends so one audible sample on either channel still vetoes it.
        const start = Math.floor((from - offset + tolerance) / frame) * frame;
        const end = Math.ceil((to - offset - tolerance) / frame) * frame;
        if (!nearSilence(pcm.subarray(start, end))) return false;
      }
    }
    cursor = Math.max(cursor, range.end);
  }
  if (!confirmed.every(gap => covered.some(range => overlaps(gap, range)))) return false;

  // Keep offsets within the actual response, including internal whitespace.
  // A cut between two matched words (e.g. 二点 | 五) is not an edit.
  let i = 0;
  for (const part of retry.parts) {
    if (!("text" in part)) continue;
    for (let at = 0; at < part.text.length;) {
      if (/\s/u.test(part.text.charAt(at))) { at++; continue; }
      const token = retry.tokens[i];
      if (!token || !part.text.startsWith(token.text, at)) return false;
      if (i && edits.has(i)) (part.editOffsets ??= []).push(at);
      else if (!at && i === split && i && !splitInGap) part.continuesOriginal = true;
      at += token.text.length;
      i++;
    }
  }
  return i === retry.tokens.length;
}

export async function transcribeWav(
  file: string, language: string, recognize: Recognize, cached?: MeetingSpeechCache,
): Promise<string> {
  return (await transcribe(file, language, recognize, "strict", cached)).text;
}

export async function transcribeDictationWav(
  file: string, language: string, recognize: Recognize, cached?: MeetingSpeechCache, retry?: DictationRetry,
) {
  return transcribe(file, language, recognize, "dictation", retry ? undefined : cached, retry);
}

export async function transcribeMeetingWav(
  file: string, language: string, recognize: Recognize, cached?: MeetingSpeechCache, retry?: MeetingRetry,
) {
  return transcribe(file, language, recognize, "meeting", cached, retry);
}

async function transcribe(
  file: string,
  language: string,
  recognize: Recognize,
  mode: "strict" | "dictation" | "meeting",
  cached?: MeetingSpeechCache,
  requested?: DictationRetry,
): Promise<{ text: string; incomplete: boolean; segments?: Segment[]; plan?: MeetingRepairPlan; repaired?: true }> {
  const input = await open(file, "r");
  let dir: string | undefined;
  try {
    const { rate, frame, bytes, channels, offset: pcmOffset } = await readPcmWave(input);
    const limit = MAX_SECONDS * rate * frame;
    const second = rate * frame;
    const frames = bytes / frame;
    const repair = typeof requested === "object" && requested?.plan?.rate === rate &&
      requested.plan.channels === channels && requested.plan.frames === frames &&
      validGapPositions(requested.text, requested.segments, requested.plan, language) ? requested : undefined;
    const retrying = mode === "dictation" ? requested !== undefined : repair !== undefined;
    const inspectCuts = mode === "dictation" || repair !== undefined;
    const separator = speechSeparator(language);
    const protectValues = !separator && mode !== "strict" && !repair;
    const dictationLanguage = mode === "dictation" ? language : undefined;
    let firstGap: NoSpeechError | SpeechSectionError | undefined;

    async function recognizePart(pcm: Buffer, offset: number, recovering: boolean) {
      const clip = { frames: pcm.length / frame, rate, recovering };
      if (pcm.length === bytes) return recognize(file, clip);
      dir ??= await mkdtemp(join(tmpdir(), "cross-recorder-speech-"));
      const header = pcmWaveHeader(channels, rate, pcm.length);
      const part = join(dir, `${offset}.wav`);
      await writeFile(part, Buffer.concat([header, pcm]), { mode: 0o600 });
      try {
        return await recognize(part, clip);
      } finally {
        await unlink(part);
      }
    }

    // Library submits only the saved gap. A split also includes recognized
    // phrases, so limit the extra check to the original omissions.
    function confirmedGaps(offset: number, length: number, original?: Section): RetryRange[] {
      const end = offset + length;
      const parts = original?.parts ?? (repair ? [{ start: offset, end }] : []);
      return parts.flatMap(part => "start" in part && part.start < end && part.end > offset
        ? [{ start: part.start - offset, end: part.end - offset, fileStart: offset === 0, fileEnd: end === bytes }] : []);
    }

    // Two short unmarked pauses can add up to eight seconds across a cut.
    // Reuse retry PCM, or reread just the adjacent requests for a candidate gap.
    async function boundaryGap(
      left: TimedSection, right: TimedSection, offset: number, cut: number, end: number, pcm?: Buffer, original?: Section,
    ) {
      const tail = left.parts.at(-1);
      const head = right.parts[0];
      const before = left.ranges.at(-1);
      const after = right.ranges[0];
      if (left.untimedEnd || right.untimedStart || (!before && !after) ||
          (!before && tail && "text" in tail) || (!after && head && "text" in head)) return;

      // A split can contain untimed text on the far side of a failed half.
      // Only the marker itself is known to be unrecognized on that side.
      const trailing = tail && "start" in tail ? tail : undefined;
      const leading = head && "start" in head ? head : undefined;
      const start = !before && trailing ? Math.max(offset, trailing.start) : offset;
      const stop = !after && leading ? leading.end : end;
      const from = before?.end ?? start;
      const to = after?.start ?? stop;
      const tolerance = byteTolerance(second, stop);
      const confirmed = confirmedGaps(start, stop - start, original);
      const threshold = confirmed.length ? MIN_LOUD_SECONDS * second : MIN_GAP_SECONDS * second - tolerance;
      if (to - from < threshold) return;
      if ((!before || from >= (trailing?.start ?? cut) - tolerance) &&
          (!after || to <= (leading?.end ?? cut) + tolerance)) return;
      const audio = pcm?.subarray(start - offset, stop - offset) ?? await readExactly(input, pcmOffset + start, stop - start);
      const gap = splitGap(audio, start, left.ranges.concat(right.ranges), left.ranges.length, rate, frame, confirmed);
      if (!gap) return;

      // Empty parts mean digital silence. Keep any newly detected speech
      // beside it retryable without including a whole silent request.
      if (!tail) gap.start = Math.max(gap.start, cut);
      if (!head) gap.end = Math.min(gap.end, cut);
      if (gap.end > gap.start) return gap;
    }

    function markBoundary(left: TimedSection, right: TimedSection, cut: number, gap: AudioRange) {
      const tail = left.parts.at(-1);
      const head = right.parts[0];
      // Each half owns only its side of a gap. If a numeric join later
      // rejects one half, the other still has its text and exact retry span.
      // appendParts rejoins adjacent markers after both decisions.
      if (gap.start < cut) {
        if (tail && "start" in tail) tail.start = Math.min(tail.start, gap.start);
        else left.parts.push({ start: gap.start, end: Math.min(cut, gap.end) });
      }
      if (gap.end > cut) {
        if (head && "start" in head) head.end = Math.max(head.end, gap.end);
        else right.parts.unshift({ start: Math.max(cut, gap.start), end: gap.end });
      }
    }

    async function splitPart(pcm: Buffer, offset: number, original?: Chunk): Promise<Chunk> {
      const cut = cutAtPause(pcm, pcm.length / 2, rate, frame);
      // An on-device "no speech" response leaves the whole request to check,
      // but has no earlier words for verifyEdits to compare.
      const prior = original ?? (mode !== "strict" ? { parts: [{ start: offset, end: offset + pcm.length }] } : undefined);
      const left = await processPart(pcm.subarray(0, cut), offset, true, undefined, prior);
      if (original && left.cannotReplaceOriginal) return original;
      const right = await processPart(pcm.subarray(cut), offset + cut, true, undefined, prior);
      if (original && right.cannotReplaceOriginal) return original;
      if (prior) {
        const gap = await boundaryGap(left, right, offset, offset + cut, offset + pcm.length, pcm, prior);
        if (gap) markBoundary(left, right, offset + cut, gap);
      }
      // Two new phrases without earlier words are independent. Rejecting
      // an unsafe join can keep the first. A silent half still belongs to
      // its phrase for pause detection. Library checks the whole saved gap.
      if (!original && mode !== "strict" && !repair &&
          left.parts.some(part => "text" in part) && right.parts.some(part => "text" in part)) {
        return { ...left, following: { start: offset + cut, section: right } };
      }
      const parts: TranscriptPart[] = [];
      appendParts(parts, left.parts);
      appendParts(parts, right.parts);
      const combined = {
        parts, ranges: left.ranges.concat(right.ranges),
        tokens: left.tokens.concat(right.tokens),
        untimedStart: !left.ranges.length && left.parts.some(part => "text" in part),
        untimedEnd: !right.ranges.length && right.parts.some(part => "text" in part),
      };
      if (original && !verifyEdits(original, combined, offset, pcm, rate, frame, separator,
        left.tokens.length, mode === "meeting")) return original;
      if (mode === "strict" || (repair && !original)) return combined;
      return { ...combined, original: original ?? { parts: [{ start: offset, end: offset + pcm.length }], ranges: [] } };
    }

    async function processPart(
      pcm: Buffer, offset: number, subdivided: boolean, reused?: SpeechResult, original?: Section,
    ): Promise<Chunk> {
      const gap = { start: offset, end: offset + pcm.length };
      if (nearSilence(pcm)) return { parts: repair ? [gap] : [], ranges: [], tokens: [] };
      const recovering = mode !== "strict" && (subdivided || retrying);
      let result: SpeechResult;
      try {
        result = reused ?? await recognizePart(pcm, offset, recovering);
      } catch (error) {
        if (mode !== "strict" && error instanceof SpeechSectionError) {
          // If nothing is recovered, report recognition failure even if a different section was silent.
          firstGap = error;
          return { parts: [gap], ranges: [], tokens: [], cannotReplaceOriginal: true };
        }
        if (!(error instanceof NoSpeechError)) throw error;
        // Aim for at least eight seconds of context per half. Never resubmit
        // audio to a remote recognizer on a no-speech response.
        if (!subdivided && error.onDevice && pcm.length >= 16 * second) return splitPart(pcm, offset);
        if (mode === "strict") throw error;
        firstGap ??= error;
        return { parts: [gap], ranges: [], tokens: [] };
      }
      const raw = typeof result === "string" ? result : result.text;
      const text = raw.trim();
      // Both automatic splits and Library retries must recover speech in each
      // request. A punctuation mark alone cannot resolve a missing interval.
      const at = Math.floor(offset / (rate * frame));
      if (!text && (!recovering || mode === "meeting")) throw new Error(`No speech recognized at ${at}s. Retry in Library.`);
      if (recovering && !hasSpeechContent(text)) return { parts: [gap], ranges: [], tokens: [] };
      const confirmed = confirmedGaps(offset, pcm.length, original);
      const timing = speechTiming(result, pcm.length, offset, rate, frame, confirmed.length > 0);
      const rejectedTiming = typeof result !== "string" && !timing?.usableForRepair;
      // Invalid word times cannot retire a known gap, even when only one
      // half of a Library retry failed. Legacy text-only responses have no clock.
      if (recovering && rejectedTiming) return { parts: [gap], ranges: [], tokens: [], cannotReplaceOriginal: true };
      // Strict mode cannot retain a gap for later, so only split on reliable
      // word times. Meetings slice the trimmed text at the supplied offsets.
      const ignoreInternal = (mode === "strict" && rejectedTiming) || (mode === "meeting" && raw !== text);
      const omission = timing && missingSpeech(pcm, timing.result, rate, frame, ignoreInternal ? [] : timing.gaps, confirmed);
      if (omission && mode === "strict") {
        if (!subdivided) return splitPart(pcm, offset);
        throw new Error(`Incomplete speech recognition at ${at}s. Retry in Library.`);
      }
      const { prefix, suffix, internal = [] } = omission ?? {};
      const parts: TranscriptPart[] = [];
      // Word offsets refer to the original UTF-16 string before trimming.
      const source = internal.length ? raw : text;
      const segments = mode === "strict" ? [] : turns(timing?.result ?? result, source, offset / second, pcm.length / second);
      if (prefix) parts.push({ start: offset + prefix.from, end: offset + prefix.to });
      // An internal gap can isolate punctuation from the words in the same
      // response. Keep that audio available for the next retry.
      const ranges = timing?.ranges ?? [];
      const discarded = new Set<AudioRange>();
      let phraseStart = prefix ? prefix.to : 0;
      let firstIndex = 0;
      function addPhrase(text: string, segments: Segment[], phraseEnd: number) {
        if (recovering && internal.length && !hasSpeechContent(text)) {
          parts.push({ start: offset + phraseStart, end: offset + phraseEnd });
          for (const word of ranges) {
            if (word.index >= firstIndex && word.index < position + text.length) discarded.add(word);
          }
        } else parts.push({ text, segments });
      }
      let position = source.indexOf(text);
      const end = position + text.length;
      for (const { index, from, to } of internal) {
        if (index <= position || index >= end) throw new Error(`Invalid speech timing at ${at}s. Retry in Library.`);
        // turns always breaks at a pause this long. Use a point inside the
        // pause to avoid comparing rounded timestamps at a word boundary.
        const middle = (offset + (from + to) / 2) * 1000 / second;
        let count = 0;
        for (const segment of segments) {
          if (segment.atMs >= middle) break;
          count++;
        }
        addPhrase(source.slice(position, index), segments.splice(0, count), from);
        parts.push({ start: offset + from, end: offset + to });
        phraseStart = to;
        firstIndex = index;
        position = index;
      }
      addPhrase(source.slice(position, end), segments, suffix ? suffix.from : pcm.length);
      if (suffix) parts.push({ start: offset + suffix.from, end: offset + suffix.to });
      // A short remainder stays available in Library without another ASR call.
      // Phrase bounds flag a missing edge even if the word list is malformed,
      // but cannot prove those individual words survived a split.
      const split = !subdivided && !rejectedTiming && (omission?.longEdge ||
        (mode === "dictation" && internal.some(gap => !gap.short)));
      const tokens = mode !== "strict" && (subdivided || split) ? timedTokens(raw, ranges, internal) : [];
      // Neither the next boundary nor an automatic retry can use the
      // timestamps of discarded punctuation as evidence of recovered speech.
      if (discarded.size) {
        const merged: TranscriptPart[] = [];
        appendParts(merged, parts);
        return { parts: merged, ranges: ranges.filter(range => !discarded.has(range)),
          tokens: tokens.filter(token => !discarded.has(token.range)) };
      }
      const chunk = { parts, ranges, tokens };
      return split ? splitPart(pcm, offset, chunk) : chunk;
    }

    // Boundary checks need only the first and last word of each run between
    // long pauses. Release per-character tokens and word lists after a cut.
    function boundarySection(section: TimedSection): TimedSection {
      const ranges: AudioRange[] = [];
      if (inspectCuts) {
        const threshold = (repair ? MIN_LOUD_SECONDS : MIN_GAP_SECONDS) * second - byteTolerance(second, bytes);
        for (const { start, end } of section.ranges) {
          const last = ranges.at(-1);
          if (last && start - last.end < threshold) last.end = end;
          else ranges.push({ start, end });
        }
      } else if (protectValues) {
        const first = section.ranges[0], last = section.ranges.at(-1);
        if (first && last) ranges.push({ start: first.start, end: last.end });
      }
      return { parts: section.parts, ranges,
        untimedStart: section.untimedStart, untimedEnd: section.untimedEnd };
    }

    async function processRange(offset: number, end: number, cache?: MeetingSpeechCache, saved?: SavedContext) {
      type Request = Choice<TimedSection> & AudioRange;
      const requests: Request[] = [];
      function recovered(start: number, end: number, section: TimedSection) {
        requests.push({ start, end, current: boundarySection(section), original: { parts: [{ start, end }], ranges: [] } });
      }
      while (offset < end) {
        const remaining = end - offset;
        const pcm = await readExactly(input, pcmOffset + offset, Math.min(remaining, limit));
        // Repeat the live pause search on the original PCM before trusting
        // an entry, including its byte length.
        const target = cache?.size ? CUT_TARGET_SECONDS * second :
          Math.min(CUT_TARGET_SECONDS * second, remaining / Math.ceil(remaining / limit));
        const entry = cache?.get(offset);
        // Live recognition can finish before the last clip reaches the request
        // limit. Reproduce its cut only if the entire search window is present.
        const previewPrefix = entry && entry.bytes < remaining && remaining >= PREVIEW_WINDOW_SECONDS * second;
        const length = remaining > limit || previewPrefix ? cutAtPause(pcm, target, rate, frame) : remaining;
        let chunk = pcm.subarray(0, length);
        let reused = entry?.bytes === length && createHash("sha256").update(chunk).digest("hex") === entry.digest
          ? entry.result : undefined;
        // A short final clip needs more context unless processPart would skip
        // it as silence. Check through the end, beyond the 45 s read window.
        let silentTail = false;
        if (cache?.size && length < remaining && (remaining <= limit || remaining - length < 8 * second)) {
          silentTail = reused !== undefined && nearSilence(pcm.subarray(length)) &&
            (remaining <= limit || nearSilence(await readExactly(input, pcmOffset + offset + limit, remaining - limit))) &&
            // Revoking dictation terms can clear the preview during the tail read.
            cache.get(offset) === entry;
          if (!silentTail) {
            chunk = remaining <= limit ? pcm : pcm.subarray(0, cutAtPause(pcm, remaining / 2, rate, frame));
            reused = undefined;
          }
        }
        const current = await processPart(chunk, offset, false, reused);
        if (current.following) {
          recovered(offset, current.following.start, current);
          recovered(current.following.start, offset + chunk.length, current.following.section);
        } else {
          requests.push({ start: offset, end: offset + chunk.length, current: boundarySection(current),
            original: current.original && boundarySection(current.original) });
        }
        // For dictation the silent neighbor still provides context for
        // unrecognized speech at the end of the preview. It costs no ASR call.
        if (silentTail && mode !== "dictation") break;
        offset += chunk.length;
      }
      // A missing utterance between "15" and "0" prevents a numeric join.
      // Check the same boundaries we'll save, but don't mutate either side
      // until we know which words survive. A rollback changes only its two cuts.
      const cuts = new Map<number, { left: TimedSection; right: TimedSection; gap?: AudioRange }>();
      for (;;) {
        const plan: Choice[] = [];
        for (const [i, request] of requests.entries()) {
          const previous = requests[i - 1];
          if (inspectCuts && previous) {
            const left = previous.current, right = request.current;
            let cut = cuts.get(request.start);
            if (cut?.left !== left || cut.right !== right) {
              const gap = await boundaryGap(left, right, previous.start, request.start, request.end);
              cut = { left, right, gap };
              cuts.set(request.start, cut);
            }
            if (cut.gap) plan.push({ current: { parts: [cut.gap] } });
          }
          plan.push(request);
        }
        if (!reconcileJoins(plan, separator, !saved || mode === "meeting", dictationLanguage, saved)) break;
      }
      for (const [cut, { left, right, gap }] of cuts) {
        if (gap) markBoundary(left, right, cut, gap);
      }
      if (protectValues) separatePausedValues(requests, VALUE_PAUSE_SECONDS * second - byteTolerance(second, bytes));
      return joinSections(requests);
    }

    let results: TranscriptPart[];
    if (repair) {
      const sections: Choice[] = [];
      let position = 0;
      let index = 0;
      for (const [i, gap] of repair.plan.gaps.entries()) {
        const before: TranscriptPart = { verbatim: true, text: repair.text.slice(position, gap.textOffset),
          segments: repair.segments.slice(index, gap.segmentIndex) };
        const original = { start: gap.startFrame * frame, end: gap.endFrame * frame };
        position = gap.textOffset + marker(gap.startFrame, gap.endFrame, rate, language).length;
        const parts = await processRange(original.start, original.end, undefined, {
          before: before.text, after: repair.text.slice(position, repair.plan.gaps[i + 1]?.textOffset),
        });
        sections.push({ current: { parts: [before] } }, { original: { parts: [original] }, current: { parts } });
        index = gap.segmentIndex + 1;
      }
      const tail: TranscriptPart = { verbatim: true, text: repair.text.slice(position), segments: repair.segments.slice(index) };
      sections.push({ current: { parts: [tail] } });
      while (reconcileJoins(sections, separator, mode === "meeting", dictationLanguage)) {
        // Recheck remaining edits in context after restoring a saved gap.
      }
      results = joinSections(sections);
      if (!results.some(part => "text" in part && !part.verbatim)) {
        throw new Error("No additional speech recognized in the missing sections.");
      }
    } else {
      results = await processRange(0, bytes, cached);
    }
    if (!results.some(part => "text" in part)) {
      throw firstGap ?? new NoSpeechError("No speech recognized in this recording.", false);
    }
    const segments: Segment[] = [];
    const gaps: MeetingRepairPlan["gaps"] = [];
    const transcript = transcriptText(separator);
    for (const part of results) {
      if ("text" in part) {
        for (const segment of part.segments) segments.push(segment);
        transcript.append(part);
      } else {
        const startFrame = part.start / frame;
        const endFrame = part.end / frame;
        const value = marker(startFrame, endFrame, rate, language);
        gaps.push({ startFrame, endFrame, textOffset: transcript.append(part, value), segmentIndex: segments.length });
        segments.push({ atMs: Math.round(1000 * startFrame / rate), text: value });
      }
    }
    return { text: transcript.text, incomplete: gaps.length > 0,
      ...(mode === "meeting" || gaps.length ? { segments } : {}),
      ...(gaps.length ? { plan: { rate, channels, frames, gaps } } : {}),
      ...(repair ? { repaired: true as const } : {}) };
  } finally {
    await Promise.all([input.close(), dir && rm(dir, { recursive: true, force: true })]);
  }
}
