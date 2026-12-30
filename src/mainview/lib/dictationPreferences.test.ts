import { afterEach, expect, it, vi } from "vitest";
import { defaultPreferences } from "@shared/dictationPreferences.js";
import { formatDictation } from "@shared/formatDictation.js";
import { editorRule, loadPreferences, previewCorrection, readPreferences, resetDamagedPreferences, saveCorrection, saveEditorRule, savePreferences, spellingChoices } from "./dictationPreferences.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function localStorageFixture() {
  const data = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    },
  });
  return data;
}

it("stores only normalized settings and uses them for the next dictation", () => {
  const data = localStorageFixture();
  expect(readPreferences()).toEqual(defaultPreferences);
  const input = {
    cleanup: false,
    sample: "private preview",
    replacements: [
      { from: " git hub ", to: "GitHub", transcript: "private text" },
      { from: "git hub", to: "duplicate" },
    ],
  };
  expect(savePreferences(input)).toBe(true);
  const expected = { cleanup: false, replacements: [{ from: "git hub", to: "GitHub" }] };
  expect([...data.values()]).toEqual([JSON.stringify(expected)]);
  expect(readPreferences()).toEqual(expected);
  expect(formatDictation("Um, open git hub.", readPreferences())).toBe("Um, open GitHub.");
  expect(savePreferences(defaultPreferences)).toBe(true);
  expect(readPreferences()).toEqual(defaultPreferences);
});

it.each(["apple", "ollama"] as const)("preserves %s through corrections without saving sample text", (fillerModel) => {
  const data = localStorageFixture();
  const preferences = { ...defaultPreferences, fillerModel };
  expect(savePreferences(preferences)).toBe(true);
  const rule = { from: "git hub", to: "GitHub" };
  expect(previewCorrection(readPreferences(), rule, "Um, open git hub.", "en")).toBe("Um, open GitHub.");
  expect(saveCorrection(rule.from, rule.to, undefined)).toBeNull();
  const saved = { ...preferences, replacements: [rule] };
  expect(readPreferences()).toStrictEqual(saved);
  expect([...data.values()].map((value) => JSON.parse(value))).toEqual([saved]);
  expect(savePreferences({ ...saved, cleanup: false })).toBe(true);
  expect(readPreferences()).toStrictEqual({ cleanup: false, replacements: [rule] });
});

const key = "cross-recorder-dictation-preferences";

it("keeps malformed JSON until an explicit reset succeeds, then accepts new rules", () => {
  const data = localStorageFixture();
  data.set(key, "");
  expect(loadPreferences()).toMatchObject({ damaged: "", preferences: defaultPreferences });
  expect(saveEditorRule(written, null, ["PNPM"]).error).toContain("damaged");
  expect(saveCorrection("PNPM", "pnpm", undefined)).toContain("damaged");
  expect(data.get(key)).toBe("");
  vi.spyOn(window.localStorage, "setItem").mockImplementationOnce(() => { throw new DOMException("Full", "QuotaExceededError"); });
  expect(resetDamagedPreferences("")).toMatchObject({ damaged: "", error: expect.stringContaining("reset") });
  expect(data.get(key)).toBe("");
  expect(resetDamagedPreferences("").error).toBeNull();
  expect(data.get(key)).toBe(JSON.stringify(defaultPreferences));
  expect(saveEditorRule(written, null, ["PNPM"]).error).toBeNull();
  expect(readPreferences().replacements).toEqual([{ from: "PNPM", to: "pnpm" }]);
});

it("never resets newer data, a missing entry or valid JSON", () => {
  const data = localStorageFixture();
  const write = vi.spyOn(window.localStorage, "setItem");
  expect(resetDamagedPreferences("{").error).toBeTruthy();
  data.set(key, "[");
  expect(resetDamagedPreferences("{")).toMatchObject({ damaged: "[", error: expect.stringContaining("changed") });
  const restored = { cleanup: false, replacements: [{ from: "notes", to: "minutes" }] };
  data.set(key, JSON.stringify(restored));
  expect(resetDamagedPreferences("{").preferences).toEqual(restored);
  expect(resetDamagedPreferences(JSON.stringify(restored)).damaged).toBeUndefined();
  expect(write).not.toHaveBeenCalled();
});

it("reports blocked storage without claiming that the rule was saved", () => {
  vi.stubGlobal("window", {
    get localStorage() {
      throw new DOMException("Blocked", "SecurityError");
    },
  });
  expect(loadPreferences().damaged).toBeUndefined();
  expect(resetDamagedPreferences("{").error).toContain("read");
  expect(readPreferences()).toEqual(defaultPreferences);
  expect(savePreferences(defaultPreferences)).toBe(false);
});

it("merges corrections from two open forms with the latest cleanup preference", () => {
  localStorageFixture();
  savePreferences({ cleanup: false, replacements: [] });
  expect(saveCorrection("git hub", "GitHub", undefined)).toBeNull();
  expect(saveCorrection("東京", "Tokyo", undefined)).toBeNull();
  expect(readPreferences()).toEqual({
    cleanup: false,
    replacements: [{ from: "git hub", to: "GitHub" }, { from: "東京", to: "Tokyo" }],
  });
});

it("rejects stale edits when the same phrase was added, changed or removed", () => {
  localStorageFixture();
  expect(saveCorrection("東京", "Tokyo", undefined)).toBeNull();
  expect(saveCorrection("東京", "stale", undefined)).toContain("changed");
  expect(saveCorrection("東京", "TOKYO", "Tokyo")).toBeNull();
  expect(saveCorrection("東京", "stale", "Tokyo")).toContain("changed");
  expect(readPreferences().replacements).toEqual([{ from: "東京", to: "TOKYO" }]);
  savePreferences(defaultPreferences);
  expect(saveCorrection("東京", "stale", "TOKYO")).toContain("changed");
  expect(readPreferences().replacements).toEqual([]);
});

it("previews future wording locally without writing the transcript or changing an existing rule", () => {
  const data = localStorageFixture();
  const preferences = { cleanup: true, replacements: [{ from: "ぎっとはぶ", to: "Github" }] };
  savePreferences(preferences);
  const before = [...data.entries()];
  const rule = { from: "ぎっとはぶ", to: "GitHub" };
  expect(previewCorrection(preferences, rule, "えっと、ぎっとはぶで共有", "ja")).toBe("GitHubで共有");
  expect(previewCorrection(preferences, rule, "「ぎっとはぶ」で共有", "ja")).toBe("「ぎっとはぶ」で共有");
  expect(previewCorrection(preferences, rule, "議事録".repeat(1000) + rule.from, "ja")).toBe("GitHub");
  expect([...data.entries()]).toEqual(before);
  expect(preferences.replacements[0]?.to).toBe("Github");
});

it.each(["pt-BR", "auto", ""])("keeps a meaningful 'um' in correction previews for %s", (language) => {
  const preferences = { cleanup: true, replacements: [] };
  const rule = { from: "café", to: "Café" };
  expect(previewCorrection(preferences, rule, "Quero um café.", language)).toBe("Quero um Café.");
});

const spaced = "P N P M";
const kana = "ピーエヌピーエム";
const written = { from: "", to: "pnpm" };

it("distinguishes omitted fields from invisible entries in both directions", () => {
  for (const field of ["from", "to"] as const) {
    const draft = { from: "PNPM", to: "pnpm", [field]: " 　 " };
    const result = editorRule(defaultPreferences, draft, null, [], "ja");
    expect(result.error).toBeTruthy();
    expect(result.preview).toBeUndefined();
    expect(saveEditorRule(draft, null, [], "ja").error).toBe(result.error);
    expect(editorRule(defaultPreferences, { ...draft, [field]: "" }, null, [], "ja").error).toBeNull();
  }
});

it("offers exact spellings before the first dictation, including kana only for Japanese", () => {
  const choices = (language?: string) => editorRule(defaultPreferences, written, null, [], language).choices;
  expect(choices("ja_JP")).toEqual(["PNPM", spaced, kana]);
  expect(choices("ja-Latn-JP")).toEqual(["PNPM", spaced, kana]);
  expect(choices("en")).toEqual(["PNPM", spaced]);
  expect(choices("auto")).toEqual(["PNPM", spaced]);
  expect(choices()).toEqual(["PNPM", spaced]);
  expect(spellingChoices("", "PM", false)).toEqual(["P M"]);
  expect(spellingChoices("", "pnpm2", true)).toEqual([]);
});

it("saves only checked forms in one write and keeps concurrent settings", () => {
  localStorageFixture();
  const other = { from: spaced, to: "existing" };
  savePreferences({ cleanup: false, replacements: [other] });
  const write = vi.spyOn(window.localStorage, "setItem");
  expect(editorRule(readPreferences(), written, null, [], "ja").choices).toEqual(["PNPM", kana]);
  expect(saveEditorRule(written, null, [], "ja").error).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
  expect(saveEditorRule(written, null, ["PNPM", kana], "ja").error).toBeNull();
  expect(write).toHaveBeenCalledTimes(1);
  expect(readPreferences()).toEqual({
    cleanup: false, replacements: [other, { from: "PNPM", to: "pnpm" }, { from: kana, to: "pnpm" }],
  });
});

it("rejects a stale language, spelling or edit without a partial save", () => {
  localStorageFixture();
  const old = { from: "PNPM", to: "old" };
  savePreferences({ cleanup: true, replacements: [{ ...old, to: "changed" }] });
  const write = vi.spyOn(window.localStorage, "setItem");
  expect(saveEditorRule(written, null, [spaced, kana], "en").error).toBeTruthy();
  expect(saveEditorRule(written, null, [spaced, "PNPM"], "ja").error).toBeTruthy();
  expect(saveEditorRule({ from: "DNPM", to: "pnpm" }, null, [spaced], "ja").error).toBeTruthy();
  expect(saveEditorRule({ from: "PNPM", to: "pnpm" }, old, [spaced], "ja").error).toContain("changed");
  expect(write).not.toHaveBeenCalled();
});

it("supports an explicit correction and an edit with checked spellings", () => {
  localStorageFixture();
  const old = { from: "DNPM", to: "pnpm" };
  expect(saveEditorRule(old, null, [], "ja").error).toBeNull();
  const corrected = { from: "PNPM", to: "pnpm" };
  expect(saveEditorRule(corrected, old, [spaced], "ja").error).toBeNull();
  expect(readPreferences().replacements).toEqual([corrected, { from: spaced, to: "pnpm" }]);
  expect(saveEditorRule(corrected, null, [kana], "ja").error).toContain("already");
  expect(readPreferences().replacements).toHaveLength(2);
});

it("counts the first checked spelling once and rejects a batch over 50", () => {
  localStorageFixture();
  const replacements = Array.from({ length: 49 }, (_, i) => ({ from: "phrase " + i, to: "word" }));
  savePreferences({ cleanup: true, replacements });
  const write = vi.spyOn(window.localStorage, "setItem");
  expect(saveEditorRule(written, null, ["PNPM", spaced], "en").error).toContain("50");
  expect(write).not.toHaveBeenCalled();
  expect(saveEditorRule(written, null, [spaced], "en").error).toBeNull();
  expect(readPreferences().replacements).toEqual([...replacements, { from: spaced, to: "pnpm" }]);
});

it("retains the saved settings if a batch write fails", () => {
  localStorageFixture();
  vi.spyOn(window.localStorage, "setItem").mockImplementationOnce(() => { throw new DOMException("Full", "QuotaExceededError"); });
  const result = saveEditorRule(written, null, ["PNPM", spaced], "en");
  expect(result.error).toContain("save");
  expect(result.preferences).toEqual(defaultPreferences);
  expect(readPreferences()).toEqual(defaultPreferences);
});

it("offers other exact spellings of the same initials, omitting the source and destination", () => {
  expect(spellingChoices("PNPM", "pnpm", true)).toEqual([spaced, kana]);
  expect(spellingChoices(spaced, "pnpm", true)).toEqual(["PNPM", kana]);
  expect(spellingChoices(kana, "pnpm", true)).toEqual(["PNPM", spaced]);
  expect(spellingChoices("PNPM", "pnpm", false)).toEqual([spaced]);
  expect(spellingChoices(spaced, "PNPM", true)).toEqual([kana]);
  expect(spellingChoices("UI", "ui", true)).toEqual(["U I", "ユーアイ"]);
  expect(spellingChoices("ABCXYZ", " AbcXYZ ", true)).toEqual(["A B C X Y Z", "エービーシーエックスワイゼット"]);
});

it.each([
  ["DNPM", "pnpm"], ["D N P M", "pnpm"], ["ディーエヌピーエム", "pnpm"],
  ["pnpm", "PNPM"], ["Pnpm", "pnpm"], ["P  N P M", "pnpm"], ["PN PM", "pnpm"],
  ["PNPM", "PNPM"], ["PNPM", "pnpm2"], ["PNPM", "ｐｎｐｍ"], ["SS", "ß"],
  ["A", "a"], ["ABCDEFG", "abcdefg"], ["スラック", "Slack"],
])("does not infer spellings for %s → %s", (from, to) => {
  expect(spellingChoices(from, to, true)).toEqual([]);
});

it("previews and saves only checked spellings as independent rules in one write", () => {
  const data = localStorageFixture();
  const write = vi.spyOn(window.localStorage, "setItem");
  const rule = { from: "PNPM", to: "pnpm" };
  const text = "PNPMとP N P M、ピーエヌピーエムを使う。";
  expect(previewCorrection(defaultPreferences, rule, text, "ja")).toBe("pnpmとP N P M、ピーエヌピーエムを使う。");
  expect(previewCorrection(defaultPreferences, rule, text, "ja", [kana])).toBe("pnpmとP N P M、pnpmを使う。");
  expect(data.size).toBe(0);
  expect(saveCorrection(rule.from, rule.to, undefined, [kana])).toBeNull();
  expect(write).toHaveBeenCalledTimes(1);
  expect(readPreferences().replacements).toEqual([rule, { from: kana, to: rule.to }]);
  expect(formatDictation(text, readPreferences(), "ja")).toBe("pnpmとP N P M、pnpmを使う。");
});

it("keeps concurrent rules and cleanup settings, counting an identical spelling only once", () => {
  localStorageFixture();
  const existing = { from: spaced, to: "pnpm" };
  savePreferences({ cleanup: false, replacements: [existing, { from: "PNPM", to: "old" }] });
  expect(saveCorrection("PNPM", "pnpm", "old", [spaced, kana])).toBeNull();
  expect(readPreferences()).toEqual({
    cleanup: false,
    replacements: [existing, { from: "PNPM", to: "pnpm" }, { from: kana, to: "pnpm" }],
  });
});

it("rejects a stale selection or conflicting spelling without writing any rules", () => {
  localStorageFixture();
  savePreferences({ cleanup: true, replacements: [{ from: kana, to: "other" }] });
  const write = vi.spyOn(window.localStorage, "setItem");
  expect(saveCorrection("PNPM", "changed draft", undefined, [spaced])).toBeTruthy();
  expect(saveCorrection("PNPM", "pnpm", undefined, [spaced, kana])).toContain(kana);
  expect(write).not.toHaveBeenCalled();
});

it("rejects every selected spelling if another form edited the primary rule", () => {
  localStorageFixture();
  savePreferences({ cleanup: true, replacements: [{ from: "PNPM", to: "new" }] });
  const write = vi.spyOn(window.localStorage, "setItem");
  expect(saveCorrection("PNPM", "pnpm", "old", [spaced, kana])).toContain("changed");
  expect(write).not.toHaveBeenCalled();
});

it("rejects the entire correction over the limit and saves exactly 50 with fewer choices", () => {
  localStorageFixture();
  const replacements = Array.from({ length: 48 }, (_, i) => ({ from: "phrase " + i, to: "word" }));
  savePreferences({ cleanup: true, replacements });
  const write = vi.spyOn(window.localStorage, "setItem");
  expect(saveCorrection("PNPM", "pnpm", undefined, [spaced, kana])).toContain("50");
  expect(write).not.toHaveBeenCalled();
  expect(saveCorrection("PNPM", "pnpm", undefined, [spaced])).toBeNull();
  expect(readPreferences().replacements).toEqual([...replacements, { from: "PNPM", to: "pnpm" }, { from: spaced, to: "pnpm" }]);
});
