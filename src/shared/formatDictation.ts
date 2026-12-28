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

const pairs = new Map([["「", "」"], ["『", "』"], ["“", "”"], ["‘", "’"], ['"', '"'], ["'", "'"]]);

// Scan once so a nested quote or contraction can't expose the rest of a
// quotation. Only an unclosed quote shields the remaining prose.
function protectQuotedSpeech(raw: string, protect: (span: string) => string) {
  const closing: string[] = [];
  const parts: string[] = [];
  let from = 0;
  // Skip balanced code when scanning for quote marks. The two control
  // markers must themselves round-trip if they occur in the input.
  // eslint-disable-next-line no-control-regex
  for (const { 0: mark, index } of raw.matchAll(/`+[^`\0\u0001]*`+|~~~[^\0\u0001]*?~~~|\\[\\'"]|[\0\u0001「」『』“”‘’"']/gu)) {
    if (mark.length > 1) continue;
    // A possessive apostrophe within a different quotation cannot open
    // another quote. A matching closing quote still ends single quotes.
    if (mark === "'" || mark === "’") {
      const previous = raw.charAt(index - 1);
      const inside = closing.length && /[\p{L}\p{N}\p{M}]/u.test(previous);
      if ((inside || /[\p{Script=Latin}\d]/u.test(previous)) &&
          (closing.at(-1) !== mark || /[\p{Script=Latin}\d]/u.test(raw.charAt(index + 1)))) continue;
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
  const hide = (term: string) => "\0".repeat(term.length);
  const mask = dictionary(rules.flatMap(({ from, to }) => [
    { from, to: from }, { from: to, to },
  ]), hide);
  return {
    text,
    review: mask(text),
    substitute,
    restore: (value: string) => quotes.restore(literals.restore(substitute(value))),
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
