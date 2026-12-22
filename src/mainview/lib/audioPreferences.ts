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

type AudioProfiles = { voice: AudioPreferences; meeting: AudioPreferences };

function parsePreferences(value: unknown): AudioPreferences {
  if (!value || typeof value !== "object") return defaults;
  const id = "selectedMicId" in value && typeof value.selectedMicId === "string"
    && value.selectedMicId.trim() && value.selectedMicId !== "default" ? value.selectedMicId : null;
  return {
    selectedMicId: id,
    selectedMicLabel: id && "selectedMicLabel" in value && typeof value.selectedMicLabel === "string"
      ? id.startsWith("avf:") ? value.selectedMicLabel : deviceLabel(value.selectedMicLabel) : null,
    micEnabled: !("micEnabled" in value && value.micEnabled === false),
    systemAudioEnabled: "systemAudioEnabled" in value && value.systemAudioEnabled === true,
  };
}

export function loadAudioProfiles(): AudioProfiles {
  const fallback = { voice: defaults, meeting: defaults };
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage?.getItem(key);
    if (!raw) return fallback;
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && ("voice" in value || "meeting" in value)) {
      return {
        voice: "voice" in value ? { ...parsePreferences(value.voice), systemAudioEnabled: false } : defaults,
        meeting: "meeting" in value ? parsePreferences(value.meeting) : defaults,
      };
    }
    // Both modes previously shared one selection. Never enable another source during migration.
    const legacy = parsePreferences(value);
    return { voice: { ...legacy, systemAudioEnabled: false }, meeting: legacy };
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error;
    return fallback;
  }
}

export function saveAudioProfiles(profiles: AudioProfiles): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(key, JSON.stringify(profiles));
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
  // AVFoundation identifiers are stable. Names are only for display, even
  // when the selected microphone is unplugged or shares a name with another.
  if (selectedMicId.startsWith("avf:")) {
    return { selectedMicId, selectedMicLabel: exact?.label ?? selectedMicLabel };
  }
  if (selectedMicId === "communications") return { selectedMicId, selectedMicLabel: null };
  // Null is a persisted ID-only choice. A scan with fewer devices cannot
  // prove that a previously ambiguous name has become safe to reuse.
  if (!selectedMicLabel) return { selectedMicId, selectedMicLabel: null };
  const label = deviceLabel(selectedMicLabel);
  if (exact?.label.trim() && exact.label.trim() !== label) return { selectedMicId, selectedMicLabel: null };
  const matches = label ? devices.filter((d) =>
    (!d.isDefault || d.deviceId.startsWith("avf:")) &&
    d.deviceId !== "default" && d.deviceId !== "communications" && d.label.trim() === label,
  ) : [];
  if (matches.length > 1) return { selectedMicId, selectedMicLabel: null };
  return {
    selectedMicId: exact?.deviceId ?? matches[0]?.deviceId ?? selectedMicId,
    selectedMicLabel: label,
  };
}
