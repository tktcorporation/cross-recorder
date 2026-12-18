import type { BrowserWindow, GlobalShortcut } from "electrobun/main";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { APP_DATA_DIR } from "../../shared/constants.js";
import { DEFAULT_RECORDING, DEFAULT_MEETING, normalizeShortcut } from "../../shared/shortcuts.js";
import type { DesktopControls } from "../../shared/types.js";

type WindowControls = Pick<BrowserWindow,
  "isFullScreen" | "isMaximized" | "getFrame" | "setFrame" | "isAlwaysOnTop" | "setAlwaysOnTop"
>;
type Shortcut = Pick<typeof GlobalShortcut, "register" | "unregister">;

// Keep opt-in and registration separate. A conflicting accelerator is never ours
// to release, even if a preference was saved on a previous launch.
class ShortcutBinding {
  enabled = false;
  available = true;

  constructor(
    private readonly shortcut: Shortcut,
    public chord: string,
    private readonly preference: string,
    private readonly action: () => void,
  ) {}

  restore(): void {
    if (fs.existsSync(this.preference)) this.register();
  }

  private claim(chord: string): boolean {
    return this.shortcut.register(chord, () => {
      // Ignore queued callbacks from an old binding after switching keys.
      if (this.enabled && this.chord === chord) this.action();
    });
  }

  private register(): void {
    this.enabled = this.claim(this.chord);
    this.available = this.enabled;
  }

  private saveKey(chord: string): void {
    const path = this.preference + ".key";
    const temporary = path + "." + crypto.randomUUID();
    fs.mkdirSync(dirname(path), { recursive: true });
    try {
      fs.writeFileSync(temporary, chord, { mode: 0o600, flag: "wx" });
      fs.renameSync(temporary, path);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  setKey(next: string): void {
    if (next === this.chord && this.available) return;
    // Disabled shortcuts remain unregistered until the user opts in. For
    // active ones keep the old key until both the OS and storage accept the new one.
    if (this.enabled && !this.claim(next)) {
      throw new Error("Shortcut unavailable. Choose a different key combination.");
    }
    try {
      // A failed restore can leave an opt-in marker while the switch is off.
      // Editing that key must not silently turn the shortcut on at restart.
      if (!this.enabled) fs.rmSync(this.preference, { force: true });
      this.saveKey(next);
      if (this.enabled && !this.shortcut.unregister(this.chord)) {
        this.saveKey(this.chord);
        throw new Error("Could not release the previous shortcut.");
      }
    } catch (error) {
      if (this.enabled) this.shortcut.unregister(next);
      throw error;
    }
    this.chord = next;
    this.available = true;
  }

  setEnabled(enabled: boolean): void {
    if (!enabled) {
      fs.rmSync(this.preference, { force: true });
      if (this.enabled && !this.shortcut.unregister(this.chord)) {
        throw new Error("Could not release the keyboard shortcut.");
      }
      this.enabled = false;
      this.available = true;
      return;
    }
    if (this.enabled) return;
    const repairKey = !this.available;
    this.register();
    if (!this.enabled) return;
    try {
      if (repairKey) this.saveKey(this.chord);
      fs.mkdirSync(dirname(this.preference), { recursive: true });
      fs.writeFileSync(this.preference, "", { mode: 0o600, flag: "a" });
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  dispose(): void {
    if (this.enabled) this.shortcut.unregister(this.chord);
    this.enabled = false;
  }
}

function normalizeKey(input: string): string | null {
  return normalizeShortcut(input, process.platform === "darwin");
}

function loadKey(preference: string, fallback: string): string | null {
  try {
    return normalizeKey(fs.readFileSync(preference + ".key", "utf8").trim());
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error)) throw error;
    // Only legacy opt-ins without a saved key can safely use the default.
    return error.code === "ENOENT" ? fallback : null;
  }
}

export class DesktopControlsService {
  private desktop?: {
    window: WindowControls;
    recording: ShortcutBinding;
    meeting?: ShortcutBinding;
  };
  private original?: { frame: ReturnType<WindowControls["getFrame"]>; onTop: boolean };

  constructor(
    private readonly preference = join(homedir(), APP_DATA_DIR, "global-shortcut.enabled"),
  ) {}

  attach(window: WindowControls, shortcut: Shortcut, toggle: () => void, onPromote?: () => void): void {
    this.dispose();
    const meetingPreference = join(dirname(this.preference), "meeting-shortcut.enabled");
    const recordingKey = loadKey(this.preference, DEFAULT_RECORDING);
    const meetingKey = loadKey(meetingPreference, DEFAULT_MEETING);
    const recording = new ShortcutBinding(shortcut, recordingKey ?? DEFAULT_RECORDING, this.preference, toggle);
    const validMeeting = meetingKey !== null && meetingKey !== recording.chord;
    const fallbackMeeting = recording.chord === DEFAULT_MEETING ? DEFAULT_RECORDING : DEFAULT_MEETING;
    const meeting = onPromote ? new ShortcutBinding(
      shortcut, validMeeting ? meetingKey : fallbackMeeting, meetingPreference,
      () => { if (recording.enabled) onPromote(); },
    ) : undefined;
    this.desktop = { window, recording, meeting };
    // Never register an unrequested default if a saved key became invalid.
    if (recordingKey) recording.restore();
    else recording.available = false;
    if (meeting && !validMeeting) meeting.available = false;
    else if (recording.enabled) meeting?.restore();
  }

  getState(): DesktopControls {
    const { recording, meeting } = this.desktop ?? {};
    return {
      accelerator: recording?.chord ?? DEFAULT_RECORDING,
      shortcutEnabled: recording?.enabled ?? false,
      shortcutAvailable: recording?.available ?? true,
      meetingAccelerator: meeting?.chord,
      meetingShortcutEnabled: meeting?.enabled ?? false,
      meetingShortcutAvailable: meeting?.available,
      compact: this.original !== undefined,
    };
  }

  setShortcutKey(target: "recording" | "meeting", accelerator: string): DesktopControls {
    if (!this.desktop) throw new Error("Desktop controls are not ready.");
    if (target !== "recording" && target !== "meeting") throw new Error("Unknown shortcut.");
    const binding = this.desktop[target];
    if (!binding) throw new Error("This shortcut is unavailable.");
    const normalized = typeof accelerator === "string" && normalizeKey(accelerator);
    if (!normalized) throw new Error("Invalid shortcut. Choose a different key combination.");
    const other = target === "recording" ? this.desktop.meeting : this.desktop.recording;
    if (other?.chord === normalized) {
      throw new Error("Recording and meeting shortcuts must be different.");
    }
    binding.setKey(normalized);
    return this.getState();
  }

  setGlobalShortcut(enabled: boolean): DesktopControls {
    if (!this.desktop) throw new Error("Desktop controls are not ready.");
    if (!enabled) this.desktop.meeting?.setEnabled(false);
    this.desktop.recording.setEnabled(enabled);
    return this.getState();
  }

  setMeetingShortcut(enabled: boolean): DesktopControls {
    if (!this.desktop) throw new Error("Desktop controls are not ready.");
    if (!enabled || this.desktop.recording.enabled) this.desktop.meeting?.setEnabled(enabled);
    return this.getState();
  }

  setCompactMode(enabled: boolean): DesktopControls {
    if (!this.desktop) throw new Error("Desktop controls are not ready.");
    const { window } = this.desktop;
    // The window manager owns fullscreen/maximized geometry. Never overwrite
    // the saved normal frame with those dimensions.
    if (enabled === Boolean(this.original) || window.isFullScreen() || window.isMaximized()) {
      return this.getState();
    }
    if (this.original) {
      const { frame, onTop } = this.original;
      window.setFrame(frame.x, frame.y, frame.width, frame.height);
      window.setAlwaysOnTop(onTop);
      this.original = undefined;
    } else {
      const frame = window.getFrame();
      const onTop = window.isAlwaysOnTop();
      window.setFrame(frame.x, frame.y, 380, 170);
      try {
        window.setAlwaysOnTop(true);
      } catch (error) {
        window.setFrame(frame.x, frame.y, frame.width, frame.height);
        throw error;
      }
      this.original = { frame, onTop };
    }
    return this.getState();
  }

  dispose(): void {
    this.desktop?.meeting?.dispose();
    this.desktop?.recording.dispose();
    this.desktop = undefined;
    this.original = undefined;
  }
}
