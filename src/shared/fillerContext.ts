import { isSpeechDigit } from "./transcriptGaps.js";

// Local checks need room for counts such as "thirty-seven times".
// The model receives shorter, masked excerpts.
export const fillerContextLength = 32;

// Inspect a copy only. A comma may mark a pause anywhere in an expression
// such as "と、二、三回". Without a particle, "2回押す" is a new instruction.
function japaneseMention(next: string) {
  const compact = next.replace(/[、，, \t　]+/gu, "");
  const count = /^[とをがはも](?:もう|約|合計)?([^回度]+)[回度]/u.exec(compact)?.[1];
  if (count && [...count].every(c => c === "何" || c === "数" || isSpeechDigit(c))) return true;
  const reported = /^(?:って|と(?:い[ういっ]|言|呼|書|話|発音|答|述|聞))/u;
  const noun = /^(?:を|だけ(?!ど|れ)|とか(?!く)|だった|ばっ?かり|[はがので](?=[\p{Script=Han}\p{Script=Katakana}]))/u;
  return reported.test(compact) || noun.test(compact);
}

function englishMention(left: string, right: string, pause: boolean) {
  // "Um, once we finish" introduces a clause, unlike "I heard um twice".
  const count = /^(?:(?:at least|at most|about) )?(?:twice|thrice|(?:one|\p{Nd}+) time|[\p{L}\p{Nd}-]+ times)\b/iu;
  if (count.test(right) || (/^once\b/i.test(right) && (!pause || /^once(?:[.!?]|$)/i.test(right)))) return true;
  const name = /\b(?:word(?: (?:is|was))?|named|called|spell(?:ed)?|say|said|typed?|write|wrote|written|uttered|u[hm] (?:and|or))$/i;
  const determiner = /\b(?:an|each|every|only|single|(?:this|that|the|my|your) (?:first|last)|count(?:ed)? \w+)$/i;
  if (name.test(left) || determiner.test(left) ||
      /^(?:means?|stands for|sounds like|(?:and|or) u[hm])\b/i.test(right) ||
      (/\buse[ds]?$/i.test(left) && /^as\b/i.test(right))) return true;
  // "Um is a word" has no other subject. Compare "PNPM um is up to date"
  // and the inverted question "Um, is this OK?".
  return /(?:^|[.!?。！？])$/u.test(left) && /^(?:is|was)\b/i.test(right) &&
    !/^(?:is|was) (?:there|this|that|it|he|she|anyone)\b/i.test(right);
}

// Recognition can lose quotes. Exclude words being discussed from every
// deletion path, including mixed-language examples such as "um、と2回".
export function keepFiller(word: string, before: string, after: string, mode: "cleanup" | "review") {
  const next = after.replace(/^[、，, \t　]+/u, "");
  // A particle may refer to a whole series of examples.
  const tail = next.replace(/^(?:(?:えー(?:っ?と)?|ええと|えっと|あのー|[Uu][hm])[、，, \t　]+)+/u, "");
  const left = before.replace(/[ \t　]+/gu, " ").replace(/ $/u, "");
  const right = next.replace(/[ \t　]+/gu, " ");
  if (japaneseMention(tail) || englishMention(left, right, /^[,、，]/u.test(after))) return true;
  if (mode === "cleanup") return false;

  // Keep other possible units, nouns and reactions out of model review.
  if (/^[Uu]/.test(word)) {
    return /(?:\p{N}|\b(?:a|the|another|of|is|was))$/iu.test(left) ||
      /^(?:as|followed by)\b/i.test(right) ||
      (/^(?:is|was)\b/i.test(right) && !/[,，]$/u.test(left));
  }
  if (word === "えー" && /^[^。、，,.!?！？]*[!?！？]/u.test(next)) return true;
  if (word === "ええと" && /^(?:答|応|頷|うなず|言|い[いうっ]|返|書)/u.test(tail)) return true;
  return /^(?:とか|だけ)/u.test(tail);
}
