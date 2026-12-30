import { formatDictation } from "@shared/formatDictation.js";
import { fileSpeechLanguage, localSpeechLocale } from "@shared/fileTranscription.js";
import type { TranscriptionConfig } from "@shared/types.js";
import {
  defaultPreferences,
  normalizePreferences,
  type DictationPreferences,
} from "@shared/dictationPreferences.js";

const key = "cross-recorder-dictation-preferences";

// Match the language TranscriptionService passes to dictation cleanup.
// The API uses the original setting, including custom language codes.
export function correctionLanguage(config: Pick<TranscriptionConfig, "useNative" | "language">, nativeAvailable: boolean) {
  return nativeAvailable && config.useNative ? localSpeechLocale(config.language) ?? config.language : config.language;
}

// Settings and open corrections share a window, so localStorage writes do
// not fire a storage event. Publish only successful changes to open forms.
type CorrectionChange = { preferences: DictationPreferences } | { language: string };
const listeners = new Set<(change: CorrectionChange) => void>();

export function watchCorrectionSettings(listener: (change: CorrectionChange) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyCorrectionSettings(change: CorrectionChange) {
  for (const listener of listeners) listener(change);
}

type PreferenceState = { preferences: DictationPreferences; error: string | null; damaged?: string; unavailable?: true };

export function loadPreferences(): PreferenceState {
  if (typeof window === "undefined") return { preferences: defaultPreferences, error: null };
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(key);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return { preferences: defaultPreferences, unavailable: true, error: "Couldn’t read the local dictionary. Check local storage and try again." };
  }
  if (raw === null) return { preferences: defaultPreferences, error: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return {
      preferences: defaultPreferences,
      error: "The local dictionary is damaged. Reset it in Settings to clear saved rules and restore Standard cleanup.",
      damaged: raw,
    };
  }
  return { preferences: normalizePreferences(parsed), error: null };
}

// Only replace the exact unreadable value the user chose to reset.
export function resetDamagedPreferences(damaged: string): PreferenceState {
  const current = loadPreferences();
  if (current.damaged === undefined) {
    return { ...current, error: current.error ?? "The dictionary changed. Review the latest settings." };
  }
  if (current.damaged !== damaged) {
    return { ...current, error: "The dictionary changed and is still damaged. Resetting clears saved rules and restores Standard cleanup." };
  }
  return savePreferences(defaultPreferences)
    ? { preferences: defaultPreferences, error: null }
    : { ...current, error: "Couldn’t reset the dictionary. Check local storage and try again." };
}

export function readPreferences(): DictationPreferences {
  return loadPreferences().preferences;
}

export function savePreferences(preferences: DictationPreferences): boolean {
  const next = normalizePreferences(preferences);
  try {
    window.localStorage.setItem(key, JSON.stringify(next));
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return false;
  }
  notifyCorrectionSettings({ preferences: next });
  return true;
}

const letterNames: Record<string, string> = {
  A: "エー", B: "ビー", C: "シー", D: "ディー", E: "イー", F: "エフ", G: "ジー",
  H: "エイチ", I: "アイ", J: "ジェー", K: "ケー", L: "エル", M: "エム", N: "エヌ",
  O: "オー", P: "ピー", Q: "キュー", R: "アール", S: "エス", T: "ティー", U: "ユー",
  V: "ブイ", W: "ダブリュー", X: "エックス", Y: "ワイ", Z: "ゼット",
};

// Settings can start with only the requested output. A typed or selected
// source must match exactly: DNPM → pnpm tells us no other spellings.
export function spellingChoices(from: string, to: string, japanese: boolean) {
  const written = to.trim();
  if (from === written || !/^[A-Za-z]{2,6}$/.test(written)) return [];
  const initials = written.toUpperCase();
  const letters = [...initials];
  const spellings = [initials, letters.join(" ")];
  if (japanese) spellings.push(letters.map((letter) => letterNames[letter]).join(""));
  if (from && !spellings.includes(from)) return [];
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

function ruleLimitError(count: number, spellings: readonly string[]) {
  if (count > 50) return "Remove a rule before adding another. You can save up to 50.";
  if (count + spellings.length > 50) return "Choose fewer spellings or remove rules. You can save up to 50.";
  return null;
}

type Rule = DictationPreferences["replacements"][number];

// Without a typed phrase the first checked spelling takes its place. Each
// checked form uses one slot and remains independently editable after saving.
export function editorRule(
  preferences: DictationPreferences, draft: Rule, editing: Rule | null, checked: readonly string[], language?: string,
) {
  const { replacements } = preferences;
  const japanese = /^ja(?:-|$)/.test(fileSpeechLanguage(language) ?? "");
  const spoken = draft.from.trim();
  const chooseSource = editing === null && draft.from === "";
  const choices = !chooseSource && !spoken ? [] : spellingChoices(spoken, draft.to, japanese)
    .filter(value => !replacements.some(rule => rule.from === value));
  const stale = checked.some(value => !choices.includes(value));
  const from = chooseSource ? checked[0] ?? "" : draft.from;
  const spellings = chooseSource ? checked.slice(1) : checked;
  let preview: DictationPreferences | undefined;
  let error = null;
  if (stale) error = "Available spellings changed. Review your choices.";
  else if (editing && replacements.find(rule => rule.from === editing.from)?.to !== editing.to) {
    error = "This rule changed. Cancel and reopen it to review the latest version.";
  } else if (draft.from && !spoken) {
    error = "Spoken contains only spaces. Clear it or enter a phrase.";
  } else if (draft.to && !draft.to.trim()) {
    error = "Written contains only spaces. Enter the text to insert.";
  } else if (spoken !== editing?.from && replacements.some(rule => rule.from === spoken)) {
    error = "This spoken phrase already has a rule. Edit it below.";
  } else if (from.trim() && draft.to.trim()) {
    const next = planRule(preferences, { from, to: draft.to }, editing?.from ?? null, spellings);
    error = next.error;
    if (!error) preview = next.preferences;
  }
  return { choices, stale, from, spellings, error, preview };
}

export function saveEditorRule(draft: Rule, editing: Rule | null, checked: readonly string[], language?: string) {
  const current = loadPreferences();
  if (current.error) return current;
  const { preview, error } = editorRule(current.preferences, draft, editing, checked, language);
  if (!preview) return { ...current, error: error ?? "Enter or choose a spoken phrase and its written form." };
  return commitRule(current.preferences, preview);
}

function planRule(
  preferences: DictationPreferences,
  draft: Rule,
  editing: string | null,
  spellings: readonly string[],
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
  return { preferences: next, error: null };
}

function commitRule(preferences: DictationPreferences, next: DictationPreferences) {
  return savePreferences(next)
    ? { preferences: next, error: null }
    : { preferences, error: "Couldn’t save changes. Check local storage and try again." };
}

export function saveRule(preferences: DictationPreferences, draft: Rule, editing: string | null, spellings: readonly string[] = []) {
  const plan = planRule(preferences, draft, editing, spellings);
  return plan.error ? plan : commitRule(preferences, plan.preferences);
}

// Check the same draft against live preferences for both preview and save.
export function checkCorrection(
  preferences: DictationPreferences, from: string, to: string, previous: string | undefined, spellings: readonly string[],
) {
  const current = preferences.replacements.find((rule) => rule.from === from);
  const conflict = "This rule changed. Cancel and reopen it to review the latest version.";
  const additions: string[] = [];
  if (previous !== current?.to) return { additions, error: conflict };
  const allowed = spellingChoices(from, to, true);
  for (const spelling of spellings) {
    if (!allowed.includes(spelling)) return { additions, error: conflict };
    const existing = preferences.replacements.find((rule) => rule.from === spelling);
    if (existing && existing.to !== to.trim()) {
      return { additions, error: `The rule for “${spelling}” changed. Uncheck it or cancel and reopen to review it.` };
    }
    if (!existing) additions.push(spelling);
  }
  const count = preferences.replacements.length + (current ? 0 : 1);
  return { additions, error: ruleLimitError(count, additions) };
}

// A result and its original transcript can each have an open correction.
export function saveCorrection(from: string, to: string, previous: string | undefined, spellings: readonly string[] = []) {
  const { preferences, error } = loadPreferences();
  if (error) return error;
  const checked = checkCorrection(preferences, from, to, previous, spellings);
  if (checked.error) return checked.error;
  return saveRule(preferences, { from, to }, previous === undefined ? null : from, checked.additions).error;
}
