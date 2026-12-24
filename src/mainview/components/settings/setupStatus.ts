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

export function speechAction(
  config: TranscriptionConfig,
  nativeAvailable: boolean,
) {
  if (nativeAvailable && config.useNative)
    return config.language.trim() ? null : "Choose a speech language";
  if (!config.apiKey.trim()) return "Add a speech API key";
  if (!serviceHost(config.apiBaseUrl)) return "Fix the speech API URL";
  if (!config.model.trim()) return "Enter a speech model";
  return null;
}

export function apiReady(config: TranscriptionConfig) {
  return speechAction(config, false) === null;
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
