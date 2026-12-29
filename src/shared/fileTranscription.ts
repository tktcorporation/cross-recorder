/** The host retains both paths and all transcript text. Only the result name is shown. */
export type FileTranscriptionState = {
  /** Ignore older snapshots that arrive after a status event. */
  revision: number;
  phase: "idle" | "ready" | "choosing" | "working" | "done" | "partial" | "error";
  language?: string;
  outputName?: string;
  error?: "busy" | "unsupported" | "access" | "language" | "recognition" | "no-speech" | "save" | "reveal" | "decode";
};

export type FileTranscriptionCommand =
  | { revision: number; action: "choose"; language: string }
  | { revision: number; action: "dismiss" | "reveal" | "request-speech" };

/** Keep the user's region and script. An empty API language means no local choice yet. */
export function fileSpeechLanguage(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 255) return;
  try {
    const locale = new Intl.Locale(value.trim().replaceAll("_", "-"));
    if (locale.language && locale.language !== "und" && locale.language !== "auto") return locale.baseName;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
}

/** Both local-only paths use the same regional model for a bare code. */
export function localSpeechLocale(language: unknown): string | undefined {
  const choice = fileSpeechLanguage(language);
  if (!choice) return;
  const region = !choice.includes("-") && new Intl.Locale(choice).maximize().region;
  return region ? `${choice}-${region}` : choice;
}

/** The Mac helper selects a model by language, script and region. Never silently drop a variant. */
export function dictationModelLocale(language: unknown): string | undefined {
  const locale = localSpeechLocale(language);
  if (locale && /^[a-z]{2,3}(?:-[a-z]{4})?(?:-(?:[a-z]{2}|[0-9]{3}))?$/i.test(locale)) return locale;
}
