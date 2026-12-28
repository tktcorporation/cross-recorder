export type DictationPreferences = {
  cleanup: boolean;
  fillerModel?: "apple" | "ollama";
  replacements: { from: string; to: string }[];
};

export const defaultPreferences: DictationPreferences = { cleanup: true, replacements: [] };

export type FillerModelStatus = "ready" | "english-only" | "unavailable";

// "um" is an article in Portuguese and a preposition in German. Auto
// detection provides no reliable language tag with the plain-text result.
export function supportsFillerRemoval(language: unknown): boolean {
  return typeof language === "string" && /^(?:ja|jpn|en|eng)(?:[-_][a-z]{4})?(?:[-_](?:[a-z]{2}|\d{3}))?$/i.test(language);
}

function validField(value: unknown): value is string {
  // Reject controls before trimming, including line breaks at either end.
  return typeof value === "string" && value.length <= 160 &&
    !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value) &&
    value.trim().length > 0 && Array.from(value).length <= 80;
}

/** Treat storage and the renderer RPC as untrusted input. First matching entry wins. */
export function normalizePreferences(input: unknown): DictationPreferences {
  const result: DictationPreferences = { cleanup: defaultPreferences.cleanup, replacements: [] };
  if (!input || typeof input !== "object" || Array.isArray(input)) return result;
  if ("cleanup" in input && typeof input.cleanup === "boolean") {
    result.cleanup = input.cleanup;
    const model = "fillerModel" in input && Object.hasOwn(input, "fillerModel") ? input.fillerModel : undefined;
    if (input.cleanup && Object.hasOwn(input, "cleanup") && (model === "apple" || model === "ollama")) {
      result.fillerModel = model;
    }
  }
  if (!("replacements" in input) || !Array.isArray(input.replacements)) return result;

  const seen = new Set<string>();
  for (const entry of input.replacements.slice(0, 50)) {
    if (!entry || typeof entry !== "object" || !validField(entry.from) || !validField(entry.to)) continue;
    const from = entry.from.trim();
    if (seen.has(from)) continue;
    seen.add(from);
    result.replacements.push({ from, to: entry.to.trim() });
  }
  return result;
}
