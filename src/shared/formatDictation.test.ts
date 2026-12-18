import { describe, expect, it } from "vitest";
import { formatDictation } from "./formatDictation.js";

describe("formatDictation", () => {
  it.each([
    ["  Um,  hello  uh world ! ", "hello world!"],
    ["えーと、明日 は 東京 に 行く 。 また ね ！", "明日は東京に行く。また ね！"],
    ["えっと　田中 太郎 が 話す 、 えー 次です。", "田中 太郎が話す、次です。"],
    ["First  line .\r\n\r\n Second  line ?", "First line.\n\nSecond line?"],
    ["Please  open https://example.com/u?x=3.14&b=uh now .", "Please open https://example.com/u?x=3.14&b=uh now."],
    ["um uh えっと", ""],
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
