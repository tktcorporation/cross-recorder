import { createHash } from "node:crypto";
import { mkdtemp, open, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MeetingRepairPlan, TranscriptSegment as Segment } from "../../shared/types.js";
import { pcmWaveHeader, readExactly, readPcmWave } from "./PcmWave.js";

// Keep each Speech.framework request below a minute, including some room
// to move a boundary to a pause. No overlap: repeated words are meaningful.
const MAX_SECONDS = 45;
export const CUT_TARGET_SECONDS = 40;
const MAX_PAUSE_RADIUS_SECONDS = 4;
// Once the search window is complete, additional audio cannot change this cut.
export const PREVIEW_WINDOW_SECONDS = CUT_TARGET_SECONDS + MAX_PAUSE_RADIUS_SECONDS;

// Older helpers do not include timings.
export type SpeechResult = string | { text: string; firstWord: number; lastWordEnd: number; words?: unknown };
export type MeetingSpeechCache = ReadonlyMap<number, { bytes: number; digest: string; result: SpeechResult }>;
export type MeetingRetry = { text: string; segments: Segment[]; plan: MeetingRepairPlan };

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
    previousEnd = end;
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
type AudioRange = { start: number; end: number };
type WordRange = AudioRange & { index: number };
type WordGap = { from: number; to: number; index: number };

// Reject inconsistent timing lists, even if the error follows a suspected gap.
function speechTiming(result: SpeechResult, length: number, offset: number, rate: number, frame: number) {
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
  const fallback = { ranges: [range(firstWord, lastWordEnd)], gaps: [], valid: words === undefined };
  if (!Array.isArray(words) || !words.length) return fallback;
  const gaps: WordGap[] = [];
  const ranges: WordRange[] = [];
  let previousStart = firstWord;
  let previousEnd = firstWord;
  let previousOffset = -1;
  for (const word of words) {
    if (!Array.isArray(word) || word.length !== 3) return fallback;
    const [index, time, end] = word;
    if (!Number.isInteger(index) || index <= previousOffset || index >= text.length ||
        (text.charCodeAt(index) & 0xfc00) === 0xdc00 ||
        !Number.isFinite(time) || !Number.isFinite(end) ||
        time < previousStart || end <= previousEnd || time < previousEnd - TIMING_TOLERANCE ||
        time >= duration || end <= time || end > lastWordEnd ||
        (previousOffset === -1 && time !== firstWord)) return fallback;
    if (time - previousEnd >= 8 - TIMING_TOLERANCE) {
      gaps.push({ index, from: Math.ceil(previousEnd * rate) * frame, to: Math.floor(time * rate) * frame });
    }
    ranges.push(range(time, end, index));
    previousStart = time;
    previousEnd = end;
    previousOffset = index;
  }
  return previousEnd === lastWordEnd ? { ranges, gaps, valid: true } : fallback;
}

// Apple can return a final result for only some phrases. A long gap alone
// is normal. Require at least two seconds of audio within 6 dB of the words,
// above a -50 dBFS floor. Exclude a margin for imprecise word timestamps.
function missingSpeech(
  pcm: Buffer, result: string | { firstWord: number; lastWordEnd: number }, rate: number, frame: number, gaps: WordGap[],
) {
  if (typeof result === "string") return;
  const { firstWord, lastWordEnd } = result;
  const duration = pcm.length / (rate * frame);
  if (!gaps.length && firstWord < 8 && duration - lastWordEnd < 8) return;
  const start = Math.floor(firstWord * rate) * frame;
  const end = Math.min(pcm.length, Math.ceil(lastWordEnd * rate) * frame);
  if (start >= end) return;

  const window = Math.max(1, Math.floor(rate / 5)) * frame;
  const slice = Math.max(1, Math.floor(rate / 50)) * frame;
  const second = rate * frame;
  const floor = 104 ** 2;

  // A loud click inside the recognized words must not set the level for
  // the whole clip. Count actual bytes so partial slices keep their weight.
  function referencePower() {
    const levels: { power: number; bytes: number }[] = [];
    let bytes = 0;
    let pos = start;
    for (const gap of [...gaps, { from: end, to: end }]) {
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

  // Compare every candidate with the same recognized audio. Silence between
  // words can otherwise lower the threshold at the edges, and noise can raise it.
  const reference = referencePower();
  if (reference === undefined) return;
  const threshold = Math.max(floor, reference / 4);
  function sustained(from: number, to: number) {
    // A click can light up a whole 200 ms window, or two at a boundary.
    // Also require 500 ms of activity measured in 20 ms slices of loud windows.
    let loud = 0;
    let active = 0;
    for (let pos = from; pos + window <= to; pos += window) {
      if (meanSquare(pcm, pos, pos + window) < threshold) continue;
      loud += window;
      for (let i = pos; i < pos + window && active < second / 2; i += slice) {
        const stop = Math.min(i + slice, pos + window);
        if (meanSquare(pcm, i, stop) >= threshold) active += stop - i;
      }
      if (loud >= 2 * second && active >= second / 2) return true;
    }
    return false;
  }
  const prefixEnd = firstWord >= 8 && sustained(0, start - 2 * window) ? start : undefined;
  const suffixStart = duration - lastWordEnd >= 8 && sustained(end + 2 * window, pcm.length) ? end : undefined;
  const internal = gaps.filter(({ from, to }) => sustained(from + 2 * window, to - 2 * window));
  if (prefixEnd !== undefined || suffixStart !== undefined || internal.length) return { prefixEnd, suffixStart, internal };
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

type Recognize = (part: string) => Promise<SpeechResult>;
type TranscriptPart = { text: string; segments: Segment[]; verbatim?: true } | AudioRange;
type Token = { text: string; range: AudioRange };
type Chunk = {
  parts: TranscriptPart[];
  ranges: AudioRange[];
  tokens: Token[];
  rejectedTiming?: boolean;
  // Only untimed text blocks a boundary check. A gap has known PCM bounds.
  untimedStart?: boolean;
  untimedEnd?: boolean;
};
const wordSegmenter = new Intl.Segmenter("ja", { granularity: "word" });
const wordCharacter = /[\p{L}\p{N}]/u;

// A missing interval can straddle a cut. Validate and store the same
// contiguous ranges, without merging across recognized text or silence.
function appendParts(parts: TranscriptPart[], next: TranscriptPart[]) {
  for (const part of next) {
    const previous = parts.at(-1);
    if ("start" in part && previous && "end" in previous && previous.end === part.start) previous.end = part.end;
    else parts.push(part);
  }
}

// Separately recognized fragments can change a number or Latin word when
// joined without a space, even when one fragment is just a decimal point.
function joinsWord(words: Intl.Segments, boundary: number) {
  const joined = words.containing(boundary);
  return joined && joined.index < boundary && /[\p{N}\p{Script=Latin}]/u.test(joined.segment);
}

// Japanese utterances join without spaces. Segment each side of a confirmed
// gap separately so a number or Latin word cannot span two distant times.
function timedTokens(text: string, ranges: WordRange[], internal: WordGap[]) {
  const tokens: Token[] = [];
  let word = 0;
  let start = 0;
  for (const { index: end } of [...internal, { index: text.length }]) {
    for (const { segment, index } of wordSegmenter.segment(text.slice(start, end))) {
      if (!segment.trim()) continue;
      const pieces = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(segment) ? [...segment] : [segment];
      let position = start + index;
      for (const piece of pieces) {
        while ((ranges[word + 1]?.index ?? Infinity) <= position) word++;
        const range = ranges[word];
        if (!range) return [];
        tokens.push({ text: piece, range });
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
function splitGap(pcm: Buffer, offset: number, ranges: AudioRange[], split: number, rate: number, frame: number) {
  const second = rate * frame;
  const tolerance = byteTolerance(second, offset + pcm.length);
  const threshold = 8 * second - tolerance;
  const first = ranges[0];
  const last = ranges.at(-1);
  if (!first || !last) return;
  const gaps: WordGap[] = [];
  let previousEnd = first.end;
  for (const [index, range] of ranges.entries()) {
    if (range.start - previousEnd >= threshold) {
      gaps.push({ index, from: Math.ceil((previousEnd - offset - tolerance) / frame) * frame,
        to: Math.floor((range.start - offset + tolerance) / frame) * frame });
    }
    previousEnd = range.end;
  }
  const timing = { firstWord: (first.start - offset) / second, lastWordEnd: (last.end - offset) / second };
  const missing = missingSpeech(pcm, timing, rate, frame, gaps);
  // An entirely missing request has no reference words. Compare the
  // continuous gap against the timed side, without looking further back.
  if (split === 0 && missing?.prefixEnd !== undefined) return { start: offset, end: offset + missing.prefixEnd };
  if (split === ranges.length && missing?.suffixStart !== undefined) {
    return { start: offset + missing.suffixStart, end: offset + pcm.length };
  }
  const gap = missing?.internal.find(gap => gap.index === split);
  if (gap) return { start: offset + gap.from, end: offset + gap.to };
}

function preservesDictation(original: Chunk, retry: Chunk, offset: number, length: number, rate: number, frame: number) {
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
  let recovered = false;
  function accountsForGap(gap: AudioRange, additions: Token[]) {
    if (additions.some(({ text, range }) => wordCharacter.test(text) && overlaps(gap, range))) {
      recovered = true;
      return true;
    }
    return gaps.some(marker => marker.start <= gap.start && marker.end >= gap.end);
  }
  let position = 0;
  let nextGap = 0;
  for (const token of original.tokens) {
    const matches = (candidate?: Token) => candidate?.text === token.text && overlaps(token.range, candidate.range);
    const gap = confirmed[nextGap];
    if (gap && gap.end <= token.range.start + tolerance) {
      const start = position;
      while (position < retry.tokens.length && !matches(retry.tokens[position])) position++;
      if (!accountsForGap(gap, retry.tokens.slice(start, position))) return false;
      nextGap++;
    }
    if (!matches(retry.tokens[position])) return false;
    position++;
  }
  const suffix = confirmed[nextGap];
  if (suffix && !accountsForGap(suffix, retry.tokens.slice(position))) return false;
  if (!recovered) return false;

  let index = 0;
  for (const word of original.ranges) {
    while ((words[index]?.end ?? Infinity) - word.start < minimum) index++;
    const match = words[index];
    if (!match || !overlaps(word, match) || gaps.some(gap => overlaps(word, gap))) return false;
  }

  // A retry may shift either edge past the original marker. Measure the
  // whole uncovered interval, including the part outside the original gap.
  const covered = [...words, ...gaps].sort((a, b) => a.start - b.start);
  const threshold = 8 * second - tolerance;
  let cursor = offset;
  for (const range of [...covered, { start: offset + length, end: offset + length }]) {
    const uncovered = { start: cursor, end: range.start };
    if (range.start - cursor >= threshold && confirmed.some(gap => overlaps(gap, uncovered))) return false;
    cursor = Math.max(cursor, range.end);
  }
  return confirmed.every(gap => covered.some(range => overlaps(gap, range)));
}

function timestamp(seconds: number) {
  const rounded = Math.round(seconds);
  return [Math.floor(rounded / 60), rounded % 60].map(n => String(n).padStart(2, "0")).join(":");
}

export async function transcribeWav(
  file: string, language: string, recognize: Recognize, cached?: MeetingSpeechCache,
): Promise<string> {
  return (await transcribe(file, language, recognize, "strict", cached)).text;
}

export async function transcribeDictationWav(
  file: string, language: string, recognize: Recognize, cached?: MeetingSpeechCache, retry?: MeetingRetry,
) {
  return transcribe(file, language, recognize, "dictation", cached, retry);
}

export async function transcribeMeetingWav(
  file: string, language: string, recognize: Recognize, cached?: MeetingSpeechCache, retry?: MeetingRetry,
) {
  return transcribe(file, language, recognize, "meeting", cached, retry);
}

function marker(startFrame: number, endFrame: number, rate: number, language: string) {
  const label = /^ja(?:[-_]|$)/i.test(language) ? "未認識" : "Unrecognized";
  return `[${timestamp(startFrame / rate)}–${timestamp(endFrame / rate)} ${label}]`;
}

// Only a generated marker at both saved positions may be replaced. The
// recognized text itself can contain an identical literal, even more than once.
function validRetry(
  { text, segments, plan }: MeetingRetry, rate: number, channels: number, frames: number, language: string,
) {
  if (!plan || plan.rate !== rate || plan.channels !== channels || plan.frames !== frames ||
      !Array.isArray(plan.gaps) || !plan.gaps.length || !Array.isArray(segments) || typeof text !== "string") return false;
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

async function transcribe(
  file: string,
  language: string,
  recognize: Recognize,
  mode: "strict" | "dictation" | "meeting",
  cached?: MeetingSpeechCache,
  retry?: MeetingRetry,
): Promise<{ text: string; incomplete: boolean; segments?: Segment[]; plan?: MeetingRepairPlan; repaired?: true }> {
  const input = await open(file, "r");
  let dir: string | undefined;
  try {
    const { rate, frame, bytes, channels, offset: pcmOffset } = await readPcmWave(input);
    const limit = MAX_SECONDS * rate * frame;
    const second = rate * frame;
    const frames = bytes / frame;
    const repair = retry && validRetry(retry, rate, channels, frames, language) ? retry : undefined;
    const separator = /^(ja|zh)(?:[-_]|$)/i.test(language) ? "" : " ";
    let firstGap: NoSpeechError | SpeechSectionError | undefined;

    async function recognizePart(pcm: Buffer, offset: number) {
      if (pcm.length === bytes) return recognize(file);
      dir ??= await mkdtemp(join(tmpdir(), "cross-recorder-speech-"));
      const header = pcmWaveHeader(channels, rate, pcm.length);
      const part = join(dir, `${offset}.wav`);
      await writeFile(part, Buffer.concat([header, pcm]), { mode: 0o600 });
      try {
        return await recognize(part);
      } finally {
        await unlink(part);
      }
    }

    // Two short unmarked pauses can add up to eight seconds across a cut.
    // Reuse retry PCM, or reread just the adjacent requests for a candidate gap.
    async function checkBoundary(
      left: Chunk, right: Chunk, offset: number, cut: number, end: number, pcm?: Buffer,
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
      if (to - from < 8 * second - byteTolerance(second, stop)) return;
      if ((!before || from >= (trailing?.start ?? cut)) && (!after || to <= (leading?.end ?? cut))) return;
      const audio = pcm?.subarray(start - offset, stop - offset) ?? await readExactly(input, pcmOffset + start, stop - start);
      const gap = splitGap(audio, start, left.ranges.concat(right.ranges), left.ranges.length, rate, frame);
      if (!gap) return;

      // Empty parts mean digital silence. Keep any newly detected speech
      // beside it retryable without including a whole silent request.
      if (!tail) gap.start = cut;
      if (!head) gap.end = cut;
      if (gap.end <= gap.start) return;
      if (trailing || leading) {
        const first = trailing ?? leading;
        const last = leading ?? trailing;
        if (first) first.start = Math.min(first.start, gap.start);
        if (last) last.end = Math.max(last.end, gap.end);
      } else left.parts.push(gap);
    }

    async function splitPart(pcm: Buffer, offset: number, original?: Chunk): Promise<Chunk> {
      const cut = cutAtPause(pcm, pcm.length / 2, rate, frame);
      const left = await processPart(pcm.subarray(0, cut), offset, true);
      const right = await processPart(pcm.subarray(cut), offset + cut, true);
      if (original && (left.rejectedTiming || right.rejectedTiming)) return original;
      if (mode === "dictation") await checkBoundary(left, right, offset, offset + cut, offset + pcm.length, pcm);
      const tail = left.parts.at(-1);
      const head = right.parts[0];
      if (original && !separator && tail && head && "text" in tail && "text" in head) {
        if (joinsWord(wordSegmenter.segment(tail.text + head.text), tail.text.length)) return original;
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
      return original && !preservesDictation(original, combined, offset, pcm.length, rate, frame) ? original : combined;
    }

    async function processPart(pcm: Buffer, offset: number, retry: boolean, reused?: SpeechResult): Promise<Chunk> {
      const gap = { start: offset, end: offset + pcm.length };
      if (nearSilence(pcm)) return { parts: repair ? [gap] : [], ranges: [], tokens: [] };
      let result: SpeechResult;
      try {
        result = reused ?? await recognizePart(pcm, offset);
      } catch (error) {
        if (mode === "dictation" && error instanceof SpeechSectionError) {
          // If nothing is recovered, report recognition failure even if a different section was silent.
          firstGap = error;
          return { parts: [gap], ranges: [], tokens: [] };
        }
        if (!(error instanceof NoSpeechError)) throw error;
        // Aim for at least eight seconds of context per half. Never resubmit
        // audio to a remote recognizer on a no-speech response.
        if (!retry && error.onDevice && pcm.length >= 16 * second) return splitPart(pcm, offset);
        if (mode === "strict") throw error;
        firstGap ??= error;
        return { parts: [gap], ranges: [], tokens: [] };
      }
      const raw = typeof result === "string" ? result : result.text;
      const text = raw.trim();
      // Both automatic splits and Library retries must recover speech in each
      // request. A punctuation mark alone cannot resolve a missing interval.
      const recovering = mode === "dictation" && (retry || repair !== undefined);
      if (recovering && !wordCharacter.test(text)) return { parts: [gap], ranges: [], tokens: [] };
      const at = Math.floor(offset / (rate * frame));
      if (!text) throw new Error(`No speech recognized at ${at}s. Retry in Library.`);
      const timing = speechTiming(result, pcm.length, offset, rate, frame);
      const rejectedTiming = typeof result !== "string" && !timing?.valid;
      // Invalid word times cannot retire a known gap, even when only one
      // half of a Library retry failed. Legacy text-only responses have no clock.
      if (recovering && rejectedTiming) return { parts: [gap], ranges: [], tokens: [], rejectedTiming };
      // Meetings slice the trimmed transcript at the supplied UTF-16 offsets.
      const omission = timing && missingSpeech(pcm, result, rate, frame, mode === "meeting" && raw !== text ? [] : timing.gaps);
      if (omission && mode === "strict") {
        if (!retry) return splitPart(pcm, offset);
        throw new Error(`Incomplete speech recognition at ${at}s. Retry in Library.`);
      }
      const { prefixEnd, suffixStart, internal = [] } = omission ?? {};
      if (!retry && mode === "meeting" && (prefixEnd !== undefined || suffixStart !== undefined)) {
        return splitPart(pcm, offset);
      }
      const parts: TranscriptPart[] = [];
      // Word offsets refer to the original UTF-16 string before trimming.
      const source = internal.length ? raw : text;
      const segments = mode === "strict" ? [] : turns(result, source, offset / second, pcm.length / second);
      if (prefixEnd !== undefined) parts.push({ start: offset, end: offset + prefixEnd });
      // An internal gap can isolate punctuation from the words in the same
      // response. Keep that audio available for the next retry.
      const ranges = timing?.ranges ?? [];
      const discarded = new Set<AudioRange>();
      let phraseStart = prefixEnd ?? 0;
      let firstIndex = 0;
      function addPhrase(text: string, segments: Segment[], phraseEnd: number) {
        if (recovering && internal.length && !wordCharacter.test(text)) {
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
      addPhrase(source.slice(position, end), segments, suffixStart ?? pcm.length);
      if (suffixStart !== undefined) parts.push({ start: offset + suffixStart, end: offset + pcm.length });
      const tokens = mode === "dictation" && (retry || omission) ? timedTokens(raw, ranges, internal) : [];
      // Neither the next boundary nor an automatic retry can use the
      // timestamps of discarded punctuation as evidence of recovered speech.
      if (discarded.size) {
        const merged: TranscriptPart[] = [];
        appendParts(merged, parts);
        return { parts: merged, ranges: ranges.filter(range => !discarded.has(range)),
          tokens: tokens.filter(token => !discarded.has(token.range)) };
      }
      const chunk = { parts, ranges, tokens, rejectedTiming };
      if (!retry && mode === "dictation" && omission) return splitPart(pcm, offset, chunk);
      return chunk;
    }

    async function processRange(offset: number, end: number, cache?: MeetingSpeechCache) {
      const results: TranscriptPart[] = [];
      let previous: { offset: number; chunk: Chunk } | undefined;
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
        // Finalize each request only after checking its trailing edge.
        // Keep metadata for one neighbor, never a whole pause in memory.
        if (previous) {
          if (mode === "dictation") await checkBoundary(previous.chunk, current, previous.offset, offset, offset + chunk.length);
          appendParts(results, previous.chunk.parts);
        }
        previous = { offset, chunk: current };
        // For dictation the silent neighbor still provides context for
        // unrecognized speech at the end of the preview. It costs no ASR call.
        if (silentTail && mode !== "dictation") break;
        offset += chunk.length;
      }
      if (previous) appendParts(results, previous.chunk.parts);
      return results;
    }

    let results: TranscriptPart[];
    if (repair) {
      const replacements = [];
      const checkJoins = mode === "dictation" && !separator;
      let candidate = "";
      let position = 0;
      let index = 0;
      for (const gap of repair.plan.gaps) {
        const before: TranscriptPart = { verbatim: true, text: repair.text.slice(position, gap.textOffset),
          segments: repair.segments.slice(index, gap.segmentIndex) };
        const original = { start: gap.startFrame * frame, end: gap.endFrame * frame };
        const parts = await processRange(original.start, original.end);
        // A word can span requests within one long gap or cross several
        // repairs through punctuation. Remaining markers break the word.
        const boundaries: number[] = [];
        if (checkJoins) {
          candidate += before.text;
          boundaries.push(candidate.length);
          for (const part of parts) {
            candidate += "text" in part ? part.text : "\n";
            boundaries.push(candidate.length);
          }
        }
        replacements.push({ before, original, parts, boundaries });
        position = gap.textOffset + marker(gap.startFrame, gap.endFrame, rate, language).length;
        index = gap.segmentIndex + 1;
      }
      const tail = repair.text.slice(position);
      const words = checkJoins ? wordSegmenter.segment(candidate + tail) : undefined;
      results = replacements.flatMap(({ before, original, parts, boundaries }) =>
        words && boundaries.some(boundary => joinsWord(words, boundary)) ? [before, original] : [before, ...parts]);
      results.push({ verbatim: true, text: tail, segments: repair.segments.slice(index) });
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
    let text = "";
    let separate = false;
    for (const part of results) {
      // Preserved slices already contain the original separators on both sides.
      const verbatim = "text" in part && part.verbatim;
      if (separate && !verbatim) text += separator;
      // A cut at a word offset can leave the original space before a marker.
      separate = !verbatim && !("text" in part && /\s$/.test(part.text));
      if ("text" in part) {
        for (const segment of part.segments) segments.push(segment);
        text += part.text;
      } else {
        const startFrame = part.start / frame;
        const endFrame = part.end / frame;
        gaps.push({ startFrame, endFrame, textOffset: text.length, segmentIndex: segments.length });
        const value = marker(startFrame, endFrame, rate, language);
        segments.push({ atMs: Math.round(1000 * startFrame / rate), text: value });
        text += value;
      }
    }
    return { text, incomplete: gaps.length > 0,
      ...(mode === "meeting" || gaps.length ? { segments } : {}),
      ...(gaps.length ? { plan: { rate, channels, frames, gaps } } : {}),
      ...(repair ? { repaired: true as const } : {}) };
  } finally {
    await Promise.all([input.close(), dir && rm(dir, { recursive: true, force: true })]);
  }
}
