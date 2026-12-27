import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withPlatform } from "./testHelpers/platformMock.js";
import { createAppRestart, revealRunningApp, runningAppBundle } from "./RunningApp.js";

const mocks = vi.hoisted(() => ({ exists: vi.fn(() => true), spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn, execFile: vi.fn() }));
vi.mock("node:fs", () => ({ existsSync: mocks.exists }));

it.each([
  "/Applications/Cross Recorder.app",
  "/Users/me/Downloads/Cross Recorder (2).app",
  "/Volumes/Installer.app/Renamed.app",
])("locates the actual running copy at %s", (app) => {
  expect(runningAppBundle(app + "/Contents/Resources/app/bun")).toBe(app);
});

it.each([
  undefined,
  "/Users/me/cross-recorder/src/bun/services",
  "Cross Recorder.app/Contents/Resources/app/bun",
  "/Applications/Other/Contents/Resources/app/bun",
  "/Applications/Cross Recorder.app/Contents/Resources/app/native",
  "/Applications/../Wrong.app/Contents/Resources/app/bun",
  "/.app/Contents/Resources/app/bun",
])("rejects an unrecognized runtime location %s", (directory) => {
  expect(runningAppBundle(directory)).toBeNull();
});

it("returns unavailable when run from the source tree", async () => {
  expect(await withPlatform("darwin", () => revealRunningApp())).toBe(false);
  expect(await withPlatform("linux", () => revealRunningApp())).toBe(false);
});

const bundle = "/Applications/Renamed (2).app";
const directory = bundle + "/Contents/Resources/app/bun";

function setup() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn(), unref: vi.fn(),
  });
  mocks.spawn.mockReturnValue(child);
  const quit = vi.fn(() => true);
  const restart = withPlatform("darwin", () => createAppRestart(quit, directory));
  if (!restart) throw new Error("Missing restart");
  return { restart, quit, child };
}

describe("Restart", () => {
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

  it("開発環境・別 OS・ヘルパーがない場合は再起動を提供しない", () => {
    expect(withPlatform("darwin", () => createAppRestart(vi.fn()))).toBeUndefined();
    expect(withPlatform("linux", () => createAppRestart(vi.fn(), directory))).toBeUndefined();
    mocks.exists.mockReturnValueOnce(false);
    expect(withPlatform("darwin", () => createAppRestart(vi.fn(), directory))).toBeUndefined();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it("起動中のアプリを検証したヘルパーだけに再起動を委ね、一度だけ終了する", () => {
    const { restart, quit, child } = setup();
    restart.restart();
    restart.restart();
    expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith(
      bundle + "/Contents/Resources/app/native/status-item", ["--restart", String(process.pid), bundle],
      { detached: true, stdio: ["pipe", "pipe", "ignore"] },
    );
    expect(restart.available).toBe(false);
    expect(quit).not.toHaveBeenCalled();
    child.stdout.write("rea");
    child.stdout.write("dy\n");
    expect(quit).not.toHaveBeenCalled();
    expect(child.stdin.read()?.toString()).toBe("restart\n");
    child.stdout.write("armed\n");
    expect(quit).toHaveBeenCalledOnce();
    restart.dispose();
    expect(child.kill).not.toHaveBeenCalled();
    expect(child.unref).toHaveBeenCalledOnce();
  });

  it("起動待ちに録音が始まれば再起動を取り消し、再試行できる", () => {
    const { restart, quit, child } = setup();
    quit.mockReturnValueOnce(false);
    restart.restart();
    child.stdout.write("ready\n");
    child.stdout.write("armed\n");
    expect(child.kill).toHaveBeenCalledOnce();
    expect(restart.available).toBe(true);
    restart.restart();
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
    restart.dispose();
  });

  it("再起動の準備完了前にヘルパーが停止した場合はアプリを終了しない", () => {
    const { restart, quit, child } = setup();
    restart.restart();
    child.stdout.write("ready\n");
    child.emit("exit");
    expect(quit).not.toHaveBeenCalled();
    expect(restart.available).toBe(true);
  });

  it("通常の終了が先に確定したら、遅れた応答で再起動しない", () => {
    const { restart, quit, child } = setup();
    restart.restart();
    child.stdout.write("ready\n");
    restart.dispose();
    child.stdout.write("armed\n");
    expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
    expect(quit).not.toHaveBeenCalled();
    expect(restart.available).toBe(false);
  });

  it.each(["timeout", "error", "exit", "invalid", "dispose"])("%s で終了手続きを中止する", (reason) => {
    vi.useFakeTimers();
    const { restart, quit, child } = setup();
    restart.restart();
    if (reason === "timeout") vi.advanceTimersByTime(5000);
    else if (reason === "invalid") child.stdout.write("ready\nother\n");
    else if (reason === "dispose") restart.dispose();
    else child.emit(reason);
    expect(child.kill).toHaveBeenCalledOnce();
    child.stdout.write("ready\n");
    expect(quit).not.toHaveBeenCalled();
  });
});
