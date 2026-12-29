import { isSpeechDigit } from "./transcriptGaps.js";

// Local inspection also needs room for multi-word counts such as
// "thirty-seven times". The model receives shorter, masked excerpts.
export const fillerContextLength = 32;

// A count needs a grammatical link to the word. A pause before "2回押す"
// or "once we finish" is an ordinary hesitation.
function counted(after: string, tail: string) {
  const count = /^[とをがはも][ \t　]*(?:もう|約|合計)?[ \t　]*([^\s回度]+)[ \t　]*[回度]/u.exec(tail)?.[1];
  if (count && [...count].every(c => c === "何" || c === "数" || isSpeechDigit(c))) return true;
  return /^[ \t　]+(?:once|twice|thrice|(?:one|\p{Nd}+)[ \t　]+time|[\p{L}\p{Nd}-]+[ \t　]+times)\b/iu.test(after);
}

// Recognizers can omit quotation marks. A word can be cited in a different
// language, so inspect the context before choosing word-specific safeguards.
export function keepFiller(word: string, before: string, after: string, mode: "cleanup" | "review") {
  const next = after.replace(/^[、，, \t　]+/u, "");
  // A particle can refer to the whole list of examples.
  const tail = next.replace(/^(?:(?:えー(?:っ?と)?|ええと|えっと|あのー|[Uu][hm])[、，, 　]+)+/u, "");
  if (counted(after, tail)) return true;
  const reported = /^(?:って|と[ \t　]*(?:い[ういっ]|言|呼|書|話|発音|答|述))/u;
  const object = /^(?:を|だけ(?!ど|れ)|とか(?!く)|だった|[はがの](?=[\p{Script=Han}\p{Script=Katakana}]))/u;
  if (reported.test(tail) || object.test(tail)) return true;
  if (/\b(?:word|named|called|spell|say|said|type|write|wrote|each|every|u[hm][ \t　]+(?:and|or))[ \t　]*$/iu.test(before) ||
      /^(?:means?|stands for|sounds like|(?:and|or)[ \t　]+u[hm])\b/i.test(next) ||
      (/\b(?:an?|the)[ 　]+$/i.test(before) && /^(?:is|was)\b/i.test(next))) return true;
  if (mode === "cleanup") return false;

  // Keep likely nouns, units and short reactions out of model review too.
  if (/^[Uu]/.test(word)) {
    return /(?:\p{N}|\b(?:an?|the|only|another|of|is|was))[ 　]*$/iu.test(before) ||
      /^(?:as|followed by)\b/i.test(next) ||
      (/^(?:is|was)\b/i.test(next) && !/[,，][ 　]*$/u.test(before));
  }
  if (word === "えー" && /^[^。、，,.!?！？]*[!?！？]/u.test(next)) return true;
  // ええ can be a quoted affirmative before the particle と.
  if (word === "ええと" && /^(?:答|応|頷|うなず|言|い[いうっ]|返|書)/u.test(tail)) return true;
  return /^(?:とか|だけ|で(?=[\p{Script=Han}\p{Script=Katakana}]))/u.test(tail);
}
