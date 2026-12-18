import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopControlsService } from "./DesktopControls.js";

let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "recorder-controls-")); });
afterEach(() => rmSync(directory, { recursive: true, force: true }));

function launch(registers = true) {
  const window = {
    getFrame: vi.fn(() => ({ x: -300, y: 150, width: 980, height: 720 })),
    setFrame: vi.fn(),
    isAlwaysOnTop: vi.fn(() => false),
    setAlwaysOnTop: vi.fn(),
    isFullScreen: vi.fn(() => false),
    isMaximized: vi.fn(() => false),
  };
  const toggle = vi.fn();
  const shortcut = {
    register: vi.fn<(_: string, callback: () => void) => boolean>().mockReturnValue(registers),
    unregister: vi.fn(() => true),
  };
  const service = new DesktopControlsService(join(directory, "settings", "shortcut"));
  const promote = vi.fn();
  service.attach(window, shortcut, toggle, promote);
  return { service, window, shortcut, toggle, promote };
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

describe("compact window", () => {
  it("restores exact frame and on-top state without replacing them on repeated requests", () => {
    const { service, window } = launch();
    expect(service.setCompactMode(true).compact).toBe(true);
    service.setCompactMode(true);
    expect(window.setFrame).toHaveBeenCalledExactlyOnceWith(-300, 150, 380, 170);
    expect(window.setAlwaysOnTop).toHaveBeenCalledExactlyOnceWith(true);
    expect(service.setCompactMode(false).compact).toBe(false);
    expect(window.setFrame).toHaveBeenLastCalledWith(-300, 150, 980, 720);
    expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(false);
  });

  it.each(["isFullScreen", "isMaximized"] as const)("leaves managed frames alone (%s)", (check) => {
    const { service, window } = launch();
    window[check].mockReturnValue(true);
    expect(service.setCompactMode(true).compact).toBe(false);
    expect(window.setFrame).not.toHaveBeenCalled();
    expect(window.setAlwaysOnTop).not.toHaveBeenCalled();
  });

  it("rolls back dimensions if pinning fails", () => {
    const { service, window } = launch();
    window.setAlwaysOnTop.mockImplementationOnce(() => { throw new Error("Cannot pin"); });
    expect(() => service.setCompactMode(true)).toThrow("Cannot pin");
    expect(service.getState().compact).toBe(false);
    expect(window.setFrame).toHaveBeenLastCalledWith(-300, 150, 980, 720);
  });
});
