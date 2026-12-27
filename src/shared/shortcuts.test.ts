import { describe, expect, it } from "vitest";
import {
  DEFAULT_MEETING, DEFAULT_PASTE_LAST, DEFAULT_RECORDING, formatShortcut, isReservedPasteShortcut,
  normalizeDictationShortcut, normalizeShortcut, shortcutFromEvent,
} from "./shortcuts.js";

const plain = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };

describe("global shortcut accelerators", () => {
  it("keeps physical Fn bindings separate from global accelerators and protects paste", () => {
    expect(normalizeDictationShortcut(" fn ", "hold")).toBe("Fn");
    expect(normalizeDictationShortcut("Fn", "handsFree")).toBeNull();
    for (const action of ["hold", "handsFree"] as const) {
      expect(normalizeDictationShortcut("fn + space", action)).toBe("Fn+Space");
      expect(normalizeDictationShortcut("Option+I", action)).toBe("Alt+I");
      expect(normalizeDictationShortcut("F15", action)).toBe("F15");
      for (const input of ["Cmd+V", "Fn+A", "Space", "Alt", "Shift+I", "I"]) {
        expect(normalizeDictationShortcut(input, action)).toBeNull();
      }
    }
    expect(normalizeShortcut("Fn+Space")).toBeNull();
  });

  it("reserves only the exact macOS Paste chord", () => {
    expect(isReservedPasteShortcut("CommandOrControl+V", true)).toBe(true);
    expect(isReservedPasteShortcut("CommandOrControl+V", false)).toBe(false);
    for (const key of ["Control+V", "CommandOrControl+Shift+V", "CommandOrControl+Alt+V", "CommandOrControl+Control+V"]) {
      expect(isReservedPasteShortcut(key, true)).toBe(false);
    }
  });

  it("normalizes native aliases and modifier order to stable persisted strings", () => {
    expect(normalizeShortcut(" shift + CMDORCTRL + r ")).toBe(DEFAULT_RECORDING);
    expect(normalizeShortcut("option+shift+command+m")).toBe(DEFAULT_MEETING);
    expect(normalizeShortcut("option+shift+command+p")).toBe(DEFAULT_PASTE_LAST);
    expect(normalizeShortcut("Ctrl+Alt+Space")).toBe("Control+Alt+Space");
    expect(normalizeShortcut("ctrl+alt+space", false)).toBe("CommandOrControl+Alt+Space");
    expect(normalizeShortcut("cmd+ctrl+k", false)).toBeNull();
  });

  it("keeps Mac Control separate from Command and maps Windows/Linux Ctrl to the primary key", () => {
    const event = { ...plain, code: "KeyR", shiftKey: true };
    expect(shortcutFromEvent({ ...event, metaKey: true }, true)).toBe(DEFAULT_RECORDING);
    expect(shortcutFromEvent({ ...event, ctrlKey: true }, false)).toBe(DEFAULT_RECORDING);
    expect(shortcutFromEvent({ ...event, ctrlKey: true }, true)).toBe("Control+Shift+R");
    expect(shortcutFromEvent({ ...event, ctrlKey: true, metaKey: true }, true))
      .toBe("CommandOrControl+Control+Shift+R");
    expect(shortcutFromEvent({ ...event, ctrlKey: true, metaKey: true }, false)).toBeNull();
  });

  it("accepts modified typing keys and common native function keys", () => {
    expect(shortcutFromEvent({ ...plain, code: "Digit0", altKey: true }, true)).toBe("Alt+0");
    expect(shortcutFromEvent({ ...plain, code: "Space", ctrlKey: true }, false)).toBe("CommandOrControl+Space");
    for (let n = 1; n <= 20; n++) {
      const code = "F" + n;
      expect(shortcutFromEvent({ ...plain, code }, true)).toBe(code);
      expect(shortcutFromEvent({ ...plain, code, shiftKey: true }, false)).toBe("Shift+" + code);
    }
  });

  it("rejects unmodified typing, malformed accelerators, unsupported keys and ambiguous modifiers", () => {
    for (const value of [
      "", "A", "Shift+Z", "7", "Space", "Shift+Space", "Alt", "Control+", "Cmd++R",
      "Alt+Option+A", "Cmd+CmdOrCtrl+R", "Ctrl+R+M", "Mod+K", "Cmd+Fn", "Alt+F0",
      "Ctrl+F01", "Ctrl+F21", "Ctrl+F1junk", "Cmd+🚀", "Ctrl+R\0",
    ]) {
      expect(normalizeShortcut(value), value).toBeNull();
    }
    for (const code of ["KeyA", "Digit2", "Space", "ControlLeft", "Numpad1", "F24", "KeyA+KeyR"]) {
      expect(shortcutFromEvent({ ...plain, code, shiftKey: true }, false), code).toBeNull();
    }
  });

  it("displays platform labels without modifying the saved accelerator", () => {
    expect(formatShortcut(DEFAULT_MEETING, true)).toBe("Cmd+Option+Shift+M");
    expect(formatShortcut(DEFAULT_PASTE_LAST, true)).toBe("Cmd+Option+Shift+P");
    expect(formatShortcut(DEFAULT_MEETING, false)).toBe("Ctrl+Alt+Shift+M");
    expect(formatShortcut("Control+Space", true)).toBe("Ctrl+Space");
    expect(formatShortcut("F12", false)).toBe("F12");
    expect(formatShortcut("", true)).toBe("");
  });
});
