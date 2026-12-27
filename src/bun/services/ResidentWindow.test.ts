import { beforeEach, describe, expect, it, vi } from "vitest";
import { fileMenu, installResidentWindow } from "./ResidentWindow.js";
import { withPlatform } from "./testHelpers/platformMock.js";

type Handler = (event: unknown) => void;
const app = vi.hoisted(() => {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    on: (name: string, handler: Handler) => { handlers.set(name, handler); },
    quit: vi.fn(() => handlers.get("before-quit")?.({})),
    remove: vi.fn(),
    setMenu: vi.fn(),
    trayVisible: true,
  };
});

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
  const fileBusy = vi.fn(() => false);
  installResidentWindow({ on: app.on }, floating, dispose, { openFileTranscription, fileBusy, requestQuit: app.quit });
  return { floating, dispose, openFileTranscription, fileBusy };
}

function emit(name: string, action?: string) {
  const event = { data: { action }, response: undefined };
  app.handlers.get(name)?.(event);
  return event;
}

describe("resident recording window", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    app.handlers.clear();
    app.trayVisible = true;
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
    const { floating, dispose, fileBusy } = setup();
    fileBusy.mockReturnValue(true);
    expect(emit("before-quit").response).toEqual({ allow: false });
    expect(floating.reopen).toHaveBeenCalledExactlyOnceWith("current");
    expect(dispose).not.toHaveBeenCalled();
    expect(app.remove).not.toHaveBeenCalled();
    expect(emit("will-close").response).toEqual({ allow: false });
    fileBusy.mockReturnValue(false);
    expect(emit("before-quit").response).toBeUndefined();
    expect(dispose).toHaveBeenCalledOnce();
    expect(app.remove).toHaveBeenCalledOnce();
    fileBusy.mockReturnValue(true);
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
});
