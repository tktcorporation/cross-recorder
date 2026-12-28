import { normalizePreferences, type DictationPreferences } from "./dictationPreferences.js";
import { prepareFillerText } from "./formatDictation.js";

export type FillerCandidate = { id: number; before: string; word: string; after: string };

// A match only proposes a span. Keep ambiguous あの, その, responses, acronyms
// and substrings out of the choices, even if the model selects every ID.
const hesitation = /(?<=^|[ 　、，。！？,!?])([Uu]m|[Uu]h|えーと|えっと|えーっと|えー|あのー)(?:[,、，][ 　]*|[ 　]+|$)/gmu;
const maxCandidates = 8;
const contextLength = 14; // 8 × (14 + up to 4 for the word + 14) = 256
const contextBoundary = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;

// Speech recognizers often omit quotation marks when someone names a word.
// A model that selects every ID still cannot remove those mentions.
function mentioned(word: string, before: string, after: string) {
  const next = after.replace(/^[、，, 　]+/u, "");
  if (/^[Uu]/.test(word)) {
    return /(?:\p{N}|\b(?:word|named|called|spell|say|type|write|u[hm][ 　]+(?:and|or)))[ 　]*$/iu.test(before) ||
      /^(?:is|was|means?|stands for|sounds like|(?:and|or)[ 　]+u[hm])\b/i.test(next);
  }
  return /^(?:という|と言|と呼|と書|と話|と発音|って|を|[はがので](?=[\p{Script=Han}\p{Script=Katakana}]))/u.test(next);
}

/** Keep source offsets private. No text returned by a model is ever applied. */
export function planFillerRemoval(
  raw: string,
  preferences: DictationPreferences,
): { candidates: FillerCandidate[]; apply: (ids: unknown) => string } | null {
  const { fillerModel, replacements } = normalizePreferences(preferences);
  if (!fillerModel) return null;
  const { text, review, restore } = prepareFillerText(raw, replacements);
  const candidates: FillerCandidate[] = [];
  const spans: { start: number; end: number }[] = [];
  for (const match of review.matchAll(hesitation)) {
    const word = match[1];
    if (!word) continue;
    const start = match.index;
    const end = start + word.length;
    // Stop at line breaks, placeholders for protected text and split surrogates.
    const before = review.slice(Math.max(0, start - contextLength), start).split(contextBoundary).at(-1) ?? "";
    const after = review.slice(end, end + contextLength).split(contextBoundary)[0] ?? "";
    if (mentioned(word, before, after)) continue;
    candidates.push({ id: candidates.length + 1, before, word, after });
    // At a line end the only separator precedes the word. Never claim a
    // space already belonging to the previous candidate.
    const trailing = match[0] === word && /[ 　]$/u.test(before) && start > (spans.at(-1)?.end ?? 0);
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
    let result = "";
    let cursor = 0;
    for (const [index, span] of spans.entries()) {
      if (!selected.has(index + 1)) continue;
      result += text.slice(cursor, span.start);
      cursor = span.end;
    }
    const edited = restore(result + text.slice(cursor));
    return /[\p{L}\p{N}\p{S}]/u.test(edited) ? edited : restore(text);
  }
  return { candidates, apply };
}
