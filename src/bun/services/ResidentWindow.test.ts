import { beforeEach, describe, expect, it, vi } from "vitest";
import { installResidentWindow } from "./ResidentWindow.js";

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
  Utils: { quit: app.quit },
}));

function setup() {
  const floating = { background: vi.fn(), reopen: vi.fn() };
  const dispose = vi.fn();
  installResidentWindow({ on: app.on }, floating, dispose);
  return { floating, dispose };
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
