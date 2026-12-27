import type { GlobalShortcut } from "electrobun/main";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { APP_DATA_DIR } from "../../shared/constants.js";
import {
  DEFAULT_RECORDING, DEFAULT_MEETING, DEFAULT_PASTE_LAST,
  isPasteLastShortcutAllowed, isReservedPasteShortcut, normalizeShortcut, type ShortcutTarget,
} from "../../shared/shortcuts.js";
import type { DesktopControls } from "../../shared/types.js";
import type { GlobeShortcut } from "./GlobeShortcut.js";
import type { FloatingWindow } from "./FloatingWindow.js";

type WindowControls = Pick<FloatingWindow, "dispose">;
type Shortcut = Pick<typeof GlobalShortcut, "register" | "unregister">;

// Keep opt-in and registration separate. A conflicting accelerator is never ours
// to release, even if a preference was saved on a previous launch.
class ShortcutBinding {
  enabled = false;
  available = true;
  private invalidSavedKey = false;

  constructor(
    private readonly shortcut: Shortcut,
    public chord: string,
    private readonly preference: string,
    private readonly action: () => void,
    private readonly onDisabled?: () => void,
  ) {}

  restore(): void {
    if (fs.existsSync(this.preference)) this.register();
  }

  markInvalid(): void {
    this.invalidSavedKey = true;
    this.available = false;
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
    this.invalidSavedKey = false;
    this.available = true;
  }

  setEnabled(enabled: boolean): void {
    if (!enabled) {
      fs.rmSync(this.preference, { force: true });
      if (this.enabled && !this.shortcut.unregister(this.chord)) {
        throw new Error("Could not release the keyboard shortcut.");
      }
      this.deactivate();
      // Turning off recording also disables its dependent shortcuts, but
      // their invalid saved keys still need repair on the next opt-in.
      this.available = !this.invalidSavedKey;
      return;
    }
    if (this.enabled) return;
    const repairKey = !this.available;
    this.register();
    if (!this.enabled) return;
    try {
      if (repairKey) {
        this.saveKey(this.chord);
        this.invalidSavedKey = false;
      }
      fs.mkdirSync(dirname(this.preference), { recursive: true });
      fs.writeFileSync(this.preference, "", { mode: 0o600, flag: "a" });
    } catch (error) {
      this.dispose();
      this.available = !this.invalidSavedKey;
      throw error;
    }
  }

  dispose(): void {
    if (this.enabled) this.shortcut.unregister(this.chord);
    this.deactivate();
  }

  private deactivate(): void {
    if (!this.enabled) return;
    this.enabled = false;
    this.onDisabled?.();
  }
}

function normalizeKey(input: string): string | null {
  return normalizeShortcut(input, process.platform === "darwin");
}

function loadKey(preference: string, fallback: string): string | null {
  try {
    const key = normalizeKey(fs.readFileSync(preference + ".key", "utf8").trim());
    return key && isReservedPasteShortcut(key, process.platform === "darwin") ? null : key;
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
    pasteLast?: ShortcutBinding;
  };

  constructor(
    private readonly preference = join(homedir(), APP_DATA_DIR, "global-shortcut.enabled"),
    private readonly onPasteLastDisabled?: () => void,
    private readonly globe?: GlobeShortcut,
  ) {}

  attach(
    window: WindowControls, shortcut: Shortcut, toggle: () => void,
    onPromote?: () => void, onPasteLast?: () => void,
  ): void {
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
    let pasteLast: ShortcutBinding | undefined;
    let validPasteLast = false;
    if (onPasteLast) {
      const preference = join(dirname(this.preference), "paste-last-shortcut.enabled");
      const key = loadKey(preference, DEFAULT_PASTE_LAST);
      const taken = [recording.chord, meeting?.chord];
      // Only offer the fallback for explicit repair. Never register it on launch.
      const fallback = !taken.includes(DEFAULT_PASTE_LAST) ? DEFAULT_PASTE_LAST
        : !taken.includes(DEFAULT_MEETING) ? DEFAULT_MEETING : DEFAULT_RECORDING;
      const chord = key && !taken.includes(key) && isPasteLastShortcutAllowed(key) ? key : null;
      validPasteLast = chord !== null;
      let lastPress = -Infinity;
      pasteLast = new ShortcutBinding(shortcut, chord ?? fallback, preference, () => {
        // OS key repeat can outlive an individual paste operation.
        const now = performance.now();
        const repeat = now - lastPress < 500;
        lastPress = now;
        if (recording.enabled && !repeat) onPasteLast();
      }, this.onPasteLastDisabled);
    }
    this.desktop = { window, recording, meeting, pasteLast };
    // Never register an unrequested default if a saved key became invalid.
    if (recordingKey) recording.restore();
    else recording.markInvalid();
    if (meeting && !validMeeting) meeting.markInvalid();
    else if (recording.enabled) meeting?.restore();
    if (pasteLast && !validPasteLast) pasteLast.markInvalid();
    else if (recording.enabled) pasteLast?.restore();
    this.globe?.restore([recording.chord, meeting?.chord, pasteLast?.chord]);
  }

  getState(): DesktopControls {
    const { recording, meeting, pasteLast } = this.desktop ?? {};
    return {
      ...this.globe?.bindings,
      globeEnabled: this.globe?.enabled,
      globeAvailable: this.globe?.available,
      accelerator: recording?.chord ?? DEFAULT_RECORDING,
      shortcutEnabled: recording?.enabled ?? false,
      shortcutAvailable: recording?.available ?? true,
      meetingAccelerator: meeting?.chord,
      meetingShortcutEnabled: meeting?.enabled ?? false,
      meetingShortcutAvailable: meeting?.available,
      pasteLastAccelerator: pasteLast?.chord,
      pasteLastShortcutEnabled: pasteLast?.enabled ?? false,
      pasteLastShortcutAvailable: pasteLast?.available,
    };
  }

  setShortcutKey(target: ShortcutTarget, accelerator: string): DesktopControls {
    if (!this.desktop) throw new Error("Desktop controls are not ready.");
    if (target !== "recording" && target !== "meeting" && target !== "pasteLast") {
      throw new Error("Unknown shortcut.");
    }
    const binding = this.desktop[target];
    if (!binding) throw new Error("This shortcut is unavailable.");
    const normalized = typeof accelerator === "string" && normalizeKey(accelerator);
    if (!normalized) throw new Error("Invalid shortcut. Choose a different key combination.");
    if (isReservedPasteShortcut(normalized, process.platform === "darwin")) {
      throw new Error("Cmd+V is reserved for Paste.");
    }
    if (target === "pasteLast" && !isPasteLastShortcutAllowed(normalized)) {
      throw new Error("Include a modifier key. Cmd+V is reserved for Paste.");
    }
    const { recording, meeting, pasteLast } = this.desktop;
    if (this.globe?.uses(normalized) || [recording, meeting, pasteLast].some((other) => other !== binding && other?.chord === normalized)) {
      throw new Error("Shortcuts must be different.");
    }
    binding.setKey(normalized);
    return this.getState();
  }

  async initialState(): Promise<DesktopControls> {
    await this.globe?.ready();
    return this.getState();
  }

  async setGlobeShortcut(
    enabled: boolean,
    changes: Pick<DesktopControls, "holdAccelerator" | "handsFreeAccelerator"> = {},
  ): Promise<DesktopControls> {
    if (!this.desktop || !this.globe) throw new Error("Globe shortcut unavailable.");
    const { recording, meeting, pasteLast } = this.desktop;
    await this.globe.setEnabled(enabled, changes, [recording.chord, meeting?.chord, pasteLast?.chord]);
    return this.getState();
  }

  setGlobalShortcut(enabled: boolean): DesktopControls {
    if (!this.desktop) throw new Error("Desktop controls are not ready.");
    if (!enabled) {
      this.desktop.pasteLast?.setEnabled(false);
      this.desktop.meeting?.setEnabled(false);
    }
    this.desktop.recording.setEnabled(enabled);
    return this.getState();
  }

  setMeetingShortcut(enabled: boolean): DesktopControls {
    if (!this.desktop) throw new Error("Desktop controls are not ready.");
    if (!enabled || this.desktop.recording.enabled) this.desktop.meeting?.setEnabled(enabled);
    return this.getState();
  }

  setPasteLastShortcut(enabled: boolean): DesktopControls {
    if (!this.desktop) throw new Error("Desktop controls are not ready.");
    if (!enabled || this.desktop.recording.enabled) this.desktop.pasteLast?.setEnabled(enabled);
    return this.getState();
  }

  dispose(): void {
    this.globe?.dispose();
    this.desktop?.window.dispose();
    this.desktop?.pasteLast?.dispose();
    this.desktop?.meeting?.dispose();
    this.desktop?.recording.dispose();
    this.desktop = undefined;
  }
}
