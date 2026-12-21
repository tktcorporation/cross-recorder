import type { Access, PermissionKind, PermissionReport } from "@shared/permissions.js";
import type { DesktopControls } from "../../hooks/useDesktopControls.js";

type Row = {
  label: string;
  status: string;
  hint?: string;
  settings?: PermissionKind;
  action?: "request" | "verify";
  tone?: "warning" | "ready";
};

export type Verification = "passed" | "failed";

type Inputs = {
  verification?: Verification;
  platform: string;
  desktop: Pick<DesktopControls, "pending" | "shortcutEnabled" | "shortcutAvailable" | "accelerator" | "meetingShortcutAvailable" | "meetingShortcutEnabled" | "pasteLastShortcutAvailable" | "pasteLastShortcutEnabled">;
  microphone: PermissionState | null;
  permissions?: PermissionReport;
  appleSpeech?: boolean;
};

const statusNames: Record<Access, string> = {
  granted: "Allowed",
  denied: "Blocked",
  restricted: "Restricted",
  prompt: "Not requested",
  "not-granted": "Not verified",
  unknown: "Unknown",
};

function accessRow(
  label: string,
  access: Access | undefined,
  hint: string,
  kind?: PermissionKind,
): Row {
  if (!access) return { label, status: "Checking…" };
  const status = statusNames[access];
  if (access === "granted") return { label, status, tone: "ready" };
  if (access === "restricted") return {
    label, status, tone: "warning",
    hint: "Contact your device administrator.",
  };
  return {
    label, status, hint,
    settings: access === "prompt" ? undefined : kind,
    tone: access === "denied" || access === "not-granted" ? "warning" : undefined,
  };
}

export function permissionRows({
  platform, desktop, microphone, permissions, appleSpeech, verification,
}: Inputs): Row[] {
  const rows: Row[] = [];
  const mac = platform === "darwin";
  const win = platform === "win32";
  const preview = platform === "browser-preview";
  if (!preview) {
    const shortcut = (label: string, available: boolean, enabled: boolean): Row => {
      if (desktop.pending) return { label, status: "Checking…" };
      if (!desktop.accelerator) return { label, status: "Unknown", hint: "Reopen Settings to check registration." };
      if (!available) return {
        label, status: "Unavailable", tone: "warning",
        hint: "Choose an unused shortcut above, then turn it on.",
      };
      if (!enabled) return { label, status: "Off", hint: "Turn on the shortcut to record from other apps." };
      return { label, status: "Registered", tone: "ready",
        hint: platform === "linux" && label === "Global shortcut"
          ? "Shortcuts use X11 and may not work across Wayland apps." : undefined,
      };
    };
    rows.push(shortcut("Global shortcut", desktop.shortcutAvailable, desktop.shortcutEnabled));
    if (desktop.meetingShortcutEnabled || desktop.meetingShortcutAvailable === false) {
      rows.push(shortcut("Meeting shortcut", desktop.meetingShortcutAvailable !== false, Boolean(desktop.meetingShortcutEnabled)));
    }
    if (mac && (desktop.pasteLastShortcutEnabled || desktop.pasteLastShortcutAvailable === false)) {
      rows.push(shortcut("Paste last dictation", desktop.pasteLastShortcutAvailable !== false, Boolean(desktop.pasteLastShortcutEnabled)));
    }
  }

  const current = (kind: PermissionKind) => !mac ? undefined : permissions ? permissions[kind] ?? "unknown" : undefined;
  // Either layer can deny access. A browser prompt alone cannot override
  // macOS's own decision about the application.
  const native = current("microphone");
  const mic = microphone === "denied" && native !== "restricted" ? "denied"
    : native && native !== "unknown" ? native
    : mac && !permissions ? undefined : microphone ?? "unknown";
  rows.push(accessRow("Microphone", mic,
    mic === "prompt" ? "Start a microphone recording and allow access when asked."
      : mac ? "Allow Cross Recorder under Microphone."
      : win ? "Turn on Microphone access and Let desktop apps access your microphone."
      : preview ? "Allow microphone access in your browser’s site settings."
      : "Allow microphone access and check the input in Sound settings.",
    mac || win ? "microphone" : undefined));

  if (mac) {
    const accessibility = current("accessibility");
    const insertion = accessRow("Text insertion", accessibility,
      "Enable Cross Recorder in Accessibility. Shortcuts and manual copy still work.", "accessibility");
    if (accessibility === "not-granted") {
      insertion.status = "Not active";
      insertion.action = "request";
    }
    rows.push(insertion);
    if (appleSpeech === false) {
      rows.push({ label: "Apple speech recognition", status: "Not needed", hint: "You’re using API transcription." });
    } else {
      const speech = current("speech");
      rows.push(accessRow("Apple speech recognition", speech,
        speech === "prompt" ? "Allow Speech Recognition on your first Apple transcription."
          : "Allow Cross Recorder under Speech Recognition.", "speech"));
    }
    const screen = current("screen");
    // Screen preflight alone can't establish whether audio capture works.
    if (screen === "not-granted" || screen === "unknown") {
      rows.push(verification === "passed" ? {
        label: "System audio", status: "Check passed", tone: "ready",
        hint: "Sources available. No audio was recorded.",
      } : {
        label: "System audio", status: verification === "failed" ? "Check incomplete" : "Not verified",
        settings: "screen", action: "verify",
        hint: "Check Screen & System Audio Recording. Verification may ask for access but won’t record.",
      });
    } else {
      rows.push(accessRow("System audio", screen,
        "Allow Screen & System Audio Recording.", "screen"));
    }
  } else {
    if (win) rows.push({ label: "Text insertion", status: "Field dependent", hint: "Use an Edit or RichEdit field. Copy text for unsupported fields." });
    if (platform === "linux") {
      rows.push({ label: "Text insertion", status: "Manual check", hint: "Enable AT-SPI. On Debian or Ubuntu, install python3-gi and gir1.2-atspi-2.0." });
      rows.push({ label: "System audio", status: "Manual check", hint: "Use PipeWire or PulseAudio with a monitor source." });
    } else {
      rows.push({ label: "System audio", status: "Per recording", hint: "Choose a source that offers audio and turn on audio sharing." });
    }
  }
  return rows;
}
