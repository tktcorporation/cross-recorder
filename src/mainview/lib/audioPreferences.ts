import type { AudioDevice } from "@shared/types.js";

const key = "cross-recorder-audio-sources";
export const MIC_UNAVAILABLE_ERROR = "Selected microphone unavailable. Reconnect it or choose another microphone.";

export type AudioPreferences = {
  selectedMicId: string | null;
  selectedMicLabel: string | null;
  micEnabled: boolean;
  systemAudioEnabled: boolean;
};

const defaults: AudioPreferences = {
  selectedMicId: null,
  selectedMicLabel: null,
  micEnabled: true,
  systemAudioEnabled: false,
};

function deviceLabel(label: string): string | null {
  const name = label.trim();
  // Never identify a physical device by a synthetic or generic name.
  if (!name || /^(default\b|communications\b|マイク$)/i.test(name)) return null;
  if (/^(?:usb |built-in |internal |external )?(?:mic(?:rophone)?|audio device)(?: \d+| \([a-f\d]+\))?$/i.test(name)) return null;
  return name;
}

export function loadAudioPreferences(): AudioPreferences {
  if (typeof window === "undefined") return defaults;
  try {
    const raw = window.localStorage?.getItem(key);
    if (!raw) return defaults;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return defaults;
    const id = "selectedMicId" in value && typeof value.selectedMicId === "string"
      && value.selectedMicId.trim() && value.selectedMicId !== "default" ? value.selectedMicId : null;
    return {
      selectedMicId: id,
      selectedMicLabel: id && "selectedMicLabel" in value && typeof value.selectedMicLabel === "string"
        ? deviceLabel(value.selectedMicLabel) : null,
      micEnabled: !("micEnabled" in value && value.micEnabled === false),
      systemAudioEnabled: "systemAudioEnabled" in value && value.systemAudioEnabled === true,
    };
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error;
    return defaults;
  }
}

export function saveAudioPreferences({
  selectedMicId, selectedMicLabel, micEnabled, systemAudioEnabled,
}: AudioPreferences): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(key, JSON.stringify({
      selectedMicId, selectedMicLabel, micEnabled, systemAudioEnabled,
    }));
  } catch (error) {
    // A restricted webview can still use its in-memory selections.
    if (!(error instanceof DOMException)) throw error;
  }
}

// The browser may rotate opaque IDs between launches. Match only a label
// unique both when selected and now. Never substitute the OS default.
export function reconcileSelectedMic(
  devices: AudioDevice[], selectedMicId: string | null, selectedMicLabel: string | null,
) {
  if (!selectedMicId || selectedMicId === "default") {
    return { selectedMicId: null, selectedMicLabel: null };
  }
  const exact = devices.find((d) => d.deviceId === selectedMicId);
  if (selectedMicId === "communications") return { selectedMicId, selectedMicLabel: null };
  // Null is a persisted ID-only choice. A scan with fewer devices cannot
  // prove that a previously ambiguous name has become safe to reuse.
  if (!selectedMicLabel) return { selectedMicId, selectedMicLabel: null };
  const label = deviceLabel(selectedMicLabel);
  if (exact?.label.trim() && exact.label.trim() !== label) return { selectedMicId, selectedMicLabel: null };
  const matches = label ? devices.filter((d) =>
    !d.isDefault && d.deviceId !== "default" && d.deviceId !== "communications" && d.label.trim() === label,
  ) : [];
  if (matches.length > 1) return { selectedMicId, selectedMicLabel: null };
  return {
    selectedMicId: exact?.deviceId ?? matches[0]?.deviceId ?? selectedMicId,
    selectedMicLabel: label,
  };
}
