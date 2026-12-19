import { meetingPosition } from "@shared/meetingMinutes.js";
import { normalize, type LibraryEntry } from "./library.js";

type Range = { start: number; end: number };
export type Fragment = { text: string; hit: boolean };

// Keep the displayed text verbatim even when e.g. half-width kana and their
// voicing mark compose into one character, or a ligature expands into several.
function originalRanges(text: string, ranges: Range[]) {
  if (
    text.normalize("NFKC").toLowerCase() === text.toLowerCase() &&
    text.toLowerCase().length === text.length
  )
    return ranges;
  const originals: Range[] = [];
  let offset = 0;
  let index = 0;
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text);
  for (const { segment, index: start } of segments) {
    const end = start + segment.length;
    const next = offset + segment.normalize("NFKC").toLowerCase().length;
    while (index < ranges.length) {
      const range = ranges[index];
      if (!range || range.start >= next) break;
      const previous = originals.at(-1);
      if (previous && (range.start < offset || previous.end > start)) previous.end = end;
      else originals.push({ start, end });
      if (range.end > next) break;
      index++;
    }
    if (index === ranges.length) break;
    offset = next;
  }
  return originals;
}

export function highlight(text: string, terms: string[], excerpt = false): Fragment[] {
  const value = text.normalize("NFKC").toLowerCase();
  const ranges: Range[] = [];
  let cursor = 0;
  while (cursor < value.length) {
    let start = value.length;
    let end = start;
    for (const term of terms) {
      if (!term) continue;
      const found = value.indexOf(term, cursor);
      if (found !== -1 && (found < start || (found === start && found + term.length > end))) {
        start = found;
        end = start + term.length;
      }
    }
    if (start === value.length || (excerpt && start > (ranges[0]?.end ?? Infinity) + 60)) break;
    ranges.push({ start, end });
    cursor = end;
  }
  if (!ranges.length) return [{ text, hit: false }];
  const originals = originalRanges(text, ranges);
  const first = originals[0];
  const start = excerpt && first ? Math.max(0, first.start - 26) : 0;
  const end = excerpt && first ? Math.min(text.length, first.end + 60) : text.length;
  const parts: Fragment[] = [];
  cursor = start;
  if (start) {
    parts.push({ text: "…", hit: false });
    if (/[\uDC00-\uDFFF]/.test(text.charAt(cursor))) cursor++;
  }
  for (const range of originals) {
    if (range.start >= end) break;
    if (cursor < range.start) parts.push({ text: text.slice(cursor, range.start), hit: false });
    parts.push({ text: text.slice(range.start, range.end), hit: true });
    cursor = range.end;
  }
  if (cursor < end)
    parts.push({ text: text.slice(cursor, end).replace(/[\uD800-\uDBFF]$/, ""), hit: false });
  if (end < text.length) parts.push({ text: "…", hit: false });
  return parts;
}

export function searchDetails(entry: LibraryEntry, query: string) {
  const terms = [...new Set(normalize(query).split(" ").filter(Boolean))];
  const partial: number[] = [];
  const complete: number[] = [];
  if (!terms.length) return { terms, moments: complete, snippet: null };
  const matches = (text: string) => {
    const normalized = normalize(text);
    return terms.some((term) => normalized.includes(term));
  };
  const notes = entry.recording.meeting?.notes ?? [];
  notes.forEach(({ text, atMs }, index) => {
    if (!Number.isFinite(atMs) || atMs < 0) return;
    const value = normalize(text);
    if (terms.every((term) => value.includes(term))) complete.push(index);
    else if (terms.some((term) => value.includes(term))) partial.push(index);
  });
  // Prefer a single decision containing all terms. A recording can also match
  // terms across multiple notes or sources, so keep partial hits in that case.
  const moments = complete.length ? complete : partial;
  const first = moments[0];
  const note = first === undefined ? undefined : notes[first];
  // Prefer the current row text on ties, then other complete matches.
  const candidates = !entry.formatted ? entry.transcripts
    : entry.retry ? [...entry.transcripts, entry.formatted] : [entry.formatted, ...entry.transcripts];
  let matchedText: string | undefined;
  if (!note) {
    for (const candidate of candidates) {
      const value = normalize(candidate);
      if (terms.every((term) => value.includes(term))) {
        matchedText = candidate;
        break;
      }
      if (!matchedText && terms.some((term) => value.includes(term))) matchedText = candidate;
    }
  }
  const formatted = matchedText === entry.formatted && matchedText !== entry.retry ? matchedText : undefined;
  const transcript = formatted ? undefined : matchedText;
  const source =
    note?.text ??
    formatted ??
    transcript ??
    notes.find((item) => matches(item.text))?.text ??
    [entry.title, entry.recording.fileName, entry.day, entry.time].find(matches);
  const snippet = source ? highlight(source, terms, true) : null;
  return { terms, moments, snippet, note, transcript, formatted };
}

export type SearchDetails = ReturnType<typeof searchDetails>;

// A request is scoped to a mounted player and query. Consume it only once
// the actual duration is known, never using the metadata duration as a guess.
export function takeSeek(pending: { current: number | null }, duration: number) {
  if (pending.current === null) return null;
  const position = meetingPosition(pending.current, duration);
  if (position !== null) pending.current = null;
  return position;
}
