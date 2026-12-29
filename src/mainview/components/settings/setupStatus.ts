import type { Access, DictationAccessKind, PermissionReport } from "@shared/permissions.js";
import { dictationModelLocale } from "@shared/fileTranscription.js";
import type { DesktopControls, TranscriptionConfig } from "@shared/types.js";
import { omitNullishEntries } from "@/lib/utils.js";

export const defaults: TranscriptionConfig = {
  apiKey: "",
  apiBaseUrl: "https://api.openai.com/v1",
  model: "whisper-1",
  language: "ja",
  useNative: true,
};

export function speechConfig(values: Partial<TranscriptionConfig>) {
  return { ...defaults, ...omitNullishEntries(values) };
}

// Never put credentials or query parameters from a custom URL in a hint.
export function serviceHost(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.host
      : null;
  } catch {
    return null;
  }
}

export function appleLanguageError(config: TranscriptionConfig) {
  if (!config.language.trim()) return "Choose a language for Apple speech recognition.";
  if (config.speechTranscriber && !dictationModelLocale(config.language))
    return "Enter a valid language code, such as ja-JP.";
  return null;
}

export function speechAction(
  config: TranscriptionConfig,
  nativeAvailable: boolean,
) {
  if (nativeAvailable && config.useNative) return appleLanguageError(config);
  if (config.useNative && config.speechTranscriber) return "Choose a speech service";
  if (!config.apiKey.trim()) return "Add a speech API key";
  if (!serviceHost(config.apiBaseUrl)) return "Fix the speech API URL";
  if (!config.model.trim()) return "Enter a speech model";
  return null;
}

export function apiReady(config: TranscriptionConfig) {
  return speechAction(config, false) === null;
}

export type SetupPermission = {
  kind: DictationAccessKind | "accessibility";
  access: Exclude<Access, "granted">;
};

// Shortcuts use native capture whenever available. The recorder button and
// Space use the WebView unless an AVFoundation input is explicitly selected.
export function usesWebViewMic(nativeMic: boolean, selectedMicId: string | null, source: "shortcut" | "recorder") {
  return !nativeMic || (source === "recorder" && !selectedMicId?.startsWith("avf:"));
}

export function canRequestPermission({ kind, access }: SetupPermission, attempted: boolean) {
  if (kind === "accessibility") return !attempted && (access === "not-granted" || access === "prompt");
  // A failed or interrupted request may leave the OS decision pending.
  return access === "prompt";
}

// An unavailable helper must not hide a permission we can actually request.
export function nextPermission(
  report: PermissionReport,
  { nativeMic, appleSpeech }: { nativeMic: boolean; appleSpeech: boolean },
): SetupPermission | null {
  let unknown: SetupPermission | null = null;
  for (const kind of ["microphone", "speech", "accessibility"] as const) {
    if (kind === "microphone" && !nativeMic) continue;
    if (kind === "speech" && !appleSpeech) continue;
    const access = report[kind] ?? "unknown";
    if (access === "granted") continue;
    if (access !== "unknown") return { kind, access };
    unknown ??= { kind, access };
  }
  return unknown;
}

export function permissionAction(permission: SetupPermission | null) {
  if (!permission || permission.access === "unknown") return null;
  if (permission.access === "restricted") return "Review dictation permissions";
  switch (permission.kind) {
    case "microphone": return "Allow microphone access";
    case "speech": return "Allow speech recognition";
    case "accessibility": return "Allow text insertion";
  }
}

export function setupStatus(
  speech: string | null,
  desktop: Pick<
    DesktopControls,
    "globeEnabled" | "accelerator" | "shortcutAvailable" | "shortcutEnabled"
  >,
  enabled: boolean,
  microphone: PermissionState | null,
) {
  const shortcut = desktop.globeEnabled
    ? null
    : !desktop.accelerator
    ? "Check desktop controls"
    : !desktop.shortcutAvailable
    ? "Resolve shortcut conflict"
    : !desktop.shortcutEnabled
    ? "Enable global shortcut"
    : null;
  const step = speech ? 0 : shortcut ? 1 : !enabled ? 2 : 3;
  const blocked = microphone === "denied";
  const action = blocked
    ? "Allow microphone access"
    : speech ?? shortcut ?? (!enabled ? "Turn on dictation" : null);
  return {
    step,
    action,
    shortcut,
    blocked,
    completed: [!speech, !shortcut, step === 3 && !blocked],
  };
}
