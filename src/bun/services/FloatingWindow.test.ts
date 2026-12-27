import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { FloatingState } from "../../shared/floating.js";
import { pinPlatform, restorePlatform } from "./testHelpers/platformMock.js";
import { FloatingWindow } from "./FloatingWindow.js";

type Handlers = {
  requests: { ready: () => FloatingState };
};

const native = vi.hoisted(() => ({
  create: vi.fn(),
  configure: vi.fn<(handlers: Handlers) => void>(),
  send: vi.fn(),
  panel: {
    showInactive: vi.fn(), hide: vi.fn(), close: vi.fn(),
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
  mic: true, system: false,
};

function setup() {
  const owner = { webview: { executeJavascript: vi.fn() }, show: vi.fn(), showInactive: vi.fn(), hide: vi.fn(), minimize: vi.fn(), isMinimized: vi.fn(() => false), unminimize: vi.fn() };
  const showRecorder = vi.fn();
  const floating = new FloatingWindow(owner, showRecorder);
  const handlers = native.configure.mock.calls[0]?.[0];
  const close = native.panel.on.mock.calls.find(([name]) => name === "close")?.[1];
  if (!handlers || !close) throw new Error("Panel did not attach");
  native.panel.hide.mockClear();
  return { owner, showRecorder, floating, close, ready: handlers.requests.ready };
}

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("prewarms a hidden, borderless panel and shows it without activating the owner", () => {
  const { floating, owner, ready } = setup();
  expect(native.create).toHaveBeenCalledWith(expect.objectContaining({
    titleBarStyle: "hidden", transparent: true, hidden: true, activate: false,
    url: "views://mainview/floating.html",
    styleMask: { Resizable: false, Miniaturizable: false, NonactivatingPanel: true },
    frame: { x: -688, y: 665, width: 176, height: 54 },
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

it.each(["recorder", "meeting"] as const)("hides immediately on stop in %s mode", (mode) => {
  const { floating, owner, ready } = setup();
  ready();
  floating.background(true);
  floating.publish({ ...recording, mode });
  floating.watchShortcut();
  floating.publish({ ...recording, mode, phase: "saving" });
  expect(native.panel.hide).toHaveBeenCalledOnce();
  for (const phase of ["saved", "inserted", "paste-sent", "local-saved", "idle"] as const) {
    floating.publish({ ...recording, mode, phase });
  }
  vi.advanceTimersByTime(6000);
  expect(native.panel.showInactive).toHaveBeenCalledOnce();
  expect(owner.show).not.toHaveBeenCalled();
  expect(owner.showInactive).not.toHaveBeenCalled();
  floating.publish({ ...recording, mode, phase: "starting" });
  expect(native.panel.showInactive).toHaveBeenCalledTimes(2);
  floating.dispose();
});

it("keeps dictation visible through processing and copy, then hides on idle", () => {
  const { floating, owner, ready } = setup();
  ready();
  floating.background(true);
  floating.publish(recording);
  floating.watchShortcut();
  floating.publish({ ...recording, phase: "saving" });
  floating.publish({ ...recording, phase: "transcribing" });
  vi.advanceTimersByTime(6000);
  floating.publish({ ...recording, phase: "copy", copyStatus: "pending" });
  floating.publish({ ...recording, phase: "copy", copyStatus: "copied" });
  expect(native.panel.hide).not.toHaveBeenCalled();
  expect(native.panel.showInactive).toHaveBeenCalledOnce();
  expect(owner.show).not.toHaveBeenCalled();
  expect(owner.showInactive).not.toHaveBeenCalled();
  floating.publish({ ...recording, phase: "idle" });
  expect(native.panel.hide).toHaveBeenCalledOnce();
  floating.dispose();
});

it.each(["error", "copy", "retry", "saved"] as const)("shows a %s warning after stop without taking focus", (phase) => {
  const { floating, owner, ready } = setup();
  ready();
  floating.background(true);
  floating.publish(recording);
  floating.publish({ ...recording, phase: "saving" });
  floating.publish({ ...recording, phase, audioIssue: phase === "saved" ? "mic-gap" : undefined });
  expect(native.panel.hide).not.toHaveBeenCalled();
  expect(native.panel.showInactive).toHaveBeenCalledOnce();
  expect(owner.show).not.toHaveBeenCalled();
  expect(owner.showInactive).not.toHaveBeenCalled();
  floating.dispose();
});

it.each(["dictation", "recorder", "meeting"] as const)("applies %s visibility when the panel finishes loading after stop", (mode) => {
  const { floating, ready } = setup();
  floating.publish({ ...recording, mode });
  floating.publish({ ...recording, mode, phase: "saving" });
  expect(ready().phase).toBe("saving");
  expect(native.panel.showInactive).toHaveBeenCalledTimes(mode === "dictation" ? 1 : 0);
  floating.dispose();
});

it("allows immediate restart from a notice, but does not reopen mid-recording", () => {
  const { floating, ready } = setup();
  ready();
  floating.publish({ ...recording, phase: "starting" });
  floating.reopen();
  floating.publish(recording);
  floating.publish({ ...recording, phase: "saved" });
  expect(native.panel.showInactive).toHaveBeenCalledOnce();
  floating.publish({ ...recording, phase: "starting" });
  expect(native.panel.showInactive).toHaveBeenCalledTimes(2);
  floating.dispose();
});

it("can raise a minimized owner without leaving an unsaved draft", () => {
  const { owner, floating, showRecorder } = setup();
  owner.isMinimized.mockReturnValue(true);
  floating.reopen("current");
  expect(owner.unminimize).toHaveBeenCalledOnce();
  expect(owner.show).toHaveBeenCalledOnce();
  expect(showRecorder).not.toHaveBeenCalled();
  floating.reopen();
  expect(showRecorder).toHaveBeenCalledOnce();
  floating.dispose();
});

it("does not activate the owner when the visible bar is closed", () => {
  const { floating, owner, ready, close, showRecorder } = setup();
  ready();
  floating.publish(recording);
  close();
  floating.publish(recording);
  expect(native.create).toHaveBeenCalledOnce();
  expect(showRecorder).not.toHaveBeenCalled();
  expect(owner.show).not.toHaveBeenCalled();
  floating.dispose();
});

it("disposes the hidden panel on quit and ignores any late callback", () => {
  const { floating, owner, ready, close, showRecorder } = setup();
  floating.dispose();
  floating.dispose();
  ready();
  close();
  floating.publish(recording);
  expect(native.panel.close).toHaveBeenCalledOnce();
  expect(native.create).toHaveBeenCalledOnce();
  expect(owner.show).not.toHaveBeenCalled();
  expect(showRecorder).not.toHaveBeenCalled();
});

it.each(["timeout", "send"])("reveals the resident owner without focus on %s failure", (failure) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { floating, owner, ready, showRecorder } = setup();
  floating.background(true);
  if (failure === "send") {
    ready();
    native.send.mockImplementationOnce(() => { throw new Error("Connection lost"); });
  }
  floating.publish(recording);
  if (failure === "timeout") vi.advanceTimersByTime(5100);
  expect(native.panel.close).toHaveBeenCalledOnce();
  expect(owner.showInactive).toHaveBeenCalledOnce();
  expect(owner.show).not.toHaveBeenCalled();
  expect(showRecorder).not.toHaveBeenCalled();
  floating.dispose();
});

it("restores a suppressed live overlay on close, then expands the same hidden owner", () => {
  const { floating, owner, ready, showRecorder } = setup();
  ready();
  floating.publish(recording);
  floating.reopen();
  floating.background(true);
  expect(native.panel.showInactive).toHaveBeenCalledTimes(2);
  expect(owner.hide).toHaveBeenCalledOnce();
  floating.reopen();
  expect(owner.show).toHaveBeenCalledTimes(2);
  expect(showRecorder).toHaveBeenCalledTimes(2);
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
  const { floating, owner, ready, showRecorder } = setup();
  ready();
  floating.background(true);
  floating.watchShortcut();
  vi.advanceTimersByTime(3500);
  if (scenario === "starting") floating.publish({ ...recording, phase: "starting" });
  floating.watchShortcut();
  vi.advanceTimersByTime(1500);
  expect(owner.showInactive).toHaveBeenCalledOnce();
  expect(owner.show).not.toHaveBeenCalled();
  expect(showRecorder).not.toHaveBeenCalled();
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
  const { floating, owner, ready, showRecorder } = setup();
  ready();
  floating.publish(recording);
  floating.reopen();
  floating.publish({ ...recording, phase: "error", audioIssue });
  expect(native.panel.showInactive).toHaveBeenCalledTimes(2);
  floating.background(false);
  expect(owner.minimize).toHaveBeenCalledOnce();
  owner.isMinimized.mockReturnValue(true);
  floating.reopen();
  expect(owner.unminimize).toHaveBeenCalledOnce();
  expect(showRecorder).toHaveBeenCalled();
  floating.dispose();
});

it.each(["idle", "starting", "error", "recording"] as const)(
  "keeps the macOS owner hidden after a shortcut reaches %s",
  (phase) => {
    const platform = pinPlatform("darwin");
    onTestFinished(() => restorePlatform(platform));
    const { floating, owner, ready, showRecorder } = setup();
    ready();
    floating.background(true);
    floating.watchShortcut();
    expect(owner.webview.executeJavascript).toHaveBeenCalledExactlyOnceWith("void 0");
    floating.publish({ ...recording, phase });
    vi.advanceTimersByTime(30000);
    expect(owner.showInactive).not.toHaveBeenCalled();
    expect(owner.show).not.toHaveBeenCalled();
    expect(showRecorder).not.toHaveBeenCalled();
    if (phase !== "idle") {
      expect(native.panel.showInactive).toHaveBeenCalledOnce();
      floating.reopen();
      expect(owner.show).toHaveBeenCalledOnce();
    }
    floating.dispose();
  },
);

const meeting = { ...recording, mode: "meeting", meterSessionId: "private", system: true } as const;

it("drives dictation levels and time without owner updates and stops on saving", () => {
  const { floating, ready } = setup();
  const dictation = { ...recording, level: 0, meterSessionId: "private" };
  floating.publish(dictation);
  floating.publishLevel("private", "mic", () => 0.7);
  expect(ready()).toEqual({ ...recording, level: 0.7 });
  vi.advanceTimersByTime(1000);
  expect(native.send).toHaveBeenLastCalledWith({ ...recording, level: 0, elapsedMs: 2200 });
  floating.publishLevel("private", "mic", () => 0.6);
  expect(native.send).toHaveBeenLastCalledWith({ ...recording, level: 0.6, elapsedMs: 2200 });
  floating.publish({ ...dictation, audioIssue: "mic-gap" });
  expect(ready()).toEqual({ ...recording, level: 0, elapsedMs: 2200, audioIssue: "mic-gap" });
  floating.publish({ ...dictation, phase: "saving" });
  native.send.mockClear();
  floating.publishLevel("private", "mic", () => 1);
  vi.advanceTimersByTime(2000);
  expect(native.send).not.toHaveBeenCalled();
  floating.dispose();
});

it("preserves fresh audio and elapsed time when dictation becomes a meeting", () => {
  const { floating, ready } = setup();
  floating.publish({ ...recording, meterSessionId: "private" });
  floating.publishLevel("private", "mic", () => 0.7);
  vi.advanceTimersByTime(100);
  floating.publish({ ...meeting, system: false });
  expect(ready()).toEqual({ ...recording, mode: "meeting", level: 0.7, elapsedMs: 1300 });
  floating.dispose();
});

it("mixes fresh meeting samples and advances the clock without owner updates", () => {
  const { floating, ready } = setup();
  floating.background(true);
  floating.publish(meeting);
  floating.publishLevel("private", "system", () => 0.8);
  expect(ready()).toEqual({ ...recording, mode: "meeting", system: true, level: 0.8 });
  vi.advanceTimersByTime(100);
  floating.publishLevel("private", "mic", () => 0.2);
  expect(native.send).toHaveBeenLastCalledWith(expect.objectContaining({ level: 0.8, elapsedMs: 1300 }));
  vi.advanceTimersByTime(200);
  floating.publishLevel("private", "mic", () => 0.3);
  expect(native.send).toHaveBeenLastCalledWith(expect.objectContaining({ level: 0.3, elapsedMs: 1500 }));
  floating.publish({ ...meeting, audioIssue: "system-gap" });
  vi.advanceTimersByTime(700);
  expect(native.send).toHaveBeenLastCalledWith({
    ...recording, mode: "meeting", system: true, audioIssue: "system-gap", level: 0, elapsedMs: 2200,
  });
  floating.dispose();
});

it("ignores dropped tracks, previous sessions, suppressed panels and late samples after stop", () => {
  const { floating, ready } = setup();
  const read = vi.fn(() => 1);
  ready();
  floating.publish(meeting);
  floating.publishLevel("private", "system", () => 1);
  floating.publish({ ...meeting, system: false });
  expect(native.send).toHaveBeenLastCalledWith(expect.objectContaining({ level: 0 }));
  floating.publishLevel("private", "system", read);
  floating.publishLevel("private", "mic", () => 1);
  floating.publish({ ...meeting, meterSessionId: "new" });
  expect(native.send).toHaveBeenLastCalledWith(expect.objectContaining({ level: 0 }));
  floating.publishLevel("private", "mic", read);
  floating.reopen();
  floating.publishLevel("new", "mic", read);
  floating.background(true);
  floating.publish({ ...meeting, phase: "saving" });
  native.send.mockClear();
  floating.publishLevel("new", "mic", read);
  vi.advanceTimersByTime(2000);
  expect(read).not.toHaveBeenCalled();
  expect(native.send).not.toHaveBeenCalled();
  expect(native.panel.showInactive).toHaveBeenCalledTimes(2);
  floating.dispose();
});

it("isolates a failed level send from capture", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { floating, ready } = setup();
  ready();
  floating.publish(meeting);
  native.send.mockImplementationOnce(() => { throw new Error("Connection lost"); });
  expect(() => floating.publishLevel("private", "mic", () => 1)).not.toThrow();
  expect(native.panel.close).toHaveBeenCalledOnce();
  floating.dispose();
});
