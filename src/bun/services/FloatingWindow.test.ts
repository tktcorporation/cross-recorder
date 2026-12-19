import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { FloatingAction, FloatingState } from "../../shared/floating.js";
import { pinPlatform, restorePlatform } from "./testHelpers/platformMock.js";
import { FloatingWindow } from "./FloatingWindow.js";

type Handlers = {
  requests: { ready: () => FloatingState };
  messages: { action: (payload: { action: FloatingAction; revision?: number }) => void };
};

const native = vi.hoisted(() => ({
  create: vi.fn(),
  configure: vi.fn<(handlers: Handlers) => void>(),
  send: vi.fn(),
  panel: {
    showInactive: vi.fn(), hide: vi.fn(), close: vi.fn(),
    isVisible: vi.fn(() => true),
    setAlwaysOnTop: vi.fn(), setVisibleOnAllWorkspaces: vi.fn(),
    on: vi.fn<(_: string, callback: () => void) => void>(),
  },
}));

vi.mock("electrobun/main", () => ({
  BrowserView: {
    defineRPC: ({ handlers }: { handlers: Handlers }) => {
      native.configure(handlers);
      return { send: { state: native.send } };
    },
  },
  BrowserWindow: class {
    constructor(options: object) {
      native.create(options);
      return native.panel;
    }
  },
  Screen: {
    getPrimaryDisplay: () => ({ workArea: { x: -1200, y: 50, width: 1200, height: 700 } }),
  },
}));

const recording: FloatingState = {
  revision: 1, phase: "recording", mode: "dictation", elapsedMs: 1200, level: 0.5,
  canStart: false, noteCount: 0, mic: true, system: false,
};

function setup() {
  const owner = { webview: { executeJavascript: vi.fn() }, show: vi.fn(), showInactive: vi.fn(), hide: vi.fn(), minimize: vi.fn(), isMinimized: vi.fn(() => false), unminimize: vi.fn() };
  const dispatch = vi.fn();
  const floating = new FloatingWindow(owner, dispatch);
  const handlers = native.configure.mock.calls[0]?.[0];
  const close = native.panel.on.mock.calls.find(([name]) => name === "close")?.[1];
  if (!handlers || !close) throw new Error("Panel did not attach");
  const action = (value: FloatingAction, revision = 1) => handlers.messages.action({ action: value, revision });
  native.panel.hide.mockClear();
  return { owner, dispatch, floating, close, action, ready: handlers.requests.ready };
}

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("prewarms a hidden, borderless panel and shows it without activating the owner", () => {
  const { floating, owner, ready } = setup();
  expect(native.create).toHaveBeenCalledWith(expect.objectContaining({
    titleBarStyle: "hidden", transparent: true, hidden: true, activate: false,
    url: "views://mainview/floating.html",
    frame: { x: -756, y: 646, width: 312, height: 68 },
  }));
  expect(native.panel.setAlwaysOnTop).toHaveBeenCalledExactlyOnceWith(true);
  floating.publish(recording);
  expect(native.panel.showInactive).not.toHaveBeenCalled();
  expect(ready()).toEqual(recording);
  floating.publish({ ...recording, elapsedMs: 1400 });
  expect(native.send).toHaveBeenCalledWith(expect.objectContaining({ elapsedMs: 1400 }));
  expect(native.panel.showInactive).toHaveBeenCalledOnce();
  floating.publish({ ...recording, phase: "idle" });
  expect(native.panel.hide).toHaveBeenCalledOnce();
  expect(owner.show).not.toHaveBeenCalled();
  expect(owner.hide).not.toHaveBeenCalled();
  floating.dispose();
});

it.each(["expand", "minutes"] as const)("restores the owner on %s and suppresses just this session", (name) => {
  const { floating, owner, ready, dispatch, action } = setup();
  ready();
  floating.publish(recording);
  action("meeting");
  expect(dispatch).toHaveBeenCalledWith("meeting", 1);
  expect(owner.show).not.toHaveBeenCalled();
  owner.isMinimized.mockReturnValue(true);
  action(name);
  expect(owner.unminimize).toHaveBeenCalledOnce();
  expect(owner.show).toHaveBeenCalledOnce();
  expect(dispatch).toHaveBeenLastCalledWith(name, 1);
  action("stop");
  expect(dispatch).toHaveBeenCalledTimes(2);
  floating.publish({ ...recording, phase: "saving" });
  expect(native.panel.showInactive).toHaveBeenCalledOnce();
  floating.publish({ ...recording, phase: "idle" });
  floating.publish(recording);
  expect(native.panel.showInactive).toHaveBeenCalledTimes(2);
  floating.dispose();
});

it("allows immediate restart from a notice, but does not reopen mid-recording", () => {
  const { floating, ready, action } = setup();
  ready();
  floating.publish({ ...recording, phase: "starting" });
  action("expand");
  floating.publish(recording);
  floating.publish({ ...recording, phase: "saved" });
  expect(native.panel.showInactive).toHaveBeenCalledOnce();
  floating.publish({ ...recording, phase: "starting" });
  expect(native.panel.showInactive).toHaveBeenCalledTimes(2);
  floating.dispose();
});

it("waits for ready before hiding the owner, stays pinned while idle, and restores on OS close", () => {
  const { floating, owner, ready, close, dispatch } = setup();
  floating.setPinned(true);
  expect(owner.hide).not.toHaveBeenCalled();
  ready();
  expect(native.panel.showInactive).toHaveBeenCalledBefore(owner.hide);
  floating.publish(recording);
  floating.publish({ ...recording, phase: "idle" });
  expect(native.panel.hide).not.toHaveBeenCalled();
  expect(owner.hide).toHaveBeenCalledOnce();
  close();
  expect(floating.pinned).toBe(false);
  expect(dispatch).toHaveBeenCalledExactlyOnceWith("expand");
  expect(owner.show).toHaveBeenCalledOnce();
  floating.dispose();
});

it("disposes the hidden panel on quit and ignores any late callback", () => {
  const { floating, owner, ready, close, dispatch, action } = setup();
  floating.dispose();
  floating.dispose();
  ready();
  close();
  action("start");
  floating.publish(recording);
  expect(native.panel.close).toHaveBeenCalledOnce();
  expect(native.create).toHaveBeenCalledOnce();
  expect(owner.show).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
});

it.each(["timeout", "invisible", "send"])("recovers the main controls after %s failure", (failure) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { floating, owner, ready, dispatch } = setup();
  floating.setPinned(true);
  if (failure === "timeout") vi.advanceTimersByTime(5100);
  if (failure === "invisible") {
    native.panel.isVisible.mockReturnValueOnce(false);
    ready();
  }
  if (failure === "send") {
    ready();
    native.send.mockImplementationOnce(() => { throw new Error("Connection lost"); });
    floating.publish(recording);
  }
  expect(native.panel.close).toHaveBeenCalledOnce();
  expect(owner.show).toHaveBeenCalledOnce();
  expect(dispatch).toHaveBeenCalledWith("expand");
  expect(floating.pinned).toBe(false);
  floating.dispose();
});

it("ignores outdated clicks before even restoring focus to the owner", () => {
  const { floating, owner, ready, dispatch, action } = setup();
  ready();
  floating.publish(recording);
  floating.publish({ ...recording, revision: 2 });
  action("stop");
  action("mark");
  action("copy");
  action("expand");
  expect(owner.show).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  action("stop", 2);
  expect(dispatch).toHaveBeenCalledWith("stop", 2);
  floating.dispose();
});

it("restores a suppressed live overlay on close, then expands the same hidden owner", () => {
  const { floating, owner, ready, action, dispatch } = setup();
  ready();
  floating.publish(recording);
  action("expand");
  floating.background(true);
  expect(native.panel.showInactive).toHaveBeenCalledTimes(2);
  expect(owner.hide).toHaveBeenCalledOnce();
  action("expand");
  expect(owner.show).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenCalledTimes(2);
  floating.dispose();
});

it.each(["transcribing", "saving"] as const)("keeps the resident owner hidden when a shortcut is ignored during %s", (phase) => {
  const { floating, owner, ready } = setup();
  ready();
  floating.background(true);
  floating.publish({ ...recording, phase });
  floating.watchShortcut();
  vi.advanceTimersByTime(5000);
  expect(owner.showInactive).not.toHaveBeenCalled();
  expect(owner.show).not.toHaveBeenCalled();
  floating.dispose();
});

it.each(["no response", "starting"])("reveals a browser mic prompt without focus after %s", (scenario) => {
  const platform = pinPlatform("win32");
  onTestFinished(() => restorePlatform(platform));
  const { floating, owner, ready, dispatch } = setup();
  ready();
  floating.background(true);
  floating.watchShortcut();
  vi.advanceTimersByTime(3500);
  if (scenario === "starting") floating.publish({ ...recording, phase: "starting" });
  floating.watchShortcut();
  vi.advanceTimersByTime(1500);
  expect(owner.showInactive).toHaveBeenCalledOnce();
  expect(owner.show).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  floating.dispose();
});

it("keeps the owner hidden after a successful shortcut and cancels the watchdog on quit", () => {
  const { floating, owner, ready } = setup();
  ready();
  floating.background(true);
  floating.watchShortcut();
  floating.publish({ ...recording, phase: "starting" });
  floating.publish(recording);
  vi.advanceTimersByTime(6000);
  expect(native.panel.showInactive).toHaveBeenCalledOnce();
  floating.watchShortcut();
  floating.dispose();
  vi.advanceTimersByTime(6000);
  expect(owner.showInactive).not.toHaveBeenCalled();
  expect(owner.show).not.toHaveBeenCalled();
});

it.each(["no-input", "share-required"] as const)("unsuppresses %s and supports restoring the taskbar fallback", (audioIssue) => {
  const { floating, owner, ready, action, dispatch } = setup();
  ready();
  floating.publish(recording);
  action("expand");
  floating.publish({ ...recording, phase: "error", audioIssue });
  expect(native.panel.showInactive).toHaveBeenCalledTimes(2);
  floating.background(false);
  expect(owner.minimize).toHaveBeenCalledOnce();
  owner.isMinimized.mockReturnValue(true);
  floating.reopen();
  expect(owner.unminimize).toHaveBeenCalledOnce();
  expect(dispatch).toHaveBeenLastCalledWith("expand");
  floating.dispose();
});

it("can enter compact mode after a taskbar restore without an OS reopen callback", () => {
  const { floating, owner, ready } = setup();
  ready();
  floating.background(false);
  floating.setPinned(true);
  expect(native.panel.showInactive).toHaveBeenCalledBefore(owner.hide);
  expect(owner.hide).toHaveBeenCalledOnce();
  floating.dispose();
});


it.each(["idle", "starting", "error", "recording"] as const)(
  "keeps the macOS owner hidden after a shortcut reaches %s",
  (phase) => {
    const platform = pinPlatform("darwin");
    onTestFinished(() => restorePlatform(platform));
    const { floating, owner, ready, dispatch, action } = setup();
    ready();
    floating.background(true);
    floating.watchShortcut();
    expect(owner.webview.executeJavascript).toHaveBeenCalledExactlyOnceWith("void 0");
    floating.publish({ ...recording, phase });
    vi.advanceTimersByTime(30000);
    expect(owner.showInactive).not.toHaveBeenCalled();
    expect(owner.show).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    if (phase !== "idle") {
      expect(native.panel.showInactive).toHaveBeenCalledOnce();
      action("expand");
      expect(owner.show).toHaveBeenCalledOnce();
    }
    floating.dispose();
  },
);
