import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopControls } from "@shared/types.js";
import { Electroview } from "../__mocks__/electrobun-view.js";
import { useDesktopControls } from "./useDesktopControls.js";

const fixture = vi.hoisted(() => ({
  request: {
    getDesktopControls: vi.fn(),
    setGlobalShortcut: vi.fn(),
    setMeetingShortcut: vi.fn(),
    setPasteLastShortcut: vi.fn(),
    setShortcutKey: vi.fn(),
  },
  controls: undefined as DesktopControls | undefined,
  setControls: vi.fn(),
  setPending: vi.fn(),
  setError: vi.fn(),
  effects: [] as Array<() => void | (() => void)>,
}));

vi.mock("./useRpc.js", () => ({ useRpc: () => ({ request: fixture.request }) }));
vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void | (() => void)) => { fixture.effects.push(effect); },
  useState: (initial: unknown) => [
    initial && typeof initial === "object" ? fixture.controls ?? initial : initial,
    initial === null ? fixture.setError : typeof initial === "boolean" ? fixture.setPending : fixture.setControls,
  ],
}));

const initial: DesktopControls = {
  accelerator: "CommandOrControl+Shift+R",
  shortcutEnabled: false,
  shortcutAvailable: true,
};

describe("desktop controls", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("window", new EventTarget());
    fixture.effects = [];
    fixture.controls = undefined;
    fixture.request.getDesktopControls.mockResolvedValue(initial);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("ignores shortcut changes while loading the initial controls", async () => {
    const controls = useDesktopControls();
    for (const effect of fixture.effects) effect();
    controls.setGlobalShortcut(true);
    expect(fixture.request.setGlobalShortcut).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(fixture.setPending).toHaveBeenLastCalledWith(false));
    expect(fixture.setControls).toHaveBeenLastCalledWith(initial);
  });

  it("reloads Fn availability after a reset without racing a pending shortcut edit", async () => {
    const controls = useDesktopControls();
    for (const effect of fixture.effects) effect();
    await vi.waitFor(() => expect(fixture.setPending).toHaveBeenLastCalledWith(false));
    const edited = { ...initial, shortcutEnabled: true, globeEnabled: true };
    const stopped = { ...edited, globeEnabled: false, globeAvailable: false };
    fixture.request.setGlobalShortcut.mockResolvedValue(edited);
    fixture.request.getDesktopControls.mockResolvedValue(stopped);
    controls.setGlobalShortcut(true);
    window.dispatchEvent(new CustomEvent("toggle-recording", { detail: { globe: "reset" } }));
    expect(fixture.request.getDesktopControls).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(fixture.setControls).toHaveBeenLastCalledWith(stopped));
    expect(fixture.setControls).toHaveBeenCalledWith(edited);
    expect(fixture.setPending).toHaveBeenLastCalledWith(false);
  });

  it("supports retry after a shortcut conflict and clears the previous warning", async () => {
    const controls = useDesktopControls();
    for (const effect of fixture.effects) effect();
    await vi.waitFor(() => expect(fixture.setPending).toHaveBeenLastCalledWith(false));
    fixture.request.setGlobalShortcut
      .mockResolvedValueOnce({ ...initial, shortcutAvailable: false })
      .mockResolvedValueOnce({ ...initial, shortcutEnabled: true });
    controls.setGlobalShortcut(true);
    await vi.waitFor(() => expect(fixture.setError).toHaveBeenLastCalledWith(expect.stringContaining("conflict")));
    controls.setGlobalShortcut(true);
    await vi.waitFor(() => expect(fixture.setControls).toHaveBeenLastCalledWith({
      ...initial, shortcutEnabled: true,
    }));
    expect(fixture.setError).toHaveBeenLastCalledWith(null);
  });

  it("reports meeting conflicts independently of the global shortcut", async () => {
    const controls = useDesktopControls();
    const conflict = {
      ...initial, shortcutEnabled: true, meetingShortcutEnabled: false,
      meetingShortcutAvailable: false,
    };
    fixture.request.setMeetingShortcut.mockResolvedValue(conflict);
    controls.setMeetingShortcut(true);
    await vi.waitFor(() => expect(fixture.setError).toHaveBeenLastCalledWith(
      expect.stringContaining("Meeting shortcut unavailable"),
    ));
    expect(fixture.setControls).toHaveBeenLastCalledWith(conflict);
    expect(fixture.request.setGlobalShortcut).not.toHaveBeenCalled();
  });

  it("reports a paste shortcut conflict without changing other shortcuts", async () => {
    const controls = useDesktopControls();
    const conflict = {
      ...initial, shortcutEnabled: true, pasteLastShortcutEnabled: false, pasteLastShortcutAvailable: false,
    };
    fixture.request.setPasteLastShortcut.mockResolvedValue(conflict);
    controls.setPasteLastShortcut(true);
    await vi.waitFor(() => expect(fixture.setError).toHaveBeenLastCalledWith(
      expect.stringContaining("Paste last dictation shortcut unavailable"),
    ));
    expect(fixture.setControls).toHaveBeenLastCalledWith(conflict);
    expect(fixture.request.setGlobalShortcut).not.toHaveBeenCalled();
    expect(fixture.request.setMeetingShortcut).not.toHaveBeenCalled();
  });

  it("keeps the previous keys on conflict and accepts a retry without opting in", async () => {
    const controls = useDesktopControls();
    const accelerator = "CommandOrControl+Shift+J";
    const changed = { ...initial, meetingAccelerator: accelerator };
    const message = "Recording and meeting shortcuts must be different.";
    vi.spyOn(console, "error").mockImplementation(() => {});
    fixture.request.setShortcutKey.mockRejectedValueOnce(new Error(message)).mockResolvedValueOnce(changed);
    controls.setShortcutKey("meeting", initial.accelerator);
    expect(fixture.setPending).toHaveBeenLastCalledWith(true);
    controls.setShortcutKey("recording", accelerator);
    expect(fixture.request.setShortcutKey).toHaveBeenCalledExactlyOnceWith("meeting", initial.accelerator);
    await vi.waitFor(() => expect(fixture.setPending).toHaveBeenLastCalledWith(false));
    expect(fixture.setError).toHaveBeenLastCalledWith(message);
    expect(fixture.setControls).not.toHaveBeenCalled();
    controls.setShortcutKey("meeting", accelerator);
    await vi.waitFor(() => expect(fixture.setControls).toHaveBeenCalledWith(changed));
    expect(fixture.setError).toHaveBeenLastCalledWith(null);
    expect(fixture.request.setGlobalShortcut).not.toHaveBeenCalled();
    expect(fixture.request.setMeetingShortcut).not.toHaveBeenCalled();
  });

  it.each([true, false])("suppresses only registered custom keys (meeting enabled %s)", (enabled) => {
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    vi.stubGlobal("window", { addEventListener, removeEventListener });
    vi.stubGlobal("navigator", { platform: "Win32" });
    fixture.controls = {
      ...initial, shortcutEnabled: true, accelerator: "CommandOrControl+Shift+J",
      pasteLastShortcutEnabled: !enabled, pasteLastAccelerator: "CommandOrControl+Shift+P",
      meetingShortcutEnabled: enabled, meetingAccelerator: "CommandOrControl+Shift+R",
    };
    useDesktopControls();
    const cleanup = fixture.effects.map((effect) => effect());
    const listener = addEventListener.mock.calls[0]?.[1];
    const preventDefault = vi.fn();
    const keydown = (key: string) => listener({
      key, code: `Key${key}`, ctrlKey: true, shiftKey: true, altKey: false, metaKey: false, preventDefault,
    });
    keydown("K");
    expect(preventDefault).not.toHaveBeenCalled();
    keydown("J");
    expect(preventDefault).toHaveBeenCalledOnce();
    keydown("R");
    expect(preventDefault).toHaveBeenCalledTimes(enabled ? 2 : 1);
    keydown("P");
    expect(preventDefault).toHaveBeenCalledTimes(2);
    for (const dispose of cleanup) dispose?.();
    expect(removeEventListener).toHaveBeenCalledWith("keydown", listener, true);
  });

  it("stores preview keys in memory without registering a global shortcut", async () => {
    const { request } = Electroview.defineRPC();
    const accelerator = "CommandOrControl+Shift+J";
    expect(await request.setShortcutKey?.({ target: "recording", accelerator })).toMatchObject({
      accelerator, shortcutEnabled: false, shortcutAvailable: false,
    });
    await expect(request.setShortcutKey?.({ target: "meeting", accelerator })).rejects.toThrow("different");
    expect(await request.getDesktopControls?.({})).toMatchObject({ accelerator });
    await request.setShortcutKey?.({ target: "recording", accelerator: initial.accelerator });
  });

  it("does not claim an OS shortcut in Vite", async () => {
    const { request } = Electroview.defineRPC();
    expect(await request.setGlobalShortcut?.({ enabled: true })).toMatchObject({
      shortcutAvailable: false, shortcutEnabled: false,
    });
  });
});
