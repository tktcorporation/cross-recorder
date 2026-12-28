import { normalizePreferences, type DictationPreferences } from "./dictationPreferences.js";

// Only remove standalone hesitations. Words such as "like", "well", あの and
// その are meaningful too often to guess from a transcript alone.
const hesitation = /(^|[ \t　])(?:[Uu]m+|[Uu]h+|えー+と|えっと|えー+|あのー+)(?:[,、]|(?=[ \t　]|$))/gmu;
// Protect quotes before classifying code lines. Unclosed paired quotes shield
// the rest of the text instead of rescanning a long suffix for each opener.
const quoted = /\0|「[^」]*」?|『[^』]*』?|“[^”]*”?|‘[^’]*’?|"(?:\\.|[^"\\])*"|(?<!\w)'(?:\\.|[^'\\])*'(?!\w)/gu;
const literal = /(`+[^`]*`+|(?:\b[a-z]{2,16}:\/\/|www\.)\S+|\S{1,64}@\S+|(?<![\w.-])(?:[a-z0-9-]{1,63}\.){1,20}[a-z]{2,63}\b(?::\d{1,5})?(?:[/?#]\S*)?)/giu;

const unchanged = (text: string) => text;

function dictionary(rules: DictationPreferences["replacements"], protect = unchanged) {
  if (!rules.length) return unchanged;
  const entries = new Map(rules.map(({ from, to }) => [from, to]));
  // Match original phrases in one pass. Limit word boundaries to ASCII so
  // e.g. "API" matches "新APIを" but not "APIs" or "my_API".
  const alternatives = [...entries.keys()].sort((a, b) => b.length - a.length).map((phrase) => {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return (/^\w/.test(phrase) ? "(?<!\\w)" : "") + escaped + (/\w$/.test(phrase) ? "(?!\\w)" : "");
  });
  const pattern = new RegExp(alternatives.join("|"), "gu");
  return (text: string) => text.replace(pattern, (match) => protect(entries.get(match) ?? match));
}

function cleanProse(text: string): string {
  return text
    .replace(hesitation, "$1")
    .replace(/[ \t　]+/gu, " ")
    .replace(/ +([、。，！？,]|[.!?](?![\w./]))/gu, "$1")
    .replace(/([、。！？]) +(?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])/gu, "$1")
    .replace(/(?<=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]) (は|が|を|に|へ|で|と|も|の|から|まで) (?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])/gu, "$1");
}

function transformLines(
  input: string, cleanup: boolean, substitute: (text: string) => string, protect = unchanged,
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
      .map((part, index) => index % 2 ? protect(part) : substitute(cleanup ? cleanProse(part) : part))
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

// Stop at ambiguous nested delimiters, contractions in curly quotes or
// unmatched straight quotes. A first closer may still be inside the quote.
const ambiguousQuote = /(?:「[^」]*「|『[^』]*『|“[^”]*“|‘[^’]*(?:‘|’(?=\p{L})))[\s\S]*/u;
const reviewQuoted = new RegExp([
  ambiguousQuote.source, quoted.source, String.raw`\u0001|(?:"|(?<!\w)')[\s\S]*`,
].join("|"), "gu");

/** Only unprotected prose can be considered for removal or used as model context. */
export function prepareFillerText(raw: string, rules: DictationPreferences["replacements"]) {
  const quotes = placeholders("\0");
  const literals = placeholders("\u0001");
  const substitute = dictionary(rules, literals.protect);
  const masked = raw.replace(reviewQuoted, quotes.protect);
  let openCode = false;
  const text = transformLines(masked, false, (part) => {
    // Balanced inline code has already been separated from prose.
    if (openCode) return literals.protect(part);
    const opener = part.indexOf("`");
    if (opener < 0) return substitute(part);
    openCode = true;
    return substitute(part.slice(0, opener)) + literals.protect(part.slice(opener));
  }, (value) => {
    // Two bare backticks may be the start of an unfinished inline fragment.
    if (value === "``") openCode = true;
    return literals.protect(value);
  });
  // Hide preferred spellings that were already correct. Keep offsets aligned
  // with the source after applying the explicit dictionary exactly once.
  const hideSpellings = dictionary(rules.map(({ to }) => ({ from: to, to })), (term) => "\0".repeat(term.length));
  return {
    text,
    review: hideSpellings(text),
    restore: (value: string) => quotes.restore(literals.restore(value)),
  };
}

/** Local, conservative cleanup for dictated prose. Never invent sentence endings. */
export function formatDictation(text: string, preferences?: DictationPreferences): string {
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
  return quotes.restore(transformLines(input, cleanup, dictionary(replacements)));
}
