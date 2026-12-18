import { afterEach, expect, it, vi } from "vitest";
import { defaultPreferences } from "@shared/dictationPreferences.js";
import { formatDictation } from "@shared/formatDictation.js";
import { loadPreferences, readPreferences, saveCorrection, savePreferences } from "./dictationPreferences.js";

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
