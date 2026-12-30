import { normalizePreferences, type DictationPreferences } from "./dictationPreferences.js";
import { fillerContextLength as contextLength, keepFiller } from "./fillerContext.js";
import { prepareFillerText } from "./formatDictation.js";
import { speechBoundaries } from "./transcriptGaps.js";

export type FillerCandidate = { id: number; before: string; word: string; after: string };

// A match only proposes a span. Keep ambiguous あの, その, responses, acronyms
// and substrings out of the choices, even if the model selects every ID.
const hesitation = /(?<=^|[ 　、，。！？,!?])([Uu]m|[Uu]h|えーと|ええと|えっと|えーっと|えー|あのー)(?:[,、，][ 　]*|[ 　]+|$)/gmu;
const maxCandidates = 8;
const excerptLength = 14; // 8 × (14 + up to 4 for the word + 14) = 256
const contextBoundary = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;

// Several selected spans can together turn "15,えっと、えー、000" into
// "15,000". Check their final joins, including private dictionary spellings.
function joinsSpeech(parts: string[]) {
  const { joinsWord } = speechBoundaries(parts.join(""));
  let offset = 0;
  for (const part of parts) {
    offset += part.length;
    if (joinsWord(offset)) return true;
  }
  return false;
}

/** Keep source offsets private. No text returned by a model is ever applied. */
export function planFillerRemoval(
  raw: string,
  preferences: DictationPreferences,
): { candidates: FillerCandidate[]; apply: (ids: unknown) => string } | null {
  const { fillerModel, replacements } = normalizePreferences(preferences);
  if (!fillerModel) return null;
  const { text, review, substitute, restore } = prepareFillerText(raw, replacements);
  const maxPhrase = replacements.reduce((n, { from }) => Math.max(n, from.length), 0);
  const candidates: FillerCandidate[] = [];
  const spans: { start: number; end: number }[] = [];
  for (const match of review.matchAll(hesitation)) {
    const word = match[1];
    if (!word) continue;
    const start = match.index;
    const end = start + word.length;
    // Stop at line breaks, placeholders for protected text and split surrogates.
    const before = (source: string, width: number) => source.slice(Math.max(0, start - width), start).split(contextBoundary).at(-1) ?? "";
    const after = (source: string, width: number) => source.slice(end, end + width).split(contextBoundary)[0] ?? "";
    const preceding = before(text, contextLength);
    if (keepFiller(word, preceding, after(text, contextLength), "review")) continue;
    // A rule can expand a spoken number to a digit next to a unit (5 um).
    // Also check that spelling locally, without putting it in the prompt.
    if (maxPhrase) {
      const width = contextLength + maxPhrase;
      const left = substitute(text.slice(Math.max(0, start - width), start)).split(contextBoundary).at(-1) ?? "";
      const right = substitute(text.slice(end, end + width)).split(contextBoundary)[0] ?? "";
      if (keepFiller(word, left.slice(-contextLength), right.slice(0, contextLength), "review")) continue;
    }
    candidates.push({ id: candidates.length + 1, before: before(review, excerptLength), word, after: after(review, excerptLength) });
    // At a line end the only separator precedes the word. Never claim a
    // space already belonging to the previous candidate.
    const trailing = match[0] === word && /[ 　]$/u.test(preceding) && start > (spans.at(-1)?.end ?? 0);
    spans.push({ start: trailing ? start - 1 : start, end: start + match[0].length });
    if (candidates.length === maxCandidates) break;
  }
  if (!spans.length) return null;

  function apply(ids: unknown): string {
    if (!Array.isArray(ids) || ids.length > spans.length) return restore(text);
    const selected = new Set<number>();
    for (const id of ids) {
      if (!Number.isInteger(id) || id < 1 || id > spans.length || selected.has(id)) return restore(text);
      selected.add(id);
    }
    if (!selected.size) return restore(text);
    const parts: string[] = [];
    let cursor = 0;
    for (const [index, span] of spans.entries()) {
      if (!selected.has(index + 1)) continue;
      parts.push(text.slice(cursor, span.start));
      cursor = span.end;
    }
    parts.push(text.slice(cursor));
    if (joinsSpeech(parts) || (maxPhrase && joinsSpeech(parts.map(substitute)))) return restore(text);
    const edited = restore(parts.join(""));
    return /[\p{L}\p{N}\p{S}]/u.test(edited) ? edited : restore(text);
  }
  return { candidates, apply };
}
