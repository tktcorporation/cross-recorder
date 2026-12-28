import { describe, expect, it } from "vitest";
import { formatDictation } from "./formatDictation.js";

describe("formatDictation", () => {
  it.each(["pt", "de-DE", ""])("preserves um and still cleans spacing with language %s", (language) => {
    expect(formatDictation("  um  café !", { cleanup: true, replacements: [] }, language)).toBe("um café!");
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
