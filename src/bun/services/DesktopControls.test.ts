import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopControlsService } from "./DesktopControls.js";
import { withPlatform } from "./testHelpers/platformMock.js";

let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "recorder-controls-")); });
afterEach(() => rmSync(directory, { recursive: true, force: true }));

function launch(registers = true, supportsPaste = false) {
  const window = {
    dispose: vi.fn(),
  };
  const toggle = vi.fn();
  const shortcut = {
    register: vi.fn<(_: string, callback: () => void) => boolean>().mockReturnValue(registers),
    unregister: vi.fn(() => true),
  };
  const revoke = vi.fn();
  const service = new DesktopControlsService(join(directory, "settings", "shortcut"), revoke);
  const promote = vi.fn();
  const pasteLast = vi.fn();
  service.attach(window, shortcut, toggle, promote, supportsPaste ? pasteLast : undefined);
  return { service, window, shortcut, toggle, promote, pasteLast, revoke };
}

describe("global recording shortcut", () => {
  it("is opt-in, survives restart and only unregisters the owned binding", () => {
    const { service, shortcut, toggle } = launch();
    expect(shortcut.register).not.toHaveBeenCalled();
    const state = service.setGlobalShortcut(true);
    service.setGlobalShortcut(true);
    expect(state.shortcutEnabled).toBe(true);
    expect(shortcut.register).toHaveBeenCalledExactlyOnceWith(state.accelerator, expect.any(Function));
    const callback = shortcut.register.mock.calls[0]?.[1];
    callback?.();
    expect(toggle).toHaveBeenCalledOnce();
    service.dispose();
    service.dispose();
    callback?.();
    expect(toggle).toHaveBeenCalledOnce();
    expect(shortcut.unregister).toHaveBeenCalledExactlyOnceWith(state.accelerator);

    const next = launch();
    expect(next.service.getState().shortcutEnabled).toBe(true);
    expect(next.service.setGlobalShortcut(false).shortcutEnabled).toBe(false);
    expect(next.shortcut.unregister).toHaveBeenCalledExactlyOnceWith(state.accelerator);
    expect(launch().shortcut.register).not.toHaveBeenCalled();
  });

  it("reports conflicts without claiming or persisting a failed registration and supports retry", () => {
    const { service, shortcut } = launch(false);
    expect(service.setGlobalShortcut(true)).toMatchObject({
      shortcutEnabled: false, shortcutAvailable: false,
    });
    expect(launch().shortcut.register).not.toHaveBeenCalled();
    shortcut.register.mockReturnValue(true);
    expect(service.setGlobalShortcut(true)).toMatchObject({
      shortcutEnabled: true, shortcutAvailable: true,
    });
  });

  it("does not unregister a conflicting shortcut on startup or shutdown", () => {
    const first = launch();
    first.service.setGlobalShortcut(true);
    first.service.dispose();
    const next = launch(false);
    expect(next.service.getState().shortcutAvailable).toBe(false);
    next.service.dispose();
    expect(next.shortcut.unregister).not.toHaveBeenCalled();
  });

  it("releases the shortcut if its opt-in cannot be persisted", () => {
    const { service, shortcut } = launch();
    writeFileSync(join(directory, "settings"), "occupied");
    expect(() => service.setGlobalShortcut(true)).toThrow();
    expect(service.getState().shortcutEnabled).toBe(false);
    expect(shortcut.unregister).toHaveBeenCalledOnce();
  });
});

describe("meeting shortcut", () => {
  it("requires a separate opt-in and never invokes the recording toggle", () => {
    const { service, shortcut, toggle, promote } = launch();
    expect(service.setMeetingShortcut(true).meetingShortcutEnabled).toBe(false);
    expect(shortcut.register).not.toHaveBeenCalled();
    service.setGlobalShortcut(true);
    expect(shortcut.register).toHaveBeenCalledOnce();
    const state = service.setMeetingShortcut(true);
    expect(state.meetingShortcutEnabled).toBe(true);
    expect(state.meetingAccelerator).toBe("CommandOrControl+Alt+Shift+M");
    expect(shortcut.register).toHaveBeenLastCalledWith(state.meetingAccelerator, expect.any(Function));
    const callback = shortcut.register.mock.calls[1]?.[1];
    callback?.();
    expect(promote).toHaveBeenCalledOnce();
    expect(toggle).not.toHaveBeenCalled();
    service.setMeetingShortcut(false);
    callback?.();
    expect(promote).toHaveBeenCalledOnce();
    expect(service.getState().shortcutEnabled).toBe(true);
    expect(shortcut.unregister).toHaveBeenCalledExactlyOnceWith(state.meetingAccelerator);
  });

  it("restores both bindings and clears both opt-ins when global controls are disabled", () => {
    const first = launch();
    first.service.setGlobalShortcut(true);
    first.service.setMeetingShortcut(true);
    first.service.dispose();
    expect(first.shortcut.unregister).toHaveBeenCalledTimes(2);
    const next = launch();
    expect(next.service.getState().meetingShortcutEnabled).toBe(true);
    expect(next.service.setGlobalShortcut(false)).toMatchObject({
      shortcutEnabled: false, meetingShortcutEnabled: false,
    });
    expect(next.shortcut.unregister).toHaveBeenCalledTimes(2);
    const last = launch();
    expect(last.shortcut.register).not.toHaveBeenCalled();
    expect(last.service.setGlobalShortcut(true).meetingShortcutEnabled).toBe(false);
  });

  it("isolates a meeting conflict and retries without disturbing the recording binding", () => {
    const { service, shortcut } = launch();
    service.setGlobalShortcut(true);
    shortcut.register.mockReturnValueOnce(false);
    expect(service.setMeetingShortcut(true)).toMatchObject({
      shortcutEnabled: true, shortcutAvailable: true,
      meetingShortcutEnabled: false, meetingShortcutAvailable: false,
    });
    expect(service.setMeetingShortcut(true).meetingShortcutEnabled).toBe(true);
    expect(shortcut.unregister).not.toHaveBeenCalled();
  });
});

describe("paste last dictation shortcut", () => {
  const defaultKey = "CommandOrControl+Alt+Shift+P";

  it("requires a supported action and a separate opt-in after recording", () => {
    const unsupported = launch();
    expect(unsupported.service.getState().pasteLastAccelerator).toBeUndefined();
    expect(() => unsupported.service.setShortcutKey("pasteLast", "Alt+F8")).toThrow("unavailable");
    const { service, shortcut, toggle, promote, pasteLast } = launch(true, true);
    expect(service.setPasteLastShortcut(true).pasteLastShortcutEnabled).toBe(false);
    expect(service.setGlobalShortcut(true).pasteLastShortcutEnabled).toBe(false);
    expect(shortcut.register).toHaveBeenCalledOnce();
    expect(service.setPasteLastShortcut(true)).toMatchObject({
      pasteLastShortcutEnabled: true, pasteLastAccelerator: defaultKey,
    });
    const callback = shortcut.register.mock.calls[1]?.[1];
    callback?.();
    callback?.();
    expect(pasteLast).toHaveBeenCalledOnce();
    expect(toggle).not.toHaveBeenCalled();
    expect(promote).not.toHaveBeenCalled();
    service.setPasteLastShortcut(false);
    expect(shortcut.unregister).toHaveBeenCalledExactlyOnceWith(defaultKey);
    expect(service.getState().shortcutEnabled).toBe(true);
  });

  it("revokes only on actual disable, even when global shutdown later fails", () => {
    const { service, shortcut, revoke } = launch(true, true);
    service.setGlobalShortcut(true);
    service.setPasteLastShortcut(true);
    shortcut.register.mockReturnValueOnce(false);
    expect(() => service.setShortcutKey("pasteLast", "Alt+F8")).toThrow("unavailable");
    shortcut.unregister.mockReturnValueOnce(false);
    expect(() => service.setPasteLastShortcut(false)).toThrow("release");
    expect(service.getState().pasteLastShortcutEnabled).toBe(true);
    expect(revoke).not.toHaveBeenCalled();
    service.setPasteLastShortcut(false);
    expect(revoke).toHaveBeenCalledOnce();
    service.setPasteLastShortcut(true);
    shortcut.unregister.mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(() => service.setGlobalShortcut(false)).toThrow("release");
    expect(service.getState().pasteLastShortcutEnabled).toBe(false);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it("restores a custom binding, ignores stale events and clears opt-in with global controls", () => {
    const first = launch(true, true);
    first.service.setGlobalShortcut(true);
    first.service.setPasteLastShortcut(true);
    first.service.setShortcutKey("pasteLast", "Alt+F8");
    first.shortcut.register.mock.calls[1]?.[1]();
    expect(first.pasteLast).not.toHaveBeenCalled();
    first.service.dispose();
    first.shortcut.register.mock.calls[2]?.[1]();
    expect(first.pasteLast).not.toHaveBeenCalled();
    expect(first.shortcut.unregister).toHaveBeenCalledWith("Alt+F8");
    const next = launch(true, true);
    expect(next.shortcut.register).toHaveBeenLastCalledWith("Alt+F8", expect.any(Function));
    expect(next.service.setGlobalShortcut(false).pasteLastShortcutEnabled).toBe(false);
    expect(next.shortcut.unregister).toHaveBeenCalledWith("Alt+F8");
    const last = launch(true, true);
    expect(last.service.setGlobalShortcut(true)).toMatchObject({
      pasteLastAccelerator: "Alt+F8", pasteLastShortcutEnabled: false,
    });
    expect(last.shortcut.register).toHaveBeenCalledOnce();
  });

  it("rejects duplicate keys in either direction and reserves Cmd+V for native paste", () => {
    const { service, shortcut } = launch(true, true);
    expect(() => service.setShortcutKey("pasteLast", "F8")).toThrow("modifier");
    expect(() => service.setShortcutKey("pasteLast", "Cmd+V")).toThrow("reserved");
    expect(() => service.setShortcutKey("pasteLast", "Cmd+Shift+R")).toThrow("different");
    expect(() => service.setShortcutKey("pasteLast", "Cmd+Option+Shift+M")).toThrow("different");
    expect(() => service.setShortcutKey("recording", defaultKey)).toThrow("different");
    expect(() => service.setShortcutKey("meeting", defaultKey)).toThrow("different");
    expect(shortcut.register).not.toHaveBeenCalled();
  });

  it.each(["Cmd+Shift+R", "Cmd+V", "F8"])("does not restore unsafe key %s or claim a fallback", (key) => {
    const first = launch(true, true);
    first.service.setGlobalShortcut(true);
    first.service.setPasteLastShortcut(true);
    first.service.dispose();
    writeFileSync(join(directory, "settings", "paste-last-shortcut.enabled.key"), key);
    const next = launch(true, true);
    expect(next.service.getState()).toMatchObject({
      shortcutEnabled: true, pasteLastShortcutAvailable: false, pasteLastShortcutEnabled: false,
    });
    expect(next.shortcut.register).toHaveBeenCalledOnce();
    expect(next.service.setPasteLastShortcut(true).pasteLastShortcutEnabled).toBe(true);
    next.service.dispose();
    expect(launch(true, true).service.getState().pasteLastShortcutEnabled).toBe(true);
  });

  it("isolates OS conflicts and releases a new registration on persistence failure", () => {
    const { service, shortcut } = launch(true, true);
    service.setGlobalShortcut(true);
    service.setMeetingShortcut(true);
    shortcut.register.mockReturnValueOnce(false);
    expect(service.setPasteLastShortcut(true)).toMatchObject({
      shortcutEnabled: true, meetingShortcutEnabled: true,
      pasteLastShortcutEnabled: false, pasteLastShortcutAvailable: false,
    });
    expect(shortcut.unregister).not.toHaveBeenCalled();
    mkdirSync(join(directory, "settings", "paste-last-shortcut.enabled.key"));
    expect(() => service.setPasteLastShortcut(true)).toThrow();
    expect(shortcut.unregister).toHaveBeenCalledExactlyOnceWith(defaultKey);
    expect(service.getState().pasteLastShortcutEnabled).toBe(false);
  });
});

describe("system Paste shortcut", () => {
  it("rejects Cmd+V aliases for every active Mac binding without changing registrations", () => {
    withPlatform("darwin", () => {
      const { service, shortcut } = launch(true, true);
      service.setGlobalShortcut(true);
      service.setMeetingShortcut(true);
      const previous = service.setPasteLastShortcut(true);
      shortcut.register.mockClear();
      for (const target of ["recording", "meeting", "pasteLast"] as const) {
        for (const key of ["Cmd+V", " command + v ", "CmdOrCtrl+V", "CommandOrControl+V"]) {
          expect(() => service.setShortcutKey(target, key)).toThrow("reserved");
        }
      }
      expect(service.getState()).toEqual(previous);
      expect(shortcut.register).not.toHaveBeenCalled();
      expect(shortcut.unregister).not.toHaveBeenCalled();
      expect(service.setShortcutKey("recording", "Ctrl+V").accelerator).toBe("Control+V");
      expect(service.setShortcutKey("meeting", "Cmd+Shift+V").meetingAccelerator).toBe("CommandOrControl+Shift+V");
    });
  });

  it.each([
    ["shortcut.key", "shortcutAvailable", 0],
    ["meeting-shortcut.enabled.key", "meetingShortcutAvailable", 1],
  ] as const)("leaves a saved Mac Paste binding in %s off until explicit repair", (file, availability, calls) => {
    withPlatform("darwin", () => {
      const first = launch();
      first.service.setGlobalShortcut(true);
      const previous = first.service.setMeetingShortcut(true);
      first.service.dispose();
      writeFileSync(join(directory, "settings", file), " command + v ");
      const next = launch();
      expect(next.shortcut.register).toHaveBeenCalledTimes(calls);
      expect(next.service.getState()[availability]).toBe(false);
      next.service.setGlobalShortcut(false);
      next.service.setGlobalShortcut(true);
      expect(next.service.setMeetingShortcut(true)).toEqual(previous);
      next.service.dispose();
      expect(launch().service.getState()).toEqual(previous);
    });
  });

  it("persists an explicitly chosen replacement after disabling recording on Mac", () => {
    withPlatform("darwin", () => {
      const first = launch();
      first.service.setGlobalShortcut(true);
      first.service.setMeetingShortcut(true);
      first.service.dispose();
      writeFileSync(join(directory, "settings", "meeting-shortcut.enabled.key"), "Cmd+V");
      const next = launch();
      next.service.setGlobalShortcut(false);
      next.service.setGlobalShortcut(true);
      next.service.setShortcutKey("meeting", "Alt+F8");
      next.service.dispose();
      expect(launch().service.getState()).toMatchObject({
        meetingShortcutEnabled: false, meetingShortcutAvailable: true, meetingAccelerator: "Alt+F8",
      });
    });
  });

  it.each(["linux", "win32"] as const)("keeps Ctrl+V configurable on %s", (platform) => {
    withPlatform(platform, () => {
      const { service } = launch();
      service.setShortcutKey("recording", "Ctrl+V");
      service.setGlobalShortcut(true);
      service.dispose();
      expect(launch().shortcut.register).toHaveBeenCalledExactlyOnceWith("CommandOrControl+V", expect.any(Function));
    });
  });
});

describe("custom shortcut keys", () => {
  const recordingKey = "CommandOrControl+Shift+K";
  const meetingKey = "CommandOrControl+Alt+Shift+T";

  it("remembers both keys across restarts without claiming keys while disabled", () => {
    const first = launch();
    first.service.setShortcutKey("recording", recordingKey);
    first.service.setShortcutKey("meeting", meetingKey);
    expect(first.shortcut.register).not.toHaveBeenCalled();
    first.service.dispose();

    const next = launch();
    expect(next.service.getState()).toMatchObject({
      accelerator: recordingKey, meetingAccelerator: meetingKey,
      shortcutEnabled: false, meetingShortcutEnabled: false,
    });
    expect(next.shortcut.register).not.toHaveBeenCalled();
    next.service.setGlobalShortcut(true);
    next.service.setMeetingShortcut(true);
    expect(next.shortcut.register.mock.calls.map(([key]) => key)).toEqual([recordingKey, meetingKey]);
    next.service.dispose();

    const restored = launch();
    expect(restored.shortcut.register.mock.calls.map(([key]) => key)).toEqual([recordingKey, meetingKey]);
    restored.service.setGlobalShortcut(false);
    const disabled = launch();
    expect(disabled.service.getState()).toMatchObject({
      accelerator: recordingKey, meetingAccelerator: meetingKey,
      shortcutEnabled: false, meetingShortcutEnabled: false,
    });
  });

  it("changes a live binding once and ignores late events from the previous key", () => {
    const { service, shortcut, toggle, promote } = launch();
    service.setGlobalShortcut(true);
    const previous = service.setMeetingShortcut(true);
    service.setShortcutKey("meeting", meetingKey);
    service.setShortcutKey("meeting", meetingKey);
    expect(shortcut.register).toHaveBeenCalledTimes(3);
    expect(shortcut.unregister).toHaveBeenCalledExactlyOnceWith(previous.meetingAccelerator);
    shortcut.register.mock.calls[1]?.[1]();
    expect(promote).not.toHaveBeenCalled();
    shortcut.register.mock.calls[2]?.[1]();
    expect(promote).toHaveBeenCalledOnce();
    expect(toggle).not.toHaveBeenCalled();
  });

  it("retains the previous active key and preference after an OS conflict", () => {
    const { service, shortcut, toggle } = launch();
    const previous = service.setGlobalShortcut(true);
    shortcut.register.mockReturnValueOnce(false);
    expect(() => service.setShortcutKey("recording", recordingKey)).toThrow("unavailable");
    expect(service.getState()).toEqual(previous);
    expect(shortcut.unregister).not.toHaveBeenCalled();
    shortcut.register.mock.calls[0]?.[1]();
    expect(toggle).toHaveBeenCalledOnce();
    service.dispose();
    expect(launch().service.getState()).toEqual(previous);
  });

  it("rejects invalid and duplicate keys before any OS registration", () => {
    const { service, shortcut } = launch();
    const previous = service.getState();
    expect(() => service.setShortcutKey("recording", "K")).toThrow("Invalid");
    expect(() => service.setShortcutKey("meeting", previous.accelerator)).toThrow("different");
    expect(() => service.setShortcutKey("meeting", "Shift+CmdOrCtrl+r")).toThrow("different");
    if (process.platform !== "darwin") {
      expect(() => service.setShortcutKey("meeting", "Ctrl+Shift+R")).toThrow("different");
    }
    expect(service.getState()).toEqual(previous);
    expect(shortcut.register).not.toHaveBeenCalled();
  });

  it("editing a key after a launch conflict does not opt in on restart", () => {
    const first = launch();
    first.service.setGlobalShortcut(true);
    first.service.dispose();
    const conflicted = launch(false);
    expect(conflicted.service.getState().shortcutEnabled).toBe(false);
    conflicted.service.setShortcutKey("recording", recordingKey);
    conflicted.service.dispose();
    const next = launch();
    expect(next.shortcut.register).not.toHaveBeenCalled();
    expect(next.service.getState().accelerator).toBe(recordingKey);
  });

  it("repairs invalid saved keys only after explicit opt-in", () => {
    const first = launch();
    const previous = first.service.setGlobalShortcut(true);
    first.service.dispose();
    writeFileSync(join(directory, "settings", "shortcut.key"), "unsafe");
    const next = launch();
    expect(next.shortcut.register).not.toHaveBeenCalled();
    expect(next.service.setGlobalShortcut(true)).toEqual(previous);
    next.service.dispose();
    expect(launch().service.getState()).toEqual(previous);
  });

  it("keeps the old registration if the new preference cannot be written", () => {
    const { service, shortcut } = launch();
    const previous = service.setGlobalShortcut(true);
    mkdirSync(join(directory, "settings", "shortcut.key"));
    expect(() => service.setShortcutKey("recording", recordingKey)).toThrow();
    expect(shortcut.unregister).toHaveBeenCalledExactlyOnceWith(recordingKey);
    expect(service.getState()).toEqual(previous);
    service.dispose();
    const next = launch();
    expect(next.shortcut.register).not.toHaveBeenCalled();
    expect(next.service.getState().shortcutAvailable).toBe(false);
  });

  it("releases the replacement and restores the previous key if unregistration fails", () => {
    const { service, shortcut } = launch();
    const previous = service.setGlobalShortcut(true);
    shortcut.unregister.mockReturnValueOnce(false);
    expect(() => service.setShortcutKey("recording", recordingKey)).toThrow("release");
    expect(shortcut.unregister).toHaveBeenLastCalledWith(recordingKey);
    expect(service.getState()).toEqual(previous);
    service.dispose();
    expect(launch().service.getState()).toEqual(previous);
  });
});

it("disposes the floating window on shutdown", () => {
  const { service, window } = launch();
  service.dispose();
  expect(window.dispose).toHaveBeenCalledOnce();
});
