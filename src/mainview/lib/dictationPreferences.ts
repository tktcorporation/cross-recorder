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

// Keep repeated formatting while typing bounded even for hour-long meetings.
export function previewCorrection(
  preferences: DictationPreferences,
  draft: DictationPreferences["replacements"][number],
  text: string,
  language: string,
) {
  const sample = text.length <= 160 ? text : draft.from;
  const others = preferences.replacements.filter((rule) => rule.from !== draft.from);
  return formatDictation(sample, { ...preferences, replacements: [...others, draft] }, language);
}

export function saveRule(
  preferences: DictationPreferences,
  draft: DictationPreferences["replacements"][number],
  editing: string | null,
) {
  const rules = editing
    ? preferences.replacements.map((rule) => rule.from === editing ? draft : rule)
    : [...preferences.replacements, draft];
  const next = normalizePreferences({ ...preferences, replacements: rules });
  if (next.replacements.length !== rules.length) {
    const error = rules.length > 50
      ? "Remove a rule before adding another. You can save up to 50."
      : "Use a unique spoken phrase and enter 1–80 characters per field without control characters.";
    return { preferences, error };
  }
  return savePreferences(next)
    ? { preferences: next, error: null }
    : { preferences, error: "Couldn’t save changes. Check local storage and try again." };
}

// A result and its original transcript can each have an open correction.
export function saveCorrection(from: string, to: string, previous: string | undefined) {
  const { preferences, error } = loadPreferences();
  if (error) return error;
  const current = preferences.replacements.find((rule) => rule.from === from);
  if (previous !== current?.to) {
    return "This rule changed. Cancel and reopen it to review the latest version.";
  }
  return saveRule(preferences, { from, to }, current?.from ?? null).error;
}
