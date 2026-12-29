import { isSpeechDigit } from "./transcriptGaps.js";

// Bound local checks per match. Eight model excerpts of 14 + up to 4 + 14
// UTF-16 units still fit in 256 units.
export const fillerContextLength = 14;

// Recognizers can omit quotation marks around an example. Keep explicit
// mentions in both paths. Model review also excludes ambiguous nouns and reactions.
export function keepFiller(word: string, before: string, after: string, mode: "cleanup" | "review") {
  const next = after.replace(/^[、，, \t　]+/u, "");
  if (/^[Uu]/.test(word)) {
    const named = /\b(?:word|named|called|spell|say|said|type|write|u[hm][ \t　]+(?:and|or))[ \t　]*$/iu;
    // A pause before "once we finish" is still an ordinary hesitation.
    const counted = /^[ \t　]+(?:once|twice|thrice|(?:\p{Nd}+|one|two|three|four|five|six|seven|eight|nine|ten|many|several)[ \t　]+times?)\b/iu;
    if (named.test(before) || counted.test(after) || /^(?:and|or)[ \t　]+u[hm]\b/i.test(next)) return true;
    if (mode === "cleanup") return false;
    const noun = /\b(?:an?|the|only|each|every|another|of|is|was)[ 　]+$/i;
    return /\p{N}[ 　]*$/u.test(before) || noun.test(before) ||
      /^(?:as|means?|stands for|sounds like|followed by)\b/i.test(next) ||
      (/^(?:is|was)\b/i.test(next) && !/[,，][ 　]*$/u.test(before));
  }

  // A particle may refer to a series of examples, not just the last one.
  const tail = next.replace(/^(?:(?:えー(?:っ?と)?|ええと|えっと|あのー)[、，, 　]+)+/u, "");
  const reported = /^(?:って|と[ \t　]*(?:い[ういっ]|言|呼|書|話|発音|答|述))/u;
  if (reported.test(tail) || tail.startsWith("の回数")) return true;
  const count = /^[とを][ \t　]*([^\s回度]+)[ \t　]*[回度]/u.exec(tail)?.[1];
  if (count && [...count].every(c => c === "何" || c === "数" || isSpeechDigit(c))) return true;
  if (mode === "cleanup") return false;
  if (word === "えー" && /^[^。、，,.!?！？]*[!?！？]/u.test(next)) return true;
  // ええ can be a quoted affirmative before the particle と.
  if (word === "ええと" && /^(?:答|応|頷|うなず|言|い[いうっ]|返|書)/u.test(tail)) return true;
  return /^(?:とか|だけ|だった|を|[はがので](?=[\p{Script=Han}\p{Script=Katakana}]))/u.test(tail);
}
