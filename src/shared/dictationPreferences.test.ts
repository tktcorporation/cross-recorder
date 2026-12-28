import { describe, expect, it } from "vitest";
import { defaultPreferences, normalizePreferences } from "./dictationPreferences.js";

describe("normalizePreferences", () => {
  it("requires an explicit cleanup opt-in and a known local filler model", () => {
    expect(defaultPreferences).toStrictEqual({ cleanup: true, replacements: [] });
    for (const fillerModel of ["apple", "ollama"]) {
      expect(normalizePreferences({ cleanup: true, fillerModel }))
        .toStrictEqual({ ...defaultPreferences, fillerModel });
      expect(normalizePreferences({ cleanup: false, fillerModel }))
        .toStrictEqual({ cleanup: false, replacements: [] });
      expect(normalizePreferences({ fillerModel })).toStrictEqual(defaultPreferences);
      expect(normalizePreferences({ cleanup: "true", fillerModel })).toStrictEqual(defaultPreferences);
    }
    for (const fillerModel of [true, "Apple", "ollama ", "cloud", ["apple"], null]) {
      expect(normalizePreferences({ cleanup: true, fillerModel })).toStrictEqual(defaultPreferences);
    }
    const inherited = Object.create({ fillerModel: "apple" });
    expect(normalizePreferences(Object.assign(inherited, { cleanup: true }))).toStrictEqual(defaultPreferences);
  });

  it.each([null, true, 1, "keys", { cleanup: "false", replacements: {} }])("defaults malformed values", (value) => {
    expect(normalizePreferences(value)).toEqual(defaultPreferences);
  });

  it("rejects malformed, multiline and unsafe entries before trimming and keeps the first duplicate", () => {
    const replacements = [
      null, {}, { from: 9, to: "ok" }, { from: "ok", to: [] }, { from: " ", to: "ok" },
      { from: "newline\n", to: "ok" }, { from: "x", to: "\rok" }, { from: "ok", to: "a\u2028b" },
      { from: "a\tb", to: "ok" }, { from: "ok", to: "a\u001bb" }, { from: "x", to: "\u202eok" },
      { from: "  voice ", to: " Voice " }, { from: "voice", to: "second" },
    ];
    expect(normalizePreferences({ cleanup: false, replacements })).toEqual({
      cleanup: false, replacements: [{ from: "voice", to: "Voice" }],
    });
  });

  it("limits both field sizes and rule count", () => {
    const max = { from: "あ".repeat(80), to: "a".repeat(80) };
    expect(normalizePreferences({ replacements: [
      max, { from: max.from + "b", to: "text" }, { from: "text", to: max.to + "b" },
    ] }).replacements).toEqual([max]);
    const rules = Array.from({ length: 51 }, (_, i) => ({ from: String(i), to: "value" }));
    expect(normalizePreferences({ replacements: rules }).replacements).toEqual(rules.slice(0, 50));
  });
});
