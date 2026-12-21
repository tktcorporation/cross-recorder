import { describe, expect, it } from "vitest";
import { pcmLevel } from "./pcmLevel.js";

describe("pcmLevel", () => {
  it("無音または完全なサンプルがない場合は 0 を返す", () => {
    expect(pcmLevel(Buffer.alloc(4))).toBe(0);
    expect(pcmLevel(Buffer.alloc(0))).toBe(0);
    expect(pcmLevel(Buffer.from([0xff]))).toBe(0);
  });

  it("正負の Int16LE サンプルを含む全チャンネルの RMS を 2 倍する", () => {
    const pcm = Buffer.alloc(8);
    pcm.writeInt16LE(8192, 0);
    pcm.writeInt16LE(-8192, 4);
    expect(pcmLevel(pcm)).toBeCloseTo(0.5 / Math.sqrt(2), 10);
  });

  it("末尾の余った 1 バイトを無視する", () => {
    expect(pcmLevel(Buffer.from([0x00, 0x20, 0xff]))).toBe(0.5);
  });

  it("大きな音のレベルを 1 に制限する", () => {
    expect(pcmLevel(Buffer.from([0xff, 0x7f, 0x00, 0x80]))).toBe(1);
  });
});
