import { formatDictation } from "@shared/formatDictation.js";
import {
  defaultPreferences,
  normalizePreferences,
  type DictationPreferences,
} from "@shared/dictationPreferences.js";

const key = "cross-recorder-dictation-preferences";

export function loadPreferences() {
  if (typeof window === "undefined") return { preferences: defaultPreferences, error: null };
  try {
    const raw = window.localStorage.getItem(key);
    return {
      preferences: raw === null ? defaultPreferences : normalizePreferences(JSON.parse(raw)),
      error: null,
    };
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error;
    return {
      preferences: defaultPreferences,
      error: "Couldn’t read the local dictionary. Using default settings.",
    };
  }
}

export function readPreferences(): DictationPreferences {
  return loadPreferences().preferences;
}

export function savePreferences(preferences: DictationPreferences): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(normalizePreferences(preferences)));
    return true;
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return false;
  }
}

const letterNames: Record<string, string> = {
  A: "エー", B: "ビー", C: "シー", D: "ディー", E: "イー", F: "エフ", G: "ジー",
  H: "エイチ", I: "アイ", J: "ジェー", K: "ケー", L: "エル", M: "エム", N: "エヌ",
  O: "オー", P: "ピー", Q: "キュー", R: "アール", S: "エス", T: "ティー", U: "ユー",
  V: "ブイ", W: "ダブリュー", X: "エックス", Y: "ワイ", Z: "ゼット",
};

// Derive spellings from the requested output, then require an exact match
// with the selection. A correction like DNPM → pnpm tells us no other spellings.
export function spellingChoices(from: string, to: string, japanese: boolean) {
  const written = to.trim();
  if (from === written || !/^[A-Za-z]{2,6}$/.test(written)) return [];
  const initials = written.toUpperCase();
  const letters = [...initials];
  const spellings = [initials, letters.join(" ")];
  if (japanese) spellings.push(letters.map((letter) => letterNames[letter]).join(""));
  if (!spellings.includes(from)) return [];
  return spellings.filter((value) => value !== from && value !== written);
}

// Keep repeated formatting while typing bounded even for hour-long meetings.
export function previewCorrection(
  preferences: DictationPreferences,
  draft: DictationPreferences["replacements"][number],
  text: string,
  language: string,
  spellings: readonly string[] = [],
) {
  const sample = text.length <= 160 ? text : draft.from;
  const others = preferences.replacements.filter((rule) => rule.from !== draft.from);
  const extra = spellings.map((from) => ({ from, to: draft.to }));
  return formatDictation(sample, { ...preferences, replacements: [...others, draft, ...extra] }, language);
}

export function ruleLimitError(count: number, spellings: readonly string[]) {
  if (count > 50) return "Remove a rule before adding another. You can save up to 50.";
  if (count + spellings.length > 50) return "Choose fewer spellings or remove rules. You can save up to 50.";
  return null;
}

export function saveRule(
  preferences: DictationPreferences,
  draft: DictationPreferences["replacements"][number],
  editing: string | null,
  spellings: readonly string[] = [],
) {
  const rules = editing
    ? preferences.replacements.map((rule) => rule.from === editing ? draft : rule)
    : [...preferences.replacements, draft];
  const limitError = ruleLimitError(rules.length, spellings);
  if (limitError) return { preferences, error: limitError };
  for (const from of spellings) rules.push({ from, to: draft.to });
  const next = normalizePreferences({ ...preferences, replacements: rules });
  if (next.replacements.length !== rules.length) {
    return { preferences, error: "Use a unique spoken phrase and enter 1–80 characters per field without control characters." };
  }
  return savePreferences(next)
    ? { preferences: next, error: null }
    : { preferences, error: "Couldn’t save changes. Check local storage and try again." };
}

// A result and its original transcript can each have an open correction.
export function saveCorrection(from: string, to: string, previous: string | undefined, spellings: readonly string[] = []) {
  const { preferences, error } = loadPreferences();
  if (error) return error;
  const current = preferences.replacements.find((rule) => rule.from === from);
  const conflict = "This rule changed. Cancel and reopen it to review the latest version.";
  if (previous !== current?.to) return conflict;
  const additions: string[] = [];
  const allowed = spellingChoices(from, to, true);
  for (const spelling of spellings) {
    if (!allowed.includes(spelling)) return conflict;
    const existing = preferences.replacements.find((rule) => rule.from === spelling);
    if (existing && existing.to !== to.trim()) {
      return `The rule for “${spelling}” changed. Uncheck it or cancel and reopen to review it.`;
    }
    if (!existing) additions.push(spelling);
  }
  return saveRule(preferences, { from, to }, current?.from ?? null, additions).error;
}
