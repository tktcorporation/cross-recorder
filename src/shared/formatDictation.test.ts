import { describe, expect, it } from "vitest";
import { planFillerRemoval } from "./fillerCandidates.js";
import { dictationProjection, formatDictation, prepareFillerText } from "./formatDictation.js";

describe("formatDictation", () => {
  it.each(["pt", "de-DE", ""])("preserves um and still cleans spacing with language %s", (language) => {
    expect(formatDictation("  um  café !", { cleanup: true, replacements: [] }, language)).toBe("um café!");
  });

  it.each([
    ["えっと、GitHubを開いて", "GitHubを開いて"],
    ["えーと、とりあえず", "とりあえず"],
    ["えっと、とても", "とても"],
    ["Um, open GitHub", "open GitHub"],
    ["えっと、とりあえず2回押して。", "とりあえず2回押して。"],
    ["えっと、とにかく2回押して。", "とにかく2回押して。"],
    ["えっと、はじめに二回押してください。", "はじめに二回押してください。"],
    ["えっと、ところが一回も届かないんです。", "ところが一回も届かないんです。"],
    ["Um, once we finish, go.", "once we finish, go."],
    ["Um once we finish, go.", "once we finish, go."],
    ["I uh once had a dog.", "I once had a dog."],
    ["Um twice a week works.", "twice a week works."],
    ["that is um fine", "that is fine"],
    ["Um, is this OK?", "is this OK?"],
    ["PNPM um is up to date.", "PNPM is up to date."],
    ["えっと、2回押して", "2回押して"],
    ["えっと、今日は2回発表します", "今日は2回発表します"],
    ["えっと、2回言い直して", "2回言い直して"],
    ["えっと、今日は2回言いました。", "今日は2回言いました。"],
    ["えっと、もう一度発表して", "もう一度発表して"],
    ["Um, twice a week works.", "twice a week works."],
    ["Um, I used GitHub twice.", "I used GitHub twice."],
    ["Um, the error occurs twice.", "the error occurs twice."],
    ["The error um occurs twice.", "The error occurs twice."],
    ["I heard, uh, my name twice.", "I heard, my name twice."],
    ["I heard uh my name twice.", "I heard my name twice."],
    ["I heard my name uh twice.", "I heard my name twice."],
    ["I used um the app twice.", "I used the app twice."],
    ["I used the app um twice.", "I used the app twice."],
    ["I used um GitHub three times.", "I used GitHub three times."],
    ["I used GitHub, um, twice.", "I used GitHub, twice."],
    ["I heard music, uh, twice.", "I heard music, twice."],
    ["I used GitHub um twice.", "I used GitHub twice."],
    ["I heard music uh twice.", "I heard music twice."],
    ["I counted votes um twice.", "I counted votes twice."],
    ["I counted votes, uh, twice.", "I counted votes, twice."],
    ["Uh, was the train on time?", "was the train on time?"],
    ["We met uh, six times.", "We met six times."],
    ["Please um, repeat it twice.", "Please repeat it twice."],
  ])("still removes an ordinary hesitation in %s", (text, expected) => {
    expect(formatDictation(text)).toBe(expected);
  });

  it.each(["えっと、と2回言いました。", "えっと、2回言いました。"])("projects only the hesitation removed before %s", mention => {
    const text = "えっと、確認 " + mention;
    const projection = dictationProjection(text, "ja-JP");
    expect(projection?.text).toBe("確認 " + mention);
    expect(projection?.offsets[4]).toBe(0);
    const start = text.indexOf(mention);
    expect(projection?.offsets[start]).toBe(3);
    expect(projection?.offsets[start + 4]).toBe(7);
    expect(projection?.offsets[text.length]).toBe(3 + mention.length);
  });

  it.each(["apple", "ollama"] as const)("keeps verbatim text and only applies the dictionary pending %s review", (fillerModel) => {
    const preferences = { cleanup: true, fillerModel, replacements: [{ from: "voice", to: "speech" }] };
    expect(formatDictation("  Um,  voice  !\r\nえっと、声  「voice」\r\n", preferences))
      .toBe("  Um,  speech  !\r\nえっと、声  「voice」\r\n");
    expect(formatDictation("Um, \"voice\nuh voice", preferences)).toBe("Um, \"voice\nuh voice");
  });

  it.each([
    ["  Um,  hello  uh world ! ", "hello world!"],
    ["えーと、明日 は 東京 に 行く 。 また ね ！", "明日は東京に行く。また ね！"],
    ["えっと　田中 太郎 が 話す 、 えー 次です。", "田中 太郎が話す、次です。"],
    ["First  line .\r\n\r\n Second  line ?", "First line.\n\nSecond line?"],
    ["Please  open https://example.com/u?x=3.14&b=uh now .", "Please open https://example.com/u?x=3.14&b=uh now."],
    ["um uh えっと", ""],
    ["15, 000円。15 ,000円", "15, 000円。15 ,000円"],
    ["１５　，０００円。15 .５", "１５ ，０００円。15 .５"],
    ["予算は15 , 次は20 。", "予算は15, 次は20。"],
    ["15,000円 15.5円", "15,000円 15.5円"],
  ])("cleans separated speech tokens in %s", (input, expected) => {
    expect(formatDictation(input)).toBe(expected);
    expect(formatDictation(expected)).toBe(expected);
  });

  it.each([
    "Umbra UHF UM uh-oh えーとても あの その like well",
    "Set .env to .5 and run ./bin/start",
    "Mary Jane Watson 1,024.50 v1.2.3 · +81 90 1234 5678",
    "「えーと、確認」 “Um, yes” `um  =  3`",
    "const value = 'um  uh';",
    "```py\nif ok:\n    print('uh  ?')\n```",
    "user+tag@example.com https://例.jp/a,b?x=1",
  ])("leaves meaningful content intact in %s", (input) => {
    expect(formatDictation(input)).toBe(input);
  });
});

describe("personal dictionary", () => {
  it("発話回数の表記を置換しても、回数を数えた語を残す", () => {
    const replacements = [{ from: "二回", to: "2回" }];
    expect(formatDictation("えっと、二回言いました。", { cleanup: true, replacements }, "ja-JP"))
      .toBe("えっと、2回言いました。");
  });

  it.each([true, false])("preserves adjacent initials when normalizing dictated package names (cleanup %s)", cleanup => {
    const replacements = [{ from: "PNPM", to: "pnpm" }, { from: "NPM", to: "npm" }];
    const text = "PNPMのバージョンを調べます。NPMとPM、TNPM、TNP Mは別の名前です。";
    expect(formatDictation(text, { cleanup, replacements }, "ja-JP"))
      .toBe("pnpmのバージョンを調べます。npmとPM、TNPM、TNP Mは別の名前です。");
    expect(formatDictation(text, { cleanup, replacements: [] }, "ja-JP")).toBe(text);
  });

  const replacements = [
    { from: "voice", to: "speech" },
    { from: "aqua", to: "Aqua" },
    { from: "aqua voice", to: "Aqua Voice" },
    { from: "Aqua Voice", to: "second" },
    { from: "声", to: "voice" },
    { from: "AI", to: "人工知能" },
  ];

  it("applies longest phrases in a single pass, after prose cleanup", () => {
    expect(formatDictation("Um, aqua  voice and 声 !", { cleanup: true, replacements }))
      .toBe("Aqua Voice and voice!");
    expect(formatDictation("Aqua Voice", { cleanup: true, replacements })).toBe("second");
  });

  it("preserves case, ASCII word boundaries and adjacent Japanese", () => {
    expect(formatDictation("声はAIです。AI_2 OpenAI 1AI AIs ai voiceovers voice Voice", { cleanup: true, replacements }))
      .toBe("voiceは人工知能です。AI_2 OpenAI 1AI AIs ai voiceovers speech Voice");
  });

  it.each([true, false])("preserves identifiers mixing ASCII and full-width characters with cleanup %s", cleanup => {
    const rules = [{ from: "NPM", to: "npm" }, { from: "ＰＭ", to: "PM" }];
    const words = "ＴNPM、NPMｓ、２NPM、NPM１、my＿NPM、NPM＿x、TＰＭ、ＰＭs、2ＰＭ、ＰＭ1、_ＰＭ、ＰＭ_";
    expect(formatDictation(words + "。新NPMとＰＭ、ＮＰＭ、PM。", { cleanup, replacements: rules }, "ja-JP"))
      .toBe(words + "。新npmとPM、ＮＰＭ、PM。");
  });

  it.each([true, false])("tries the next whole phrase after a partial identifier with cleanup %s", cleanup => {
    const rules = [
      { from: "N P M", to: "npm" }, { from: "P M AB", to: "PMAB" },
      { from: "NPM用", to: "for npm" }, { from: "用", to: "for" },
    ];
    const text = "VPN P M AB、VＰN P M AB、TNPM用、ＴNPM用、NPM用";
    const expected = "VPN PMAB、VＰN PMAB、TNPMfor、ＴNPMfor、for npm";
    expect(formatDictation(text, { cleanup, replacements: rules })).toBe(expected);
    const prepared = prepareFillerText(text, rules);
    expect(prepared.restore(prepared.text)).toBe(expected);
  });

  it.each([true, false])("only replaces whole katakana terms with cleanup %s", (cleanup) => {
    const rules = [
      { from: "スラック", to: "Slack" },
      { from: "エヌピーエム", to: "npm" },
      { from: "ピーエヌピーエム", to: "pnpm" },
    ];
    const text = "新しいスラックスを買いました。スラックで連絡。スラック・エヌピーエム、ピーエヌピーエムとディーエヌピーエム。";
    expect(formatDictation(text, { cleanup, replacements: rules }, "ja-JP"))
      .toBe("新しいスラックスを買いました。Slackで連絡。Slack・npm、pnpmとディーエヌピーエム。");
  });

  it("protects both ends of katakana words across widths, modifiers and supplementary letters", () => {
    const rules = [{ from: "カ", to: "K" }, { from: "ｶ", to: "k" }];
    const words = "スカ、カス、スーカ、カー、ｽｰｶ、ｶｰ、カ\u3099、ｶﾞ、ハ\u309Aカ、カㇰ、\u{1B000}カ、カ\u{1B000}";
    expect(formatDictation(words + "、カ･ｶ", { cleanup: false, replacements: rules })).toBe(words + "、K･k");
  });

  it("uses the preceding kana to distinguish shared marks on hiragana and katakana", () => {
    const rules = [{ from: "スラック", to: "Slack" }];
    const compounds = "ハ\u3099スラック、ハースラック、ﾊﾞｰスラック、ハーーースラック";
    const text = "私がスラックを使う。私か\u3099スラックを使う。あのースラックを使う。";
    expect(formatDictation(text + compounds, { cleanup: true, replacements: rules }))
      .toBe("私がSlackを使う。私か\u3099Slackを使う。あのーSlackを使う。" + compounds);
  });

  it("keeps marks in katakana words when the registered term ends in a mark", () => {
    const rules = [{ from: "ハー", to: "H" }, { from: "あのー", to: "あの" }, { from: "ー", to: "-" }];
    expect(formatDictation("ハースラック、あのースラック、カー、ーラ、ハー", { cleanup: false, replacements: rules }))
      .toBe("ハースラック、あのスラック、カー、ーラ、H");
  });

  it("checks each edge of a mixed-script registration independently", () => {
    const rules = [{ from: "スラックAPI", to: "A" }, { from: "新スラック", to: "B" }];
    const text = "マイスラックAPI、スラックAPI用、スラックAPIキー、新スラックス、マイ新スラック";
    expect(formatDictation(text, { cleanup: false, replacements: rules }))
      .toBe("マイスラックAPI、A用、Aキー、新スラックス、マイB");
  });

  it("tries the next whole phrase when the longest entry would split a katakana word", () => {
    const rules = [
      { from: "新", to: "新型" },
      { from: "新スラック", to: "新Slack" },
      { from: "スラックス", to: "ズボン" },
    ];
    expect(formatDictation("新スラックと新スラックス、`スラックス`と「新スラック」", { cleanup: true, replacements: rules }))
      .toBe("新Slackと新型ズボン、`スラックス`と「新スラック」");
  });

  it("masks partial katakana matches in model context and restores only whole terms", () => {
    const rules = [{ from: "スラック", to: "Slack" }];
    const prepared = prepareFillerText("スラックス um Slackとスラック", rules);
    expect(prepared.review).toBe("\0".repeat(4) + "ス um " + "\0".repeat(5) + "と" + "\0".repeat(4));
    expect(prepared.restore(prepared.text)).toBe("スラックス um SlackとSlack");
  });

  const initials = [
    { from: "P M", to: "PM" },
    { from: "P N", to: "PN" },
    { from: "N P M", to: "npm" },
    { from: "P N P M", to: "pnpm" },
  ];

  it.each([true, false])("only replaces whole runs of spelled-out initials with cleanup %s", (cleanup) => {
    const preferences = { cleanup, replacements: initials };
    expect(formatDictation("次はT N P MとM P M、N P M X、X P N P M Y。次はN P MとP N P MとP M。", preferences))
      .toBe("次はT N P MとM P M、N P M X、X P N P M Y。次はnpmとpnpmとPM。");
    expect(formatDictation("I use N P M now. OpenAI N P M API. N P M, P N P M.", preferences))
      .toBe("I use npm now. OpenAI npm API. npm, pnpm.");
    expect(formatDictation("TNP M、N P M_2、n p m、I N P M、N P M P M", preferences))
      .toBe("TNP M、N P M_2、n p m、I N P M、N P M P M");
  });

  it("checks across horizontal spaces without widening a literal dictionary entry", () => {
    const raw = "T\t　 N P MとN P M　 \tX、N　P M。\nT\nN P M\nX";
    expect(formatDictation(raw, { cleanup: false, replacements: initials }))
      .toBe("T\t　 N P MとN P M　 \tX、N　P M。\nT\nnpm\nX");
    expect(formatDictation(raw, { cleanup: true, replacements: initials }))
      .toBe("T N P MとN P M X、npm。\nT\nnpm\nX");
  });

  it("masks a single initial but only replaces it outside a longer run", () => {
    const rules = [{ from: "P", to: "PM" }];
    expect(formatDictation("P M、N P M、N P、n P m、API P URL、P_2、Pです", { cleanup: true, replacements: rules }))
      .toBe("P M、N P M、N P、n PM m、API PM URL、P_2、PMです");
    const prepared = prepareFillerText("N P M\nP\nX", rules);
    expect(prepared.review).toBe("N \0 M\n\0\nX");
    expect(prepared.restore(prepared.text)).toBe("N P M\nPM\nX");
  });

  it("checks Unicode spaces around initials while matching the registered spacing exactly", () => {
    const rules = [...initials, { from: "A\u00a0B", to: "AB" }];
    const raw = "T\u00a0N P M、N P M\u202fX、N\u202fP M、Z A\u00a0B、A BとA\u00a0B";
    expect(formatDictation(raw, { cleanup: false, replacements: rules }))
      .toBe("T\u00a0N P M、N P M\u202fX、N\u202fP M、Z A\u00a0B、A BとAB");
  });

  it.each([true, false])("keeps short groups of initials together with cleanup %s", cleanup => {
    const preferences = { cleanup, replacements: [{ from: "P M", to: "PM" }] };
    const names = "次はBN P MとP M AB、ＢN P M、P M ＡＢ、Ｔ P M、P M Ｓ";
    expect(formatDictation(names + "。P Mも確認。", preferences, "ja-JP")).toBe(names + "。PMも確認。");
    expect(formatDictation("BN, P M. OpenAI P M API. P M ABc.\nBN\nP M\nAB", preferences, "en"))
      .toBe("BN, PM. OpenAI PM API. PM ABc.\nBN\nPM\nAB");
  });

  it("matches only the registered widths and spaces, including longer explicit rules", () => {
    const rules = [...initials, { from: "Ｐ Ｍ", to: "PM" }, { from: "BN P M", to: "BNPM" }, { from: "P M AB", to: "PMAB" }];
    const text = "BN P M、P M AB、AB\t　N P M、P N P M\u202fAB、BN Ｐ Ｍ、Ｐ Ｍ、Ｐ M";
    expect(formatDictation(text, { cleanup: false, replacements: rules }))
      .toBe("BNPM、PMAB、AB\t　N P M、P N P M\u202fAB、BN Ｐ Ｍ、PM、Ｐ M");
  });

  it.each([true, false])("protects a registered group within a longer run with cleanup %s", cleanup => {
    const rules = [
      { from: "BN P M", to: "BNPM" }, { from: "P M AB", to: "PMAB" },
      { from: "AＢ CD", to: "ABCD" }, { from: "P M", to: "PM" },
    ];
    const text = "T BN P M、P M AB S、BN P M AB、Ｘ AＢ CD、AＢ CD ＸＹ";
    expect(formatDictation(text, { cleanup, replacements: rules })).toBe(text);
    expect(formatDictation("API BN P M、P M AB API、AＢ CD", { cleanup, replacements: rules }))
      .toBe("API BNPM、PMAB API、ABCD");
  });

  it.each([true, false])("checks each edge of a mixed phrase independently with cleanup %s", cleanup => {
    const rules = [
      ...initials, { from: "P M用", to: "PM向け" }, { from: "新P M", to: "new PM" },
      { from: "ＡB用", to: "AB向け" }, { from: "新ＡB", to: "new AB" },
    ];
    const names = "T N P M用、BN P M用、新P M N、新P M 2B、Ｘ ＡB用、新ＡB XY";
    const text = names + "、API P M用、新P M API、ＡB用、新ＡB";
    const expected = names + "、API PM向け、new PM API、AB向け、new AB";
    expect(formatDictation(text, { cleanup, replacements: rules })).toBe(expected);
    const prepared = prepareFillerText(text, rules);
    expect(prepared.restore(prepared.text)).toBe(expected);
  });

  it.each([true, false])("keeps literal technical names and phrases beside short words with cleanup %s", cleanup => {
    const rules = [
      { from: "C++", to: "cpp" }, { from: "++", to: "increment" },
      { from: "F#", to: "F sharp" }, { from: "Objective-C", to: "ObjC" },
      { from: "C drive", to: "disk" }, { from: "plan B", to: "backup" },
    ];
    const text = "A C++ module, a C++ module. A F# library, Objective-C UI, A C drive, plan B OK.";
    const expected = "A cpp module, a cpp module. A F sharp library, ObjC UI, A disk, backup OK.";
    expect(formatDictation(text, { cleanup, replacements: rules })).toBe(expected);
    const prepared = prepareFillerText(text, rules);
    expect(prepared.restore(prepared.text)).toBe(expected);
  });

  it.each([true, false])("does not split nearby technical names into initials with cleanup %s", cleanup => {
    const rules = [
      { from: "C++", to: "cpp" }, { from: "AI", to: "人工知能" },
      { from: "Objective-C", to: "ObjC" }, { from: "UI", to: "interface" },
    ];
    const text = "Objective-C UI, AI C++ module. X/Y UI, AI F#, v2.0 UI, AI X-Ray, 新型Ｃ＋＋ UI";
    const expected = "ObjC interface, 人工知能 cpp module. X/Y interface, 人工知能 F#, v2.0 interface, 人工知能 X-Ray, 新型Ｃ＋＋ interface";
    expect(formatDictation(text, { cleanup, replacements: rules })).toBe(expected);
    const prepared = prepareFillerText(text, rules);
    expect(prepared.restore(prepared.text)).toBe(expected);
  });

  it("keeps compact names independent and protects single letters inside a run", () => {
    const rules = [{ from: "P", to: "p" }, { from: "NPM", to: "npm" }];
    expect(formatDictation("I NPM install. API P URL. AB P CD.", { cleanup: true, replacements: rules }))
      .toBe("I npm install. API p URL. AB P CD.");
  });

  it("retains existing single-initial boundaries when the next character changes width", () => {
    const text = "１G P M、P M G１、ＡB P、P BＡ";
    expect(formatDictation(text, { cleanup: false, replacements: [...initials, { from: "P", to: "p" }] })).toBe(text);
  });

  it("recognizes a group next to sentence punctuation and Japanese text", () => {
    const text = "前BN P M、P M AB後。(AB P M) [P M AB]。P M AB. BN P M。";
    expect(formatDictation(text, { cleanup: false, replacements: initials })).toBe(text);
  });

  it.each([true, false])("preserves neighboring initials across prose, quotes and protected code with cleanup %s", cleanup => {
    const text = "サーバーT N P M、次か\u3099T N P M、N P M X・確認、Check N P M X's status. " +
      "Use this—T N P M。\n「商品」T N P M、N P M X「商品」、`abc`T N P M、N P M T`end`";
    expect(formatDictation(text, { cleanup, replacements: initials })).toBe(text);
    const prepared = prepareFillerText(text, initials);
    expect(prepared.restore(prepared.text)).toBe(text);
  });

  it.each([true, false])("keeps pairs beside punctuation or protected text with cleanup %s", cleanup => {
    const text = "Use this—ＢN P M、P M AＢ．A：BN P M、P M AB：OK、`abc`ＢN P M、P M AＢ`end`";
    const preferences = { cleanup, replacements: [{ from: "P M", to: "PM" }] };
    expect(formatDictation(text, preferences)).toBe(text);
    expect(formatDictation(text, { ...preferences, fillerModel: "apple" })).toBe(text);
    const prepared = prepareFillerText(text, preferences.replacements);
    expect(prepared.restore(prepared.text)).toBe(text);
  });

  it.each([true, false])("keeps compound names outside a run of initials with cleanup %s", cleanup => {
    const rules = [
      { from: "A P I", to: "API" }, { from: "UK AI-based", to: "British AI-based" },
      { from: "AI", to: "artificial intelligence" }, { from: "AI-based UK", to: "AI-based British" },
    ];
    const text = "Use the CI/CD A P I. A P I CI/CD. A UK AI-based platform. AI-based UK TV.";
    const expected = "Use the CI/CD API. API CI/CD. A British AI-based platform. AI-based British TV.";
    expect(formatDictation(text, { cleanup, replacements: rules })).toBe(expected);
    const prepared = prepareFillerText(text, rules);
    expect(prepared.restore(prepared.text)).toBe(expected);
    const mixed = "I/Ｏ A P I、A P I Ｃ＋＋、I/O A P I、A P I C++";
    const converted = "I/Ｏ API、API Ｃ＋＋、I/O API、API C++";
    expect(formatDictation(mixed, { cleanup, replacements: rules })).toBe(converted);
    const reviewed = prepareFillerText(mixed, rules);
    expect(reviewed.restore(reviewed.text)).toBe(converted);
  });

  it.each([true, false])("keeps initials intact on either side of a label with cleanup %s", cleanup => {
    const text = "サーバーA：T N P M、N P M X：OK、A:T N P M、N P M X:OK";
    expect(formatDictation(text, { cleanup, replacements: initials })).toBe(text);
    const prepared = prepareFillerText(text, initials);
    expect(prepared.restore(prepared.text)).toBe(text);
  });

  it.each([true, false])("looks past mixed widths in longer words with cleanup %s", cleanup => {
    const rules = [{ from: "Ｐ Ｍ", to: "PM" }, { from: "P M", to: "PM" }, { from: "P", to: "p" }];
    expect(formatDictation("OpenＡI Ｐ Ｍ、Ｐ Ｍ AＰI、ＡＢC P M、P M LＬＭ、API P AＰI", { cleanup, replacements: rules }))
      .toBe("OpenＡI PM、PM AＰI、ＡＢC PM、PM LＬＭ、API p AＰI");
  });

  it("limits the extra boundary to short uppercase groups on both sides", () => {
    const rules = [{ from: "A　B", to: "AB" }, { from: "API URL", to: "endpoint" }];
    expect(formatDictation("Z A　B、A　B Z、API A　B Tool、X API URL Y", { cleanup: false, replacements: rules }))
      .toBe("Z A　B、A　B Z、API AB Tool、X endpoint Y");
  });

  it.each(["T", "BN"])("keeps spelled-out initials separate from protected text ending in %s", (suffix) => {
    const protectedText = "`N P M` 「N P M」 https://example.org/" + suffix;
    const code = "\n```\nP N P M\n```";
    expect(formatDictation(protectedText + " N P M" + code, { cleanup: true, replacements: initials }))
      .toBe(protectedText + " npm" + code);
  });

  it("still hides partial dictionary matches from the filler model", () => {
    const prepared = prepareFillerText("T N P M um npm and P N P M", initials);
    expect(prepared.review).toBe("T " + "\0".repeat(5) + " um " + "\0".repeat(3) + " and " + "\0".repeat(7));
    expect(prepared.restore(prepared.text)).toBe("T N P M um npm and pnpm");
  });

  it("keeps skipped mixed-width and grouped initials private during filler review", () => {
    const rules = [...initials, { from: "NPM", to: "npm" }];
    const prepared = prepareFillerText("BN P M um ＴNPM and P M AB, P M", rules);
    expect(prepared.review).toBe("BN \0\0\0 um Ｔ\0\0\0 and \0\0\0 AB, \0\0\0");
    expect(prepared.restore(prepared.text)).toBe("BN P M um ＴNPM and P M AB, PM");
  });

  it("checks newly adjacent initials after removing selected fillers", () => {
    const plan = planFillerRemoval("BN um P M、P M um AB", { cleanup: true, fillerModel: "apple", replacements: initials });
    expect(plan?.apply([1, 2])).toBe("BN P M、P M AB");
    expect(plan?.apply([])).toBe("BN um PM、PM um AB");
  });

  it("treats both patterns and replacement strings literally", () => {
    expect(formatDictation("a.b C++ [term] aXb", {
      cleanup: true, replacements: [
        { from: "a.b", to: "$&" }, { from: "C++", to: "$1" }, { from: "[term]", to: "$$" },
      ],
    })).toBe("$& $1 $$ aXb");
  });

  it("retains spacing, hesitations and exact line endings with cleanup disabled", () => {
    expect(formatDictation("  Um,  声   !\r\n\r\nAI\r ", { cleanup: false, replacements }))
      .toBe("  Um,  voice   !\r\n\r\n人工知能\r ");
  });

  it("keeps multiline quotes intact while replacing adjacent prose", () => {
    expect(formatDictation("voice 「voice\r\n声」 voice", { cleanup: false, replacements }))
      .toBe("speech 「voice\r\n声」 speech");
  });

  it.each([
    "voice.example.org", "git.io/voice", "docs.example.org:8080/path/voice?q=voice", "git.io?value=voice",
    "「voice\nconst x = 2;\nvoice」", "「voice  \n  voice」", "“voice  \r\n  voice”", "\0「voice」",
  ])("protects %s while tidying adjacent prose", (literal) => {
    expect(formatDictation("Um, voice " + literal + " voice !", { cleanup: true, replacements }))
      .toBe("speech " + literal + " speech!");
  });

  it("protects email addresses, URLs, quoted terms, inline fragments and code blocks", () => {
    const literals = [
      "aqua+voice@example.com", "https://aqua.example.com/voice", "www.aqua.io",
      '"aqua"', "'aqua'", "「声」", "『声』", "‘voice’", "“voice”", "`voice`", "``voice``",
    ].join(" ");
    const code = "const voice = 'aqua';\n```\nvoice\n```\n    voice";
    expect(formatDictation("voice " + literals + "\n" + code, { cleanup: true, replacements }))
      .toBe("speech " + literals + "\n" + code);
  });
});
