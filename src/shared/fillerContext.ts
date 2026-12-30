import { isSpeechDigit } from "./transcriptGaps.js";

// Local checks need room for counts such as "thirty-seven times".
// The model receives shorter, masked excerpts.
export const fillerContextLength = 32;

// Inspect a copy only. The speech recognizer may return ２回, 二かい
// or ニカイ. Look for a number paired with its counter, not a digit
// somewhere else in the sentence.
const japaneseWords = new Intl.Segmenter("ja", { granularity: "word" });
const countReading = /(?:0|い[ちっ]|に|さん|よん|し|ご|ろ[くっ]|なな|しち|は[ちっ]|きゅう|く|じゅ[うっ]|じっ|ひゃ[くっ]|せん|まん|なん|すう)+(?:回|かい|度|ど)/u;
const utteranceReport = /^(?:も|だけ)?(?:[言い](?:った|いました|ってい?(?:た|ました))|発音し(?:た|ました)|(?:呟|つぶや)(?:いた|きました))/u;

function japaneseMention(next: string) {
  const clause = next.split(/[。.!?！？\r\n\0]/u, 1)[0] ?? "";
  const compact = clause.replace(/[、，, \t　]+/gu, "");
  const reported = /^(?:って|と(?:い[ういっ]|言|呼|書|話|発音|答|述|聞))/u;
  const noun = /^(?:を|だけ(?!ど|れ)|とか(?!く)|だった|ばっ?かり|[はがの](?=[\p{Script=Han}\p{Script=Katakana}]))/u;
  if (reported.test(compact) || noun.test(compact)) return true;
  // で、次… starts a new phrase. Respect the original separator.
  if (/^で[\p{Script=Han}\p{Script=Katakana}]/u.test(clause)) return true;

  const reading = compact.normalize("NFKC")
    .replace(/[ァ-ヶ]/gu, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const normalized = [...reading].map(c => c === "何" || c === "数" || isSpeechDigit(c) ? "0" : c).join("");
  const count = countReading.exec(normalized);
  if (!count) return false;
  // Recognition can omit と. Require a direct count and a report of speech
  // so that instructions such as 2回言い直して still lose the hesitation.
  if (count.index === 0) return utteranceReport.test(normalized.slice(count[0].length));
  if (!/^[とがはも]/u.test(clause)) return false;
  // Don't join "も、ろっかい" into a different word. For a count with a
  // modifier, distinguish a particle from とりあえず or もう.
  return count.index === 1 || japaneseWords.segment(clause).containing(0)?.segment.length === 1;
}

// For a compound such as "twenty-one" the final number word is enough.
// A quantity alone need not refer to the filler ("just one uh, small correction").
const quantities = new Set([
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
  "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred", "thousand",
  "million", "several", "many",
]);

function isQuantity(word: string) {
  const unit = word.split("-").at(-1)?.toLowerCase() ?? "";
  return quantities.has(unit) || /^\p{Nd}+$/u.test(unit);
}

function englishMention(before: string, right: string, pause: boolean) {
  // Unlike Japanese, this side of the match separates words with spaces.
  const left = before.replace(/[、，, ]+/gu, " ").trimEnd();
  const name = /\b(?:word(?: (?:is|was))?|named|called|spell(?:ed)?|say|said|typed?|write|wrote|written|uttered|count(?:ed|ing)?|u[hm] (?:and|or))$/iu;
  const reporting = /\b(?:hear|heard|hearing|repeat\w*|mention\w*|record\w*|us(?:e[ds]?|ing)|u[hm],? (?:then|and|or))$/i;
  const possessive = /\b(?:my|your|his|her|our|their)$/i;
  const determiner = /\b(?:an|each|every)$/i;
  if (name.test(left) || determiner.test(left) ||
      /^(?:means?|stands for|sounds like|(?:and|or) u[hm])\b/i.test(right) ||
      (/\buse[ds]?$/i.test(left) && /^as\b/i.test(right))) return true;

  const clause = right.split(/[.!?。！？\r\n\0]/u, 1)[0] ?? "";
  const count = /\b(?:once|twice|thrice|(?:one|\p{Nd}+) time|[\p{L}\p{Nd}-]+ times)\b/iu.exec(clause);
  // In "heard uh at least twice" the count refers to uh. In "heard uh
  // my name twice" it refers to a different object.
  const beforeCount = count && clause.slice(0, count.index).toLowerCase()
    .replace(/^(?:at (?:least|most)|exactly|only|just|about) /u, "").trim();
  const directCount = beforeCount !== null &&
    (!beforeCount || beforeCount === "a" || beforeCount.split(" ").every(word => quantities.has(word)));
  if (directCount && reporting.test(left)) return true;

  // The quantity can determine the cited noun ("heard one um and one
  // uh"), without a frequency adverb after it. Allow a pause opening the
  // next phrase when there is no evidence of a quotation.
  const lastWord = /(?:^| )([\p{L}\p{Nd}-]+)$/u;
  const article = /\b(?:a|this|that|the)$/i;
  const limited = /^(?:only|single|first|last|final)$/i;
  const nounEnd = /^(?:$|[.!?。！？]|(?:in|and|or|then|from|on|before|after)\b)/iu.test(right);
  const last = lastWord.exec(left);
  const quantified = isQuantity(last?.[1] ?? "");
  if (last?.[1] && limited.test(last[1])) {
    const prefix = left.slice(0, last.index);
    if (possessive.test(prefix) || article.test(prefix)) return true;
  }

  // Look back to the nearest reporting verb. "Only my last" can modify
  // uh itself, while "my name" supplies the object in "heard my name uh twice".
  let prefix = left;
  let onlyModifiers = true;
  for (let part = last; part?.[1]; part = lastWord.exec(prefix)) {
    const word = part[1];
    prefix = prefix.slice(0, part.index);
    onlyModifiers &&= isQuantity(word) || possessive.test(word) || article.test(word) ||
      determiner.test(word) || limited.test(word) || /^(?:just|another)$/i.test(word);
    if (!name.test(prefix) && !reporting.test(prefix)) continue;
    if (directCount) return onlyModifiers;
    if (onlyModifiers && (quantified || nounEnd)) return true;
    break;
  }
  if (quantified && (nounEnd || directCount)) return true;

  if (count) {
    // A pause before a frequency or "once we finish" can start a new
    // clause. With a reporting verb, allow modifiers before the count.
    const rest = clause.slice(count.index + count[0].length);
    if (!pause && count.index === 0 && /^(?:$|[,、，]| in\b)/iu.test(rest)) return true;
  }

  // A cited subject has no other subject. Compare "Um is a word",
  // "PNPM um is up to date" and "Um, is the shop open?".
  const countedPredicate = count && /^(?:appear(?:s|ed)?|occur(?:s|red)?|(?:has|had) been)\b/i.test(right);
  if (!countedPredicate && !/^(?:is|was)\b/i.test(right)) return false;
  if (possessive.test(left) || /\b(?:one|a|the|1)$/i.test(left)) return true;
  return /(?:^|[.!?。！？])$/u.test(left) &&
    !/^(?:is|was) (?:there|this|that|it|he|she|anyone)\b/i.test(right) &&
    !/^[^.!?。！？]*[?？]/u.test(right);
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
    return /(?:\p{N}|\b(?:a|the|only|another|of|is|was))$/iu.test(left) ||
      /^(?:as|followed by)\b/i.test(right) ||
      (/^(?:is|was)\b/i.test(right) && !/[,，]$/u.test(left));
  }
  if (word === "えー" && /^[^。、，,.!?！？]*[!?！？]/u.test(next)) return true;
  if (word === "ええと" && /^(?:答|応|頷|うなず|言|い[いうっ]|返|書)/u.test(tail)) return true;
  return /^(?:とか|だけ)/u.test(tail);
}
