import { afterEach, expect, it, vi } from "vitest";
import { defaultPreferences } from "@shared/dictationPreferences.js";
import { formatDictation } from "@shared/formatDictation.js";
import { loadPreferences, previewCorrection, readPreferences, saveCorrection, savePreferences } from "./dictationPreferences.js";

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

it("reports corrupted JSON and falls back to the default formatter", () => {
  vi.stubGlobal("window", { localStorage: { getItem: () => "{" } });
  expect(loadPreferences().error).toBeTruthy();
  expect(readPreferences()).toEqual(defaultPreferences);
});

it("reports blocked storage without claiming that the rule was saved", () => {
  vi.stubGlobal("window", {
    get localStorage() {
      throw new DOMException("Blocked", "SecurityError");
    },
  });
  expect(loadPreferences().error).toBeTruthy();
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
