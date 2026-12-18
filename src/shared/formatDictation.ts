// Only remove standalone hesitations. Words such as "like", "well", あの and
// その are meaningful too often to guess from a transcript alone.
const hesitation = /(^|[ \t　])(?:[Uu]m+|[Uu]h+|えー+と|えっと|えー+|あのー+)(?:[,、]|(?=[ \t　]|$))/gu;
const literal = /(`[^`]*`|(?:\b[a-z]{2,16}:\/\/|www\.)\S+|\S{1,64}@\S+|「[^」]*」|“[^”]*”|"[^"]*")/giu;

function cleanProse(text: string): string {
  return text
    .replace(hesitation, "$1")
    .replace(/[ \t　]+/gu, " ")
    .replace(/ +([、。，！？,]|[.!?](?![\w./]))/gu, "$1")
    .replace(/([、。！？]) +(?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])/gu, "$1")
    .replace(/(?<=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]) (は|が|を|に|へ|で|と|も|の|から|まで) (?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])/gu, "$1");
}

/** Local, conservative cleanup for dictated prose. Never invent sentence endings. */
export function formatDictation(text: string): string {
  let fence: string | undefined;
  return text.replace(/\r\n?/g, "\n").split("\n").map((line) => {
    const marker = line.match(/^\s*(```|~~~)/)?.[1];
    if (fence) {
      if (marker === fence) fence = undefined;
      return line;
    }
    if (marker) {
      fence = marker;
      return line;
    }
    if (!line.trim()) return "";
    // Preserve indentation and spacing in likely code or shell input.
    if (/^(?: {4}|\t)|^\s*(?:[$#]|\/\/|(?:const|let|def|class|function|import|return)\s)|=>|[{};]|^\s*[\w.]+\s*=/.test(line)) return line;
    return line.split(literal)
      .map((part, index) => index % 2 ? part : cleanProse(part))
      .join("").trim();
  }).join("\n").replace(/^\n+|\n+$/g, "");
}
