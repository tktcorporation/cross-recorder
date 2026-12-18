import { normalizePreferences, type DictationPreferences } from "./dictationPreferences.js";

// Only remove standalone hesitations. Words such as "like", "well", あの and
// その are meaningful too often to guess from a transcript alone.
const hesitation = /(^|[ \t　])(?:[Uu]m+|[Uu]h+|えー+と|えっと|えー+|あのー+)(?:[,、]|(?=[ \t　]|$))/gmu;
// Protect quotes before classifying code lines. Unclosed paired quotes shield
// the rest of the text instead of rescanning a long suffix for each opener.
const quoted = /\0|「[^」]*」?|『[^』]*』?|“[^”]*”?|‘[^’]*’?|"(?:\\.|[^"\\])*"|(?<!\w)'(?:\\.|[^'\\])*'(?!\w)/gu;
const literal = /(`+[^`]*`+|(?:\b[a-z]{2,16}:\/\/|www\.)\S+|\S{1,64}@\S+|(?<![\w.-])(?:[a-z0-9-]{1,63}\.){1,20}[a-z]{2,63}\b(?::\d{1,5})?(?:[/?#]\S*)?)/giu;

function dictionary(rules: DictationPreferences["replacements"]) {
  if (!rules.length) return (text: string) => text;
  const entries = new Map(rules.map(({ from, to }) => [from, to]));
  // Match original phrases in one pass. Limit word boundaries to ASCII so
  // e.g. "API" matches "新APIを" but not "APIs" or "my_API".
  const alternatives = [...entries.keys()].sort((a, b) => b.length - a.length).map((phrase) => {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return (/^\w/.test(phrase) ? "(?<!\\w)" : "") + escaped + (/\w$/.test(phrase) ? "(?!\\w)" : "");
  });
  const pattern = new RegExp(alternatives.join("|"), "gu");
  return (text: string) => text.replace(pattern, (match) => entries.get(match) ?? match);
}

function cleanProse(text: string): string {
  return text
    .replace(hesitation, "$1")
    .replace(/[ \t　]+/gu, " ")
    .replace(/ +([、。，！？,]|[.!?](?![\w./]))/gu, "$1")
    .replace(/([、。！？]) +(?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])/gu, "$1")
    .replace(/(?<=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]) (は|が|を|に|へ|で|と|も|の|から|まで) (?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])/gu, "$1");
}

/** Local, conservative cleanup for dictated prose. Never invent sentence endings. */
export function formatDictation(text: string, preferences?: DictationPreferences): string {
  const { cleanup, replacements } = normalizePreferences(preferences);
  if (!cleanup && !replacements.length) return text;
  const substitute = dictionary(replacements);
  // The dictionary forbids control characters. Mask even pre-existing NULs
  // so one placeholder always corresponds to one untouched span.
  const spans: string[] = [];
  const masked = text.replace(quoted, (quote) => {
    spans.push(quote);
    return "\0";
  });
  const input = cleanup ? masked.replace(/\r\n?/g, "\n") : masked;
  let fence: string | undefined;
  const formatted = input.replace(/[^\r\n]+/g, (line) => {
    const marker = line.match(/^\s*(```|~~~)/)?.[1];
    if (fence || marker) {
      if (marker && (!fence || fence === marker)) fence = fence ? undefined : marker;
      return line;
    }
    if (!line.trim()) return cleanup ? "" : line;
    // Preserve indentation and spacing in likely code or shell input.
    if (/^(?: {4}|\t)|^\s*(?:[$#]|\/\/|(?:const|let|def|class|function|import|return)\s)|=>|[{};]|^\s*[\w.]+\s*=/.test(line)) return line;
    const result = line.split(literal)
      .map((part, index) => index % 2 ? part : substitute(cleanup ? cleanProse(part) : part))
      .join("");
    return cleanup ? result.trim() : result;
  });
  const result = cleanup ? formatted.replace(/^\n+|\n+$/g, "") : formatted;
  let index = 0;
  return result.replace(/\0/g, () => spans[index++] ?? "\0");
}
