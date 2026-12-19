import { expect, it } from "vitest";
import { libraryEntry } from "./library.js";
import { highlight, searchDetails, takeSeek } from "./search.js";

const entry = libraryEntry({
  id: "one",
  createdAt: "2026-01-01",
  durationMs: 0,
  fileName: "clip",
  filePath: "/private",
  fileSizeBytes: 0,
  tracks: [],
  config: {
    sampleRate: 48000,
    channels: 1,
    bitDepth: 16,
    micEnabled: true,
    systemAudioEnabled: false,
    micDeviceId: null,
  },
  meeting: {
    startedAtMs: 0,
    notes: [
      { atMs: 0, text: "Opening" },
      { atMs: 3600000, text: "見積もり 決定１" },
      { atMs: 3600000, text: "決定２" },
      { atMs: 7200000, text: "最終決定" },
      { atMs: -1, text: "Not timed" },
    ],
  },
  transcripts: { system: "long ".repeat(2000) + "<b>ＡＰＩ</b> and more" },
});

it("links distinct matching notes with the same timestamp by index", () => {
  const result = searchDetails(entry, "決定");
  expect(result.moments).toEqual([1, 2, 3]);
  expect(searchDetails(entry, "決定 最終").moments).toEqual([3]);
  expect(searchDetails(entry, "決定 api").moments).toEqual([1, 2, 3]);
  expect(result.note?.atMs).toBe(3600000);
  expect(result.snippet?.find((p) => p.hit)?.text).toBe("決定");
  expect(searchDetails(entry, "opening").note?.atMs).toBe(0);
  expect(searchDetails(entry, "not timed").note).toBeUndefined();
  expect(searchDetails(entry, "  ").snippet).toBeNull();
});

it("excerpts literal transcript text without assigning a note timestamp", () => {
  const result = searchDetails(entry, "api");
  expect(result.note).toBeUndefined();
  expect(result.snippet?.find((p) => p.hit)?.text).toBe("ＡＰＩ");
  const text = result.snippet?.map((part) => part.text).join("");
  expect(text).toContain("<b>ＡＰＩ</b>");
  expect(text?.length).toBeLessThan(100);
});

it("maps normalized terms back to the original characters", () => {
  const text = "ｶﾞｲﾄﾞ［決定］  ㍿ 🎤 ABC.*";
  const parts = highlight(text, ["ガイド", "決定", "株式会社", "abc", ".*"]);
  expect(parts.filter((part) => part.hit).map((part) => part.text)).toEqual([
    "ｶﾞｲﾄﾞ",
    "決定",
    "㍿",
    "ABC",
    ".*",
  ]);
  expect(parts.map((part) => part.text).join("")).toBe(text);
});

it("waits for a decoded duration and consumes only the latest request once", () => {
  const pending = { current: 3600000 };
  expect(takeSeek(pending, 0)).toBeNull();
  pending.current = 7200000;
  expect(takeSeek(pending, NaN)).toBeNull();
  expect(takeSeek(pending, 10800)).toBeCloseTo(2 / 3);
  expect(takeSeek(pending, 10800)).toBeNull();
  expect(takeSeek({ current: 0 }, 4500)).toBe(0);
});

it("distinguishes formatted excerpts from terms in the latest transcript", () => {
  const dictation = libraryEntry({
    ...entry.recording,
    meeting: undefined,
    transcripts: { mic: "ぎっとはぶ の予定" },
  }, "確認事項\nＧｉｔＨｕｂの予定");
  const result = searchDetails(dictation, "github");
  expect(result.formatted).toBe(dictation.formatted);
  expect(result.snippet?.find((part) => part.hit)?.text).toBe("ＧｉｔＨｕｂ");
  expect(searchDetails(dictation, "ぎっとはぶ").transcript).toBe("ぎっとはぶ の予定");
  const complete = searchDetails(dictation, "ぎっとはぶ 予定");
  expect(complete.formatted).toBeUndefined();
  expect(complete.transcript).toBe("ぎっとはぶ の予定");
  expect(complete.snippet?.filter((part) => part.hit).map((part) => part.text)).toEqual(["ぎっとはぶ", "予定"]);
  expect(searchDetails(dictation, "github 予定").formatted).toBe(dictation.formatted);
  expect(searchDetails(dictation, "予定").formatted).toBe(dictation.formatted);
});
