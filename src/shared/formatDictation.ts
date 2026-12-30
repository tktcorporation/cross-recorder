import { normalizePreferences, supportsFillerRemoval, type DictationPreferences } from "./dictationPreferences.js";
import { fillerContextLength, keepFiller } from "./fillerContext.js";
import { isSpeechDigit } from "./transcriptGaps.js";

// Only remove standalone hesitations. Words such as "like", "well", あの and
// その are meaningful too often to guess from a transcript alone.
const hesitation = /(^|[ \t　])([Uu]m+|[Uu]h+|えー+と|えっと|えー+|あのー+)(?:[,、]|(?=[ \t　]|$))/gmu;
// Protect quotes before classifying code lines. Unclosed paired quotes shield
// the rest of the text instead of rescanning a long suffix for each opener.
const quoted = /\0|「[^」]*」?|『[^』]*』?|“[^”]*”?|‘[^’]*’?|"(?:\\.|[^"\\])*"|(?<!\w)'(?:\\.|[^'\\])*'(?!\w)/gu;
const literal = /(`+[^`]*`+|(?:\b[a-z]{2,16}:\/\/|www\.)\S+|\S{1,64}@\S+|(?<![\w.-])(?:[a-z0-9-]{1,63}\.){1,20}[a-z]{2,63}\b(?::\d{1,5})?(?:[/?#]\S*)?)/giu;

const unchanged = (text: string) => text;

// Vowel and voicing marks belong to the preceding kana. Keep ・ and 、 as separators.
const katakana = /\p{sc=Katakana}/u;
const kanaMark = /[\u3099-\u309cーｰﾞﾟ]/u;
const katakanaPart = `${katakana.source}|${kanaMark.source}`;
const katakanaWithMarks = `${katakana.source}${kanaMark.source}*`;
// An entry made entirely of marks must not split a word either.
const endsInKatakana = new RegExp(`(?:${katakanaWithMarks}|^${kanaMark.source}+)$`, "u");

// Width matters to a literal match, but not to the edges of an identifier.
const identifier = /[\wＡ-Ｚａ-ｚ０-９＿]/u;
const gap = /[\p{Zs}\t]+/u.source;
// A short group contains a capital and at most one more capital or digit.
// Longer words such as API and NPM stand on their own.
const letter = /[A-ZＡ-Ｚ]/u.source;
const pair = /(?:[A-ZＡ-Ｚ][A-ZＡ-Ｚ0-9０-９]|[0-9０-９][A-ZＡ-Ｚ])/u.source;
const group = `(?:${letter}|${pair})`;
// Apply extra spacing guards to spelled initials and their Japanese
// compounds. Compact names ("UI") and literal phrases ("C++", "C drive")
// still stand on their own, even beside another short word.
const japanese = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ーｰ]/u.source;
const fullRun = new RegExp(`^(?:${letter}|${group}(?:${gap}${group})+)$`, "u");
const startsWithRun = new RegExp(`^${group}(?:${gap}${group})*${japanese}`, "u");
const endsWithRun = new RegExp(`${japanese}${group}(?:${gap}${group})*$`, "u");
// Keep the single-letter boundary. When extending it to pairs, count
// technical tokens like CI/CD and AI-based as a whole. All other
// punctuation and placeholders retain their role as separators.
const compound = `(?:${identifier.source}|${/[+/&#＋／＆＃－-]/u.source})`;
const previous = `(?<!(?:(?<!${identifier.source})${letter}|(?<!${compound})${pair})${gap})`;
const following = `(?!${gap}(?:${letter}(?!${identifier.source})|${pair}(?!${compound})))`;

// Test boundaries before choosing a match. A partial phrase in "VＰN P M"
// must not consume the start of an independent rule for "P M".
function dictionaryAlternatives(phrases: Iterable<string>, purpose: "replace" | "mask") {
  const word = purpose === "replace" ? identifier : /\w/;
  const start = `(?<!${word.source})`;
  const end = `(?!${word.source})`;
  return [...phrases].sort((a, b) => b.length - a.length).map((phrase) => {
    const [first = ""] = phrase;
    let left = word.test(first) ? start : "";
    let right = word.test(phrase.slice(-1)) ? end : "";
    // Keep partial names private even when substitution skips them.
    if (purpose === "replace") {
      // Only scan back at a matching letter, never at every gap or mark.
      if (katakana.test(first)) left = `(?=${first})(?<!${katakanaWithMarks})`;
      else if (kanaMark.test(first)) left = `(?<!${katakanaPart})`;
      if (endsInKatakana.test(phrase)) right = `(?!${katakanaPart})`;
      const run = fullRun.test(phrase);
      if (run || startsWithRun.test(phrase)) left += `(?=${first})${previous}`;
      if (run || endsWithRun.test(phrase)) right += following;
    }
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return left + escaped + right;
  }).join("|");
}

function dictionary(rules: DictationPreferences["replacements"]) {
  if (!rules.length) return unchanged;
  const entries = new Map(rules.map(({ from, to }) => [from, to]));
  const pattern = new RegExp(dictionaryAlternatives(entries.keys(), "replace"), "gu");
  return (text: string) => text.replace(pattern, match => entries.get(match) ?? match);
}

function hideDictionary(text: string, rules: DictationPreferences["replacements"]) {
  if (!rules.length) return text;
  const phrases = new Set(rules.flatMap(({ from, to }) => [from, to]));
  // Look ahead at every start position, even inside a previous match.
  // A preferred spelling and another spoken phrase can overlap.
  const pattern = new RegExp("(?=(" + dictionaryAlternatives(phrases, "mask") + "))", "gu");
  let cursor = 0;
  const parts: string[] = [];
  for (const match of text.matchAll(pattern)) {
    const phrase = match[1];
    if (!phrase) continue;
    const end = match.index + phrase.length;
    if (end <= cursor) continue;
    if (match.index > cursor) parts.push(text.slice(cursor, match.index));
    parts.push("\0".repeat(end - Math.max(cursor, match.index)));
    cursor = end;
  }
  return parts.join("") + text.slice(cursor);
}

// Formatting and offset projection must agree on the exact spans removed.
function filterHesitations(text: string, action: "remove" | "mask") {
  return text.replace(hesitation, (span, gap: string, word: string, offset: number) => {
    const start = offset + gap.length;
    const end = start + word.length;
    const before = text.slice(Math.max(0, start - fillerContextLength), start);
    const after = text.slice(end, end + fillerContextLength);
    if (keepFiller(word, before, after, "cleanup")) return span;
    return action === "mask" ? " ".repeat(span.length) : gap;
  });
}

function cleanProse(text: string, removeFillers: boolean): string {
  return (removeFillers ? filterHesitations(text, "remove") : text)
    .replace(/[ \t　]+/gu, " ")
    // A space may be the only separation between two results. Removing
    // it in "15 ,000" would turn unrelated values into a new amount.
    .replace(/(?<=(.)|^) ([、。，！？,]|[.!?](?![\w./]))(?=(.)|$)/gu,
      (gap, left = "", mark: string, right = "") =>
        /[,，.]/u.test(mark) && isSpeechDigit(left) && isSpeechDigit(right) ? gap : mark)
    .replace(/([、。！？]) +(?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])/gu, "$1")
    .replace(/(?<=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]) (は|が|を|に|へ|で|と|も|の|から|まで) (?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])/gu, "$1");
}

function transformLines(
  input: string, cleanup: false | ((text: string) => string), substitute: (text: string) => string, protect = unchanged,
) {
  let fence: string | undefined;
  const formatted = input.replace(/[^\r\n]+/g, (line) => {
    const marker = line.match(/^\s*(```|~~~)/)?.[1];
    if (fence || marker) {
      if (marker && (!fence || fence === marker)) fence = fence ? undefined : marker;
      return protect(line);
    }
    if (!line.trim()) return cleanup ? "" : line;
    // Preserve indentation and spacing in likely code or shell input.
    if (/^(?: {4}|\t)|^\s*(?:[$#]|\/\/|(?:const|let|def|class|function|import|return)\s)|=>|[{};]|^\s*[\w.]+\s*=/.test(line)) return protect(line);
    const result = line.split(literal)
      .map((part, index) => index % 2 ? protect(part) : substitute(cleanup ? cleanup(part) : part))
      .join("");
    return cleanup ? result.trim() : result;
  });
  return cleanup ? formatted.replace(/^\n+|\n+$/g, "") : formatted;
}

// The dictionary forbids controls. Mask pre-existing markers before classifying
// code lines so each surviving placeholder maps to one untouched span.
function placeholders(marker: string) {
  const spans: string[] = [];
  return {
    protect(value: string) {
      spans.push(value);
      return marker;
    },
    restore(text: string) {
      let index = 0;
      return text.replaceAll(marker, () => spans[index++] ?? marker);
    },
  };
}

const pairs = new Map([["「", "」"], ["『", "』"], ["“", "”"], ["‘", "’"], ['"', '"'], ["'", "'"]]);

// Ignore balanced code and escaped quotes. The two control markers must
// themselves round-trip if they occur in the input.
// eslint-disable-next-line no-control-regex
const quoteMarks = /`+[^`\0\u0001]*`+|~~~[^\0\u0001]*?~~~|\\[\\'"]|[\0\u0001「」『』“”‘’"']/gu;
const latinWord = /[\p{Script=Latin}\d]/u;

// Use the same boundaries in the scan and its lookahead. In particular,
// the quote after a bracket in 'yes' ('go') starts a new quotation.
function apostropheKind(text: string, index: number, mark: string) {
  const previous = text.charAt(index - 1);
  const next = text.charAt(index + 1);
  if (latinWord.test(previous) && latinWord.test(next)) return "word";
  // A Japanese name can carry an English possessive (東京's).
  if (/[\p{L}\p{N}\p{M}]/u.test(previous) && /^[sS](?:\s|[.,!?]|$)/u.test(text.slice(index + 1, index + 3))) return "word";
  // A second quote can open right after Japanese prose, regardless of
  // whether its first character is a Latin letter, a kana or a symbol.
  if (mark === "'" && (!previous || /[\s\p{Ps}\p{Pi}\p{Pd}]/u.test(previous) ||
    (!latinWord.test(previous) && /\S/u.test(next)))) return "open";
  return "close";
}

// A word-final apostrophe can be a possessive inside single quotes. If
// another close precedes the next opening, keep the ambiguous span private.
function hasLaterClose(raw: string, index: number, mark: string) {
  const rest = raw.slice(index + 1);
  for (const { 0: next, index: offset } of rest.matchAll(quoteMarks)) {
    if (next === "‘") return false;
    if (next !== mark) continue;
    const kind = apostropheKind(rest, offset, next);
    if (kind !== "word") return kind === "close";
  }
  return false;
}

// Only an unclosed quote shields the remaining prose.
function protectQuotedSpeech(raw: string, protect: (span: string) => string) {
  const closing: string[] = [];
  const parts: string[] = [];
  let from = 0;
  for (const { 0: mark, index } of raw.matchAll(quoteMarks)) {
    if (mark.length > 1) continue;
    // A possessive apostrophe within a different quotation cannot open
    // another quote. A matching closing quote still ends single quotes.
    if (mark === "'" || mark === "’") {
      const kind = apostropheKind(raw, index, mark);
      if (kind === "word") continue;
      const previous = raw.charAt(index - 1);
      if (kind === "close" && (latinWord.test(previous) || (closing.length && /[\p{L}\p{N}\p{M}]/u.test(previous))) &&
          (closing.at(-1) !== mark || (/[sS]/.test(previous) && /\s/u.test(raw.charAt(index + 1)) &&
            hasLaterClose(raw, index, mark)))) continue;
    }
    const end = pairs.get(mark);
    if (mark === closing.at(-1)) {
      closing.pop();
    } else if (end) {
      if (!closing.length) {
        parts.push(raw.slice(from, index));
        from = index;
      }
      closing.push(end);
    } else if (!closing.length && (mark === "\0" || mark === "\u0001")) {
      parts.push(raw.slice(from, index));
      from = index;
    } else continue;
    if (!closing.length) {
      parts.push(protect(raw.slice(from, index + 1)));
      from = index + 1;
    }
  }
  parts.push(closing.length ? protect(raw.slice(from)) : raw.slice(from));
  return parts.join("");
}

/** Only unprotected prose can be considered for removal or used as model context. */
export function prepareFillerText(raw: string, rules: DictationPreferences["replacements"]) {
  const quotes = placeholders("\0");
  const literals = placeholders("\u0001");
  const substitute = dictionary(rules);
  const masked = protectQuotedSpeech(raw, quotes.protect);
  let openCode = false;
  const text = transformLines(masked, false, (part) => {
    // Balanced inline code has already been separated from prose.
    if (openCode) return literals.protect(part);
    const opener = part.indexOf("`");
    if (opener < 0) return part;
    openCode = true;
    return part.slice(0, opener) + literals.protect(part.slice(opener));
  }, (value) => {
    // Two bare backticks may be the start of an unfinished inline fragment.
    if (value === "``") openCode = true;
    return literals.protect(value);
  });
  // Hide both sides of each dictionary rule before asking the model.
  // The transcript retains the original offsets. Apply the dictionary
  // only once, after removal can reunite a phrase such as "git um hub".
  return {
    text,
    review: hideDictionary(text, rules),
    substitute,
    restore: (value: string) => quotes.restore(literals.restore(substitute(value))),
  };
}

/** Local, conservative cleanup for dictated prose. Never invent sentence endings. */
export function formatDictation(text: string, preferences?: DictationPreferences, language?: string): string {
  const { cleanup, fillerModel, replacements } = normalizePreferences(preferences);
  if (fillerModel) {
    if (!replacements.length) return text;
    const prepared = prepareFillerText(text, replacements);
    return prepared.restore(prepared.text);
  }
  if (!cleanup && !replacements.length) return text;
  const quotes = placeholders("\0");
  const masked = text.replace(quoted, quotes.protect);
  const input = cleanup ? masked.replace(/\r\n?/g, "\n") : masked;
  const removeFillers = language === undefined || supportsFillerRemoval(language);
  return quotes.restore(transformLines(input, cleanup && ((part) => cleanProse(part, removeFillers)), dictionary(replacements)));
}

// Map cuts in the original transcript to the default formatter's actual
// output. The formatter only removes hesitations and changes whitespace.
// Mask the exact hesitations first, including any comma they consume, so
// repeated words and punctuation align without a text search.
export function dictationProjection(text: string, language: string) {
  const formatted = formatDictation(text, undefined, language);
  if (formatted === text) return;
  let source = text;
  if (supportsFillerRemoval(language)) {
    const quotes = placeholders("\0");
    const masked = text.replace(quoted, quotes.protect);
    source = quotes.restore(transformLines(masked, false, part => filterHesitations(part, "mask")));
  }
  const offsets = new Uint32Array(text.length + 1);
  let next = 0;
  for (let i = 0; i < source.length; i++) {
    const char = source.charAt(i);
    if (char === formatted[next] || (/\s/u.test(char) && /\s/u.test(formatted.charAt(next)))) next++;
    else if (!/\s/u.test(char)) return null;
    offsets[i + 1] = next;
  }
  // Unknown transformations must not authorize replacing older speech.
  return next === formatted.length ? { text: formatted, offsets } : null;
}
