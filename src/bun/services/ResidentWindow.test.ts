import { beforeEach, describe, expect, it, vi } from "vitest";
import { fileMenu, installResidentWindow, recorderMenu } from "./ResidentWindow.js";
import type { installMacStatusItem, StatusSnapshot } from "./MacStatusItem.js";
import { withPlatform } from "./testHelpers/platformMock.js";

type Handler = (event: unknown) => void;
const app = vi.hoisted(() => {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    on: (name: string, handler: Handler) => { handlers.set(name, handler); },
    quit: vi.fn(() => {
      const event = { response: undefined as { allow: boolean } | undefined };
      handlers.get("before-quit")?.(event);
      return event.response?.allow !== false;
    }),
    remove: vi.fn(),
    setMenu: vi.fn(),
    trayVisible: true,
  };
});

const mac = vi.hoisted(() => ({
  install: vi.fn<typeof installMacStatusItem>(),
  stop: vi.fn(),
  restart: vi.fn(),
  cancelRestart: vi.fn(),
  timings: { summary: vi.fn<() => StatusSnapshot["timing"]>(), clear: vi.fn() },
}));
vi.mock("./DictationLatency.js", () => ({ dictationLatency: mac.timings }));
vi.mock("./MacStatusItem.js", () => ({ installMacStatusItem: mac.install }));
vi.mock("./RunningApp.js", () => ({
  createAppRestart: () => ({ available: true, restart: mac.restart, dispose: mac.cancelRestart }),
}));

vi.mock("electrobun/main", () => ({
  default: { events: { on: app.on } },
  ApplicationMenu: { on: app.on },
  Tray: class {
    visible = app.trayVisible;
    setMenu = app.setMenu;
    on = app.on;
    remove = app.remove;
  },
}));

function setup() {
  const floating = { background: vi.fn(), reopen: vi.fn() };
  const dispose = vi.fn();
  const openFileTranscription = vi.fn();
  const canQuitNatively = vi.fn(() => true);
  const showHistory = vi.fn();
  const pasteFromMenu = vi.fn();
  const chooseResidentInput = vi.fn(async () => {});
  const status: Pick<StatusSnapshot, "status" | "mode" | "canPaste" | "canQuit"> = {
    status: "ready", mode: "dictation", canPaste: true, canQuit: true,
  };
  const quitWhenIdle = vi.fn(() => status.canQuit && app.quit());
  installResidentWindow({ on: app.on }, floating, dispose, {
    openFileTranscription, canQuitNatively, quitWhenIdle, showHistory, pasteFromMenu, chooseResidentInput,
    residentStatus: () => status,
  });
  return {
    floating, dispose, openFileTranscription, canQuitNatively, showHistory, pasteFromMenu, status, quitWhenIdle,
    chooseResidentInput,
  };
}

function emit(name: string, action?: string) {
  const event = { data: { action }, response: undefined };
  app.handlers.get(name)?.(event);
  return event;
}

function setupMac() {
  mac.install.mockReturnValueOnce(mac.stop);
  const window = setup();
  const menu = mac.install.mock.calls[0]?.[0];
  if (!menu) throw new Error("macOS status item was not installed");
  return { ...window, menu };
}

describe("resident recording window", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mac.timings.summary.mockReset();
    app.handlers.clear();
    app.trayVisible = true;
    mac.install.mockImplementation(({ unavailable }) => { unavailable(); return mac.stop; });
  });

  it("offers transcription only on macOS and preserves the current view", () => {
    const { floating, openFileTranscription } = setup();
    const action = "transcribe-audio-file";
    for (const platform of ["linux", "win32"] as const) {
      withPlatform(platform, () => {
        expect(fileMenu()).toEqual([]);
        emit("application-menu-clicked", action);
      });
    }
    expect(floating.reopen).not.toHaveBeenCalled();
    expect(openFileTranscription).not.toHaveBeenCalled();
    withPlatform("darwin", () => {
      expect(fileMenu()).toEqual([{ label: "File", submenu: [{ label: "Transcribe Audio File…", action }] }]);
      emit("will-close");
      emit("application-menu-clicked", action);
      expect(floating.reopen).toHaveBeenCalledExactlyOnceWith("current");
      expect(openFileTranscription).toHaveBeenCalledOnce();
      emit("application-menu-clicked", "open-recorder");
      expect(floating.reopen).toHaveBeenLastCalledWith();
      emit("before-quit");
      emit("application-menu-clicked", action);
      expect(openFileTranscription).toHaveBeenCalledOnce();
    });
  });

  it("vetoes native close synchronously and keeps controls alive for menu close and OS reopen", () => {
    const { floating, dispose } = setup();
    expect(emit("will-close").response).toEqual({ allow: false });
    emit("application-menu-clicked", "close-recorder");
    expect(floating.background).toHaveBeenCalledTimes(2);
    emit("reopen");
    emit("tray-clicked", "open-recorder");
    expect(floating.reopen).toHaveBeenCalledTimes(2);
    expect(dispose).not.toHaveBeenCalled();
    expect(app.remove).not.toHaveBeenCalled();
  });

  it("vetoes native quit before teardown during a file job and allows a later restart", () => {
    const { floating, dispose, canQuitNatively } = setup();
    canQuitNatively.mockReturnValue(false);
    expect(emit("before-quit").response).toEqual({ allow: false });
    expect(floating.reopen).toHaveBeenCalledExactlyOnceWith("current");
    expect(dispose).not.toHaveBeenCalled();
    expect(app.remove).not.toHaveBeenCalled();
    expect(emit("will-close").response).toEqual({ allow: false });
    canQuitNatively.mockReturnValue(true);
    expect(emit("before-quit").response).toBeUndefined();
    expect(dispose).toHaveBeenCalledOnce();
    expect(app.remove).toHaveBeenCalledOnce();
    canQuitNatively.mockReturnValue(false);
    expect(emit("before-quit").response).toBeUndefined();
    expect(floating.reopen).toHaveBeenCalledOnce();
  });

  it.each(["tray-clicked", "application-menu-clicked"])("quits once via %s and allows native teardown", (event) => {
    const { dispose } = setup();
    emit(event, "quit-recorder");
    expect(emit("will-close").response).toBeUndefined();
    emit("close");
    emit(event, "quit-recorder");
    expect(app.quit).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(app.remove).toHaveBeenCalledOnce();
  });

  it("preserves a recovery path when the tray cannot start", () => {
    app.trayVisible = false;
    const { floating } = setup();
    emit("will-close");
    expect(floating.background).toHaveBeenCalledWith(process.platform === "darwin");
    expect(app.setMenu).not.toHaveBeenCalled();
  });

  it("macOS では ⌘Q と ⌘W で常駐し、完全終了にはキーを割り当てない", () => {
    withPlatform("darwin", () => {
      const { floating, dispose } = setup();
      const { submenu } = recorderMenu();
      expect(submenu).toContainEqual({
        label: "Keep Running in Background", action: "close-recorder", accelerator: "CommandOrControl+Q",
      });
      expect(submenu).toContainEqual({
        label: "Close Window", action: "close-recorder", accelerator: "CommandOrControl+W",
      });
      expect(submenu).toContainEqual({ label: "Quit Cross Recorder Completely", action: "quit-recorder" });
      emit("application-menu-clicked", "close-recorder");
      expect(floating.background).toHaveBeenCalledExactlyOnceWith(true);
      expect(dispose).not.toHaveBeenCalled();
      expect(app.quit).not.toHaveBeenCalled();
      emit("reopen");
      expect(floating.reopen).toHaveBeenCalledExactlyOnceWith();
    });
  });

  it.each(["linux", "win32"] as const)("%s の終了キーとトレイはそのまま使う", (platform) => {
    withPlatform(platform, () => {
      const { showHistory } = setup();
      expect(recorderMenu().submenu).toContainEqual({
        label: "Quit Cross Recorder", action: "quit-recorder", accelerator: "CommandOrControl+Q",
      });
      expect(mac.install).not.toHaveBeenCalled();
      expect(app.setMenu).toHaveBeenCalledExactlyOnceWith([
        { type: "normal", label: "Open Cross Recorder", action: "open-recorder" },
        { type: "separator" },
        { type: "normal", label: "Quit Cross Recorder", action: "quit-recorder" },
      ]);
      emit("tray-clicked", "open-history");
      emit("tray-clicked", "restart-recorder");
      expect(showHistory).not.toHaveBeenCalled();
      expect(mac.restart).not.toHaveBeenCalled();
    });
  });

  it("履歴だけを表示し、貼り付けでウィンドウを開かない", () => {
    withPlatform("darwin", () => {
      const { floating, showHistory, pasteFromMenu, menu } = setupMac();
      expect(app.setMenu).not.toHaveBeenCalled();
      menu.command({ action: "paste-last", pid: 543 });
      expect(pasteFromMenu).toHaveBeenCalledExactlyOnceWith(543);
      expect(floating.reopen).not.toHaveBeenCalled();
      menu.command({ action: "open-history" });
      expect(floating.reopen).toHaveBeenCalledExactlyOnceWith("current");
      expect(showHistory).toHaveBeenCalledOnce();
      menu.command({ action: "open-recorder" });
      expect(floating.reopen).toHaveBeenLastCalledWith();
    });
  });

  it("dispatches input choices only from the native helper without bringing the app forward", () => {
    withPlatform("darwin", () => {
      const { floating, menu, chooseResidentInput, pasteFromMenu } = setupMac();
      const mic = { action: "select-microphone", id: 1, index: 0 } as const;
      const speech = { action: "select-language", id: 2, index: 4 } as const;
      menu.command(mic);
      menu.command(speech);
      emit("application-menu-clicked", speech.action);
      emit("close");
      menu.command(mic);
      expect(chooseResidentInput.mock.calls).toEqual([[mic], [speech]]);
      expect(floating.reopen).not.toHaveBeenCalled();
      expect(pasteFromMenu).not.toHaveBeenCalled();
    });
  });

  it("returns timings only for Option-click and rechecks availability before a native reset", () => {
    withPlatform("darwin", () => {
      const { menu, floating, status, pasteFromMenu } = setupMac();
      const timing = {
        sent: { count: 2, last: 230, median: 250 },
        changed: { count: 1, median: 280 },
      };
      const reset = { action: "reset-timings", id: 4 } as const;
      expect(menu.inspect({ action: "info", id: 1 })).not.toHaveProperty("timing");
      expect(menu.inspect({ action: "inspect", id: 2 })).not.toHaveProperty("timing");
      expect(mac.timings.summary).not.toHaveBeenCalled();
      expect(menu.inspect({ action: "info", id: 3, option: true })).not.toHaveProperty("timing");
      mac.timings.summary.mockReturnValue(timing);
      expect(menu.inspect({ action: "info", id: 4, option: true })).toEqual({
        ...status, id: 4, version: expect.any(String), canRestart: true, timing,
      });
      emit("application-menu-clicked", reset.action);
      emit("tray-clicked", reset.action);
      status.status = "recording";
      menu.command(reset);
      expect(mac.timings.clear).not.toHaveBeenCalled();
      status.status = "ready";
      mac.timings.summary.mockReturnValueOnce(undefined);
      menu.command(reset);
      expect(mac.timings.clear).not.toHaveBeenCalled();
      menu.command(reset);
      emit("close");
      menu.command(reset);
      expect(mac.timings.clear).toHaveBeenCalledOnce();
      expect(floating.reopen).not.toHaveBeenCalled();
      expect(pasteFromMenu).not.toHaveBeenCalled();
    });
  });

  it("メニューを開いた後に録音が始まると貼り付け・再起動・完全終了を拒否する", () => {
    withPlatform("darwin", () => {
      const { status, dispose, menu, pasteFromMenu } = setupMac();
      expect(menu.inspect({ action: "inspect", id: 7 })).toEqual({
        ...status, id: 7, version: expect.any(String), canRestart: true,
      });
      Object.assign(status, { status: "recording", canPaste: false, canQuit: false });
      expect(menu.inspect({ action: "inspect", id: 8 })).toMatchObject({ ...status, id: 8, canRestart: false });
      menu.command({ action: "paste-last", pid: 543 });
      menu.command({ action: "restart-recorder" });
      menu.command({ action: "quit-recorder" });
      expect(pasteFromMenu).not.toHaveBeenCalled();
      expect(mac.restart).not.toHaveBeenCalled();
      expect(app.quit).not.toHaveBeenCalled();
      expect(dispose).not.toHaveBeenCalled();
      Object.assign(status, { status: "ready", canQuit: true });
      menu.command({ action: "restart-recorder" });
      expect(mac.restart).toHaveBeenCalledOnce();
      menu.command({ action: "quit-recorder" });
      expect(app.quit).toHaveBeenCalledOnce();
      expect(mac.stop).toHaveBeenCalledOnce();
      expect(mac.cancelRestart).toHaveBeenCalledOnce();
      menu.unavailable();
      expect(app.setMenu).not.toHaveBeenCalled();
    });
  });

  it("ネイティブメニューが失敗した場合だけトレイに切り替え、貼り付けを提供しない", () => {
    withPlatform("darwin", () => {
      const { showHistory, pasteFromMenu, status, menu, quitWhenIdle } = setupMac();
      menu.unavailable();
      menu.unavailable();
      expect(app.setMenu).toHaveBeenCalledOnce();
      expect(app.setMenu.mock.calls[0]?.[0]).toEqual([
        { type: "normal", label: "Open Cross Recorder", action: "open-recorder" },
        { type: "normal", label: "Show History", action: "open-history" },
        { type: "separator" },
        { type: "normal", label: "Restart", action: "restart-recorder" },
        { type: "normal", label: "Quit Cross Recorder Completely", action: "quit-recorder" },
      ]);
      emit("tray-clicked", "open-history");
      emit("tray-clicked", "paste-last");
      expect(showHistory).toHaveBeenCalledOnce();
      expect(pasteFromMenu).not.toHaveBeenCalled();
      status.canQuit = false;
      emit("tray-clicked", "restart-recorder");
      emit("tray-clicked", "quit-recorder");
      expect(mac.restart).not.toHaveBeenCalled();
      expect(quitWhenIdle).toHaveBeenCalledOnce();
      expect(app.quit).not.toHaveBeenCalled();
      status.canQuit = true;
      emit("tray-clicked", "quit-recorder");
      expect(app.quit).toHaveBeenCalledOnce();
      expect(app.remove).toHaveBeenCalledOnce();
    });
  });
});
