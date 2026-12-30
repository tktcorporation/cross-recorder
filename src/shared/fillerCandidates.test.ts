import { describe, expect, it } from "vitest";
import { defaultPreferences, type DictationPreferences } from "./dictationPreferences.js";
import { planFillerRemoval } from "./fillerCandidates.js";
import { formatDictation } from "./formatDictation.js";

const preferences: DictationPreferences = { ...defaultPreferences, fillerModel: "apple" };

describe("planFillerRemoval", () => {
  it("skips review without opt-in and when there is nothing to choose", () => {
    expect(planFillerRemoval("Um, keep this", defaultPreferences)).toBeNull();
    expect(planFillerRemoval("Um, keep this", { ...preferences, cleanup: false })).toBeNull();
    expect(planFillerRemoval("", preferences)).toBeNull();
    expect(planFillerRemoval("Thanks for coming.", preferences)).toBeNull();
  });

  it("removes only selected tokens, each with one adjacent separator, in source order", () => {
    const raw = "  Um,  hello  uh world !\r\nえー、今日は、えっと、晴れ。あのー、明日は？\r\n";
    const plan = planFillerRemoval(raw, { ...preferences, fillerModel: "ollama" });
    expect(plan?.candidates.map(({ id, word }) => [id, word])).toEqual([
      [1, "Um"], [2, "uh"], [3, "えー"], [4, "えっと"], [5, "あのー"],
    ]);
    expect(plan?.apply([5, 2, 4])).toBe("  Um,  hello  world !\r\nえー、今日は、晴れ。明日は？\r\n");
    expect(plan?.apply([1, 2, 3, 4, 5])).toBe("  hello  world !\r\n今日は、晴れ。明日は？\r\n");
    expect(plan?.apply([])).toBe(raw);
  });

  it.each([
    "予算は15,えっと、000円", "予算は１５，えー、０００円", "予算は15,えっと、えー、000円", "Budget 15,um,000",
  ])("keeps the original amount if the selected removals would join digits in %s", raw => {
    const plan = planFillerRemoval(raw, preferences);
    expect(plan?.apply(plan.candidates.map(c => c.id))).toBe(raw);
  });

  it("checks number boundaries after applying the user's dictionary", () => {
    const rules = { ...preferences, replacements: [{ from: "金額", to: "15" }] };
    const plan = planFillerRemoval("金額,えっと、000円", rules);
    expect(plan?.apply([1])).toBe("15,えっと、000円");
    expect(planFillerRemoval("えっと、金額,000円", rules)?.apply([1])).toBe("15,000円");
  });

  it("does not expose dictionary phrases or remove fillers in their replacements", () => {
    const rules = { ...preferences, replacements: [
      { from: "um tools", to: "UM Tools" }, { from: "声", to: "uh voice" },
    ] };
    const plan = planFillerRemoval("um tools uh 声", rules);
    expect(plan?.candidates).toEqual([{ id: 1, before: " ", word: "uh", after: " " }]);
    expect(plan?.apply([1])).toBe("UM Tools uh voice");
    expect(plan?.apply([2])).toBe("UM Tools uh uh voice");
  });

  it("protects a preferred spelling already present in the transcript", () => {
    const rules = { ...preferences, replacements: [{ from: "the product", to: "um tools" }] };
    const plan = planFillerRemoval("um tools uh the product", rules);
    expect(plan?.candidates).toEqual([{ id: 1, before: " ", word: "uh", after: " " }]);
    expect(plan?.apply([1])).toBe("um tools um tools");
  });

  it.each([
    [{ from: "NY", to: "New York" }, { from: "York um", to: "York UM" }, "New York UM"],
    [{ from: "New York", to: "NY" }, { from: "YUM", to: "York um" }, "NY um"],
    [{ from: "NY", to: "New York" }, { from: "YUM", to: "York um" }, "New York um"],
  ] as const)("protects overlapping dictionary phrases %j and %j", (first, second, expected) => {
    const rules = { ...preferences, replacements: [first, second] };
    const plan = planFillerRemoval("New York um campus. Uh, go.", rules);
    expect(plan?.candidates).toEqual([{ id: 1, word: "Uh", before: " campus. ", after: ", go." }]);
    expect(plan?.apply([1])).toBe(expected + " campus. go.");
  });

  it("applies the longest dictionary match once, after removing intervening hesitations", () => {
    const rules = { ...preferences, replacements: [
      { from: "git hub", to: "GitHub" }, { from: "git", to: "Git" }, { from: "GitHub", to: "twice" },
    ] };
    const plan = planFillerRemoval("open git um hub and git hub", rules);
    expect(plan?.apply([1])).toBe("open GitHub and GitHub");
    expect(plan?.apply([])).toBe("open Git um hub and GitHub");
  });

  it.each(["five", "5"])("checks units next to private dictionary text locally for %s", (value) => {
    const rules = { ...preferences, replacements: [{ from: "five", to: "5" }] };
    expect(planFillerRemoval(value + " um wide", rules)).toBeNull();
    const plan = planFillerRemoval("Um, " + value + " um wide", rules);
    expect(plan?.candidates).toEqual([{ id: 1, before: "", word: "Um", after: ", " }]);
    expect(plan?.apply([1])).toBe("5 um wide");
  });

  it("keeps dictionary words out of excerpts without losing lexical context", () => {
    const rules = { ...preferences, replacements: [{ from: "instruction", to: "type" }] };
    const raw = "\u0002instruction um here. えー、はい。";
    const plan = planFillerRemoval(raw, rules);
    expect(plan?.candidates.map((candidate) => candidate.word)).toEqual(["えー"]);
    expect(plan?.candidates[0]?.before).toBe(" um here. ");
    expect(plan?.apply([1])).toBe("\u0002type um here. はい。");
  });

  it.each([
    "‘I’m ready um git hub’", "'I'm ready um git hub'", "「合図は「開始」、えー、git hub」",
    '"the dogs\' names"', "「both teams' um git hub」", "“My friends' git hub”",
    "“東京's weather”", "`\"`", "`git hub ' um`", "「東京's git hub」",
    "‘The teachers’ notes, um, are on git hub’", "'The teachers' notes, um, are on git hub'",
    "‘both teams’ um git hub page’", "'The teachers' notes weren't on git hub, um, either'",
    "‘both teams’ ‘other teams’", "'two teams' and 'other teams'",
    "'yes' ('please um, git hub')", "'yes' — 'please um, git hub'", "'yes' ['please um, git hub']",
    "'yes'—'please um, git hub'", "'yes' 彼は'uh git hub'と書いた。",
    "'yes' 彼は'今日は、えっと、git hub'と書いた。", "'yes' 彼は'えー、git hub'と書いた。",
    "'yes' 他说'你好 um git hub'。", "'yes' 次に'🎙 えー、git hub'と記録した。",
    "『外側「えー、秘密」git hub』", "“Outer “um” git hub”", "「えー、‘I’m ready’ git hub」",
  ])("resumes the dictionary after balanced quotes in %s", (quote) => {
    const rules = { ...preferences, replacements: [{ from: "git hub", to: "GitHub" }] };
    const raw = "She said " + quote + " on git hub.";
    expect(formatDictation(raw, rules)).toBe("She said " + quote + " on GitHub.");
    const plan = planFillerRemoval(raw + " Um, go.", rules);
    expect(plan?.candidates).toHaveLength(1);
    expect(plan?.apply([1])).toBe("She said " + quote + " on GitHub. go.");
  });

  it("resumes edits between independent single quotes ending in s", () => {
    const raw = "'teams' um git hub ‘notes’ uh git hub ‘teams’";
    const rules = { ...preferences, replacements: [{ from: "git hub", to: "GitHub" }] };
    expect(planFillerRemoval(raw, rules)?.apply([1, 2])).toBe("'teams' GitHub ‘notes’ GitHub ‘teams’");
  });

  it("distinguishes a mixed-language possessive from a following quotation", () => {
    const rules = { ...preferences, replacements: [{ from: "git hub", to: "GitHub" }] };
    const raw = "東京's git hub page. 彼は'uh git hub'と書いた。 Um, go.";
    expect(formatDictation(raw, rules)).toBe("東京's GitHub page. 彼は'uh git hub'と書いた。 Um, go.");
    expect(planFillerRemoval(raw, rules)?.apply([1])).toBe("東京's GitHub page. 彼は'uh git hub'と書いた。 go.");
  });

  it("also considers the spoken spelling ええと, without rewriting text after it", () => {
    const plan = planFillerRemoval("ええと、pnpm は、ええと 日本語でも使えます。", preferences);
    expect(plan?.candidates.map((choice) => choice.word)).toEqual(["ええと", "ええと"]);
    expect(plan?.apply([1, 2])).toBe("pnpm は、日本語でも使えます。");
  });

  it("round-trips literal controls within inline samples before a quote", () => {
    const raw = "Um, `x\0` 「ok」 done";
    expect(planFillerRemoval(raw, preferences)?.apply([1])).toBe(raw.slice(4));
  });

  it("keeps private source ranges independent of the returned candidate objects", () => {
    const plan = planFillerRemoval("Um, hello uh", preferences);
    plan?.candidates.splice(0, 2, { id: 99, before: "", word: "insert this", after: "" });
    expect(plan?.apply([99])).toBe("Um, hello uh");
    expect(plan?.apply([2, 1])).toBe("hello");
  });

  it("preserves the entire source with the dictionary when any selected ID is invalid", () => {
    const raw = "Um,  hello uh voice !";
    const rules = { ...preferences, replacements: [{ from: "voice", to: "speech" }] };
    const plan = planFillerRemoval(raw, rules);
    for (const invalid of [null, "hello", { ids: [1] }, [1, "2"], [1, 1], [1, 3], [1, 1.5], [1, 0],
      [1, -1], [1, NaN], [1, true], [1, {}], [1, undefined], [1].concat(Array(1))]) {
      expect(plan?.apply(invalid)).toBe(formatDictation(raw, rules));
    }
  });

  it("does not erase an utterance containing only fillers", () => {
    const raw = "Um, uh, えっと、";
    const plan = planFillerRemoval(raw, preferences);
    expect(plan?.apply(plan.candidates.map(({ id }) => id)) ?? raw).toBe(raw);
  });

  it.each([
    "あの、その、はい、ええ、うん、そう、まあ、あの本、その場所",
    "UM UH UHF Umbra E.U. uh-oh uh_1 5 um wide um.txt えーとても あのーさん",
    "「えー、秘密」『あのー、秘密』 “Um, private” ‘uh confidential’",
    "「合図は「開始」、えー、秘密」", "「合図は「開始」、えー、秘密", "‘I’m uh ready’",
    "\"Um, n\" 'uh m' \"Um, unfinished\nえっと、まだ",
    "「えー、秘密\nえっと、まだ", "'uh unfinished\nUm, unfinished", "`um  =  3`",
    "`unfinished\nUm, private", "``unfinished\nえー、秘密",
    "const note = \"um okay\";\n    uh code\n```sh\nUm, code\n```\n~~~\nえっと、非公開\n~~~",
    "um.example.com/a,uh,secret um@example.org https://example.org/えっと、秘密",
  ])("keeps ambiguous and protected content out of review in %s", (raw) => {
    expect(planFillerRemoval(raw, preferences)).toBeNull();
  });

  it.each([
    "えっと、2回言いました。", "あのー、二度言った。", "えーと、１２回いいました。",
    "Um、にかい言っていました。", "えー、ハッカイ発音しました。", "えっと、何度もつぶやいた。",
    "えーと、二、三回、言いました。",
    "えっと、と2かい言いました。", "えーと、と、にかい言った。", "えっと、と、さんど繰り返した。", "えっと、とニカイ言いました。",
    "えっと、とちょうど2回言いました。", "えっと、と何ども言った。", "えっと、とにど書いた。",
    "I counted one um and one uh in the recording.", "I heard one um in the recording.",
    "I heard two um in this clip.", "She counted one um and two uh in the recording.",
    "We noticed two um, then two uh in the recording.",
    "She repeated one uh twice.", "I heard one um, then one uh.", "I counted 1 um and 1 uh.",
    "えっと、と計2回言いました。", "えっと、とたったの一回言いました。", "えっと、と約二〜三度繰り返した。",
    "I heard uh at least once.", "I heard um exactly twice.", "Count um in this recording.",
    "One uh is enough for the demo.", "The final um marks the edit point.",
    "Um occurs twice.", "Uh was heard twice.", "Um has been used twice.",
    "My um occurs twice.", "My um was counted twice.",
    "I noticed Um twice in the captions.", "Zorimi uh 2 times",
    "Um is counted twice.", "えっと、と、2回言いました。", "えーと、と二、三回つぶやいた。",
    "えー、と ２，３ 回言いました。", "I heard uh, twice.", "I heard uh, three times.",
    "I heard uh at least twice.", "The first word was um in this line.", "I typed uh into the search box.",
    "We heard an um before she spoke.", "They marked a single uh in red.", "Count one um and two pauses.",
    "あのー と聞こえたんだけど、違う？", "えっと、ばかりと言ってしまう。",
    "えっと、が2回出てきます。", "えっと、は2回、あのー、は3回です。", "um、と2回言いました。",
    "えっと、ともう一度だけ言って。", "えー、が口癖だ。", "えっと、だけが抜けています。",
    "えっと、を二つ消します。", "えー、とかの言葉を数える。", "あのー、という語を残す。",
    "Count every um in the recording.", "An um was missing.", "They wrote uh on the board.",
    "Each uh counts.", "Um means hesitation.", "えっと twice in a row.",
    "I heard uh eleven times.", "I heard uh thirty-seven times.",
    "I heard uh a few times.", "I heard uh twenty one times.",
    "I heard only uh, twice.", "I counted two um twice.", "I counted my um twice.", "Um twice.",
    "I heard only my last uh, twice.", "I heard just one um, twice.",
    "I said I heard um twice.", "I heard them repeat uh twice.",
    "えっと、と2回言いました。", "えーと、と二回言いました。", "えっと、と 2 回言いました。",
    "あのー、と何度も言いました。", "えっと、えー、と３度繰り返した。", "えっと、を壱回数えました。",
    "I said um twice.", "I heard uh three times.",
    "えー、という声が聞こえました。", "えっと、を何度も言う。", "あのー、は口癖です。",
    "えー って言った。", "えー、と書きます。", "Um is a filler word.",
    "Um, is the term.", "We use the word uh in this test.", "The package named um needs testing.",
    "えー、の回数は5回です。", "えー、で始まる回答もあります。", "えっと、が口癖です。",
    "The field must contain um or uh verbatim.", "Compare uh and um in this recording.",
    "The text includes an um from the introduction.", "Count each uh in the sentence.",
    "Use um as the column label.", "She said uh and waited.", "That was the only um here.",
    "えー、とかのフィラー除去", "えー、だけ残す。", "先ほどの一言は、えっと、だった。",
    "えー、えっと、とかの言葉を数える。",
  ])("protects a word being discussed on both paths without quotes in %s", raw => {
    expect(formatDictation(raw)).toBe(raw);
    expect(planFillerRemoval(raw, preferences)).toBeNull();
  });

  it.each([
    "えー、本当に？", "えー、すごい！",
    "ええと、答えた。", "ええと、うなずきました。", "ええと、えー、とかの音です。", "ええと、だけ言いました。",
  ])("also keeps reactions out of review in %s", (raw) => {
    expect(planFillerRemoval(raw, preferences)).toBeNull();
  });

  it.each([
    "えっと、GitHubを開いて", "えーと、とりあえず", "えっと、とても", "Um, open GitHub",
    "えっと、とりあえず2回押して。", "えっと、とにかく2回押して。", "えっと、はじめに二回押してください。",
    "えっと、ところが一回も届かないんです。",
    "えっと、2回押して", "えっと、今日は2回発表します", "えっと、2回言い直して",
    "えっと、二回言い直しました。", "えっと、今日は2回言いました。", "えっと、2回押してと言いました。",
    "Um, once we finish, go.", "Um once we finish, go.", "I uh once had a dog.", "Um twice a week works.",
    "Um, I used GitHub twice.", "Um, the error occurs twice.", "The error um occurs twice.",
    "I heard, uh, my name twice.", "I used um GitHub three times.",
    "I heard uh my name twice.", "I heard my name uh twice.", "I used um the app twice.", "I used the app um twice.",
    "I used GitHub, um, twice.", "I heard music, uh, twice.", "I used GitHub um twice.", "I counted votes, uh, twice.",
    "I heard music uh twice.", "I counted votes um twice.",
    "Just one uh, small correction.", "えっと、にかい押してください。", "えっと、にど試して。",
  ])(
    "still offers ordinary hesitation in %s", raw => {
      expect(planFillerRemoval(raw, preferences)?.candidates).toHaveLength(1);
    },
  );

  it.each(["apple", "ollama"] as const)("offers only the hesitation beside an unquoted mention to %s", fillerModel => {
    const rules = { ...preferences, fillerModel, replacements: [{ from: "社名", to: "Example" }, { from: "にかい", to: "2回" }] };
    const raw = "えっと、と二回言いました。えっと、にかい言いました。えっと、社名を表示。";
    const plan = planFillerRemoval(raw, rules);
    expect(plan?.candidates.map(c => c.word)).toEqual(["えっと"]);
    expect(JSON.stringify(plan?.candidates)).not.toMatch(/社名|Example|にかい|2回/);
    expect(plan?.apply([1])).toBe("えっと、と二回言いました。えっと、2回言いました。Exampleを表示。");
  });

  it("uses separators as evidence of word boundaries in the count, without losing the speaker's words", () => {
    for (const separator of ["、", "，", ", ", " "]) {
      for (const particle of ["も", "と", "は", "が"]) {
        const example = "えっと、" + particle + separator + "ろっかい出てきました。";
        expect(formatDictation(example), example).toBe(example);
        expect(planFillerRemoval(example, preferences), example).toBeNull();
      }
    }
    for (const example of ["I heard, uh, at least twice.", "I counted, um, twice.", "It is the only um here."]) {
      expect(formatDictation(example), example).toBe(example);
      expect(planFillerRemoval(example, preferences), example).toBeNull();
    }
    const instruction = "えっと、で、次の画面を開いて。";
    expect(formatDictation(instruction)).toBe("で、次の画面を開いて。");
    expect(planFillerRemoval(instruction, preferences)?.apply([1])).toBe("で、次の画面を開いて。");
  });

  it("keeps a counted noun even when a modifier separates it from the reporting verb", () => {
    for (const example of [
      "She said only um, twice.", "I heard only um twice during the recording.",
      "I heard just uh, four times.", "We counted only one um in that line.",
      "I heard only um at least once.", "They wrote only um, then something else.",
    ]) {
      expect(formatDictation(example), example).toBe(example);
      expect(planFillerRemoval(example, preferences), example).toBeNull();
    }
    // The model path was already more conservative after "only".
    const ordinary = "I only um, need two minutes.";
    expect(formatDictation(ordinary)).toBe("I only need two minutes.");
    expect(planFillerRemoval(ordinary, preferences)).toBeNull();
  });

  it("keeps counted words across readings, coordination and pauses", () => {
    for (const link of ["と", "が", "は", "を"]) {
      for (const count of ["2回", "にかい", "さんかい", "2かい", "三度", "いちど", "なんど", "ナンカイ", "一、二回"]) {
        const text = "えっと、" + link + count + "です。";
        expect(formatDictation(text), text).toBe(text);
        expect(planFillerRemoval(text, preferences), text).toBeNull();
      }
    }
    for (const count of ["one", "two", "three", "seven", "twelve", "seventeen", "twenty-one", "34"]) {
      const text = "I heard " + count + " um, then " + count + " uh in the recording.";
      expect(formatDictation(text), text).toBe(text);
      expect(planFillerRemoval(text, preferences), text).toBeNull();
    }
    const list = "えっと、はにかい、あのー、はさんかいです。";
    expect(formatDictation(list)).toBe(list);
    expect(planFillerRemoval(list, preferences)).toBeNull();
  });

  it("distinguishes a particle from the first letter of an instruction", () => {
    for (const intro of ["とりあえず", "とにかく", "はじめに", "ところが"]) {
      for (const command of ["2回入力してください。", "2回発音しました。", "三回押して。"]) {
        const raw = "えっと、" + intro + command;
        expect(formatDictation(raw), raw).toBe(intro + command);
        expect(planFillerRemoval(raw, preferences)?.apply([1]), raw).toBe(intro + command);
      }
    }
  });

  it("keeps count phrases across particles, punctuation and languages", () => {
    for (const word of ["えーと", "Um"]) {
      for (const link of ["と", "は", "を", "が"]) {
        for (const rest of ["計3回", "二、三回", "、何度", " 合わせて ２ 回"]) {
          const raw = word + "、" + link + rest + "言いました。";
          expect(formatDictation(raw)).toBe(raw);
          expect(planFillerRemoval(raw, preferences)).toBeNull();
        }
      }
      for (const count of ["once", "twice", "three times"]) {
        for (const modifier of ["", "at least ", "only ", "exactly "]) {
          const raw = "I heard " + word + ", " + modifier + count + ".";
          expect(formatDictation(raw)).toBe(raw);
          expect(planFillerRemoval(raw, preferences)).toBeNull();
        }
      }
    }
  });

  it("omits sensitive surrounding text and restores the exact original protected spans", () => {
    const raw = "「秘密」 um, user@example.com uh `key` えー、example.org/x\nconst secret = 'um';\nUm, yes\0\u0001";
    const plan = planFillerRemoval(raw, preferences);
    expect(plan?.candidates.map(({ word }) => word)).toEqual(["um", "uh", "えー", "Um"]);
    expect(JSON.stringify(plan?.candidates)).not.toMatch(/秘密|example|key|secret|user|\\u000[01]/);
    expect(plan?.apply([1, 2, 3, 4])).toBe("「秘密」 user@example.com `key` example.org/x\nconst secret = 'um';\nyes\0\u0001");
  });

  it("keeps ordinary prose eligible before an open inline code fragment", () => {
    const rules = { ...preferences, replacements: [{ from: "voice", to: "speech" }] };
    const plan = planFillerRemoval("Um, voice `voice uh secret", rules);
    expect(plan?.apply([1])).toBe("speech `voice uh secret");
  });

  it("limits the model to eight short local contexts, without cutting emoji in half", () => {
    const raw = "outside " + "x".repeat(30) + "🎙️ えーと、keep this sentence. ".repeat(12);
    const candidates = planFillerRemoval(raw, preferences)?.candidates ?? [];
    expect(candidates).toHaveLength(8);
    const context = candidates.map(({ before, word, after }) => before + word + after).join("");
    expect(context.length).toBeLessThanOrEqual(256);
    expect(context).not.toMatch(/outside|\p{Cs}/u);
  });
});
