import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMacStatusItem, type StatusSnapshot } from "./MacStatusItem.js";
import { withPlatform } from "./testHelpers/platformMock.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

function setup() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn(),
  });
  spawn.mockReturnValue(child);
  const inspect = vi.fn(({ id }: { id: number }): StatusSnapshot => ({
    id, status: "ready", mode: "dictation", canPaste: true, canQuit: true, canRestart: false, version: "1.2.3",
  }));
  const command = vi.fn();
  const unavailable = vi.fn();
  const dispose = withPlatform("darwin", () => installMacStatusItem({ inspect, command, unavailable }));
  const send = (line: object) => child.stdout.write(JSON.stringify(line) + "\n");
  return { child, inspect, command, unavailable, dispose, send };
}

describe("macOS status menu", () => {
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

  it("起動を確認してから、クリックのたびに新しい状態だけを返す", () => {
    const { child, send, inspect, command, dispose, unavailable } = setup();
    expect(spawn).toHaveBeenCalledWith(expect.stringMatching(/[/\\]build[/\\]native[/\\]status-item$/),
      ["--status-menu"], { stdio: ["pipe", "pipe", "ignore"] });
    send({ action: "quit-recorder" });
    send({ action: "inspect", id: 1 });
    child.stdout.write('{"action":"rea');
    child.stdout.write('dy"}\n{"action":"inspect","id":2}\n');
    expect(child.stdin.read()?.toString()).toBe(JSON.stringify(inspect.mock.results[0]?.value) + "\n");
    send({ action: "inspect", id: 2 });
    send({ action: "inspect", id: 1 });
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ action: "inspect", id: 2 });
    expect(command).not.toHaveBeenCalled();
    send({ action: "paste-last", pid: 123 });
    send({ action: "quit-recorder" });
    expect(command).toHaveBeenCalledExactlyOnceWith({ action: "paste-last", pid: 123 });
    send({ action: "inspect", id: 3 });
    send({ action: "open-history" });
    expect(command).toHaveBeenLastCalledWith({ action: "open-history" });
    dispose();
    dispose();
    child.emit("exit");
    send({ action: "inspect", id: 4 });
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(unavailable).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it("前のメニューの有効な操作を新しいメニューへ持ち越さない", () => {
    const { send, inspect, command, dispose } = setup();
    send({ action: "ready" });
    send({ action: "inspect", id: 1 });
    inspect.mockReturnValueOnce({
      id: 2, status: "recording", mode: "recorder", canPaste: false, canQuit: false, canRestart: false, version: "1.2.3",
    });
    send({ action: "inspect", id: 2 });
    send({ action: "inspect", id: 1 });
    send({ action: "paste-last", pid: 123 });
    expect(command).not.toHaveBeenCalled();
    dispose();
  });

  it("distinguishes the status click from the input menu", () => {
    const { send, inspect, dispose } = setup();
    send({ action: "ready" });
    send({ action: "info", id: 1 });
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ action: "info", id: 1 });
    dispose();
  });

  it("accepts one reset only for the current Option-click with timings while idle", () => {
    const { child, send, inspect, command, dispose } = setup();
    const request = { action: "info", option: true, id: 1 };
    const reset = { action: "reset-timings", id: 1 };
    send({ action: "ready" });
    send({ ...request, action: "inspect" });
    for (const option of [false, 1, "true", null]) send({ ...request, option });
    expect(inspect).not.toHaveBeenCalled();
    send(request);
    expect(inspect).toHaveBeenCalledExactlyOnceWith(request);
    send(reset);
    const timing = { sent: { count: 1, last: 180, median: 180 } };
    const ready = { ...inspect.mock.results[0]?.value, timing };
    inspect.mockImplementation(({ id }) => ({ ...ready, id }));
    send({ action: "info", id: 2 });
    send({ ...reset, id: 2 });
    send({ action: "inspect", id: 3 });
    send({ ...reset, id: 3 });
    inspect.mockReturnValueOnce({ ...ready, id: 4, status: "busy" });
    send({ ...request, id: 4 });
    send({ ...reset, id: 4 });
    send({ ...request, id: 5 });
    send({ ...request, id: 6 });
    for (const id of [undefined, 0, 5, 6.1, "6", 2 ** 31]) send({ ...reset, id });
    send({ ...reset, id: 6, text: "ignore" });
    child.stdout.write('{"action":"reset-timings","id":6,"id":6}\n');
    expect(command).not.toHaveBeenCalled();
    send({ ...reset, id: 6 });
    send({ ...reset, id: 6 });
    expect(command).toHaveBeenCalledExactlyOnceWith({ ...reset, id: 6 });
    dispose();
  });

  it("accepts one choice only for the latest inspection and its offered list", () => {
    const { child, send, inspect, command, dispose } = setup();
    const inputs = {
      profile: "meeting", microphones: { labels: ["System Default", "USB: Mic"], selected: -1 },
      languages: { labels: ["Japanese 日本語"], selected: 0 },
    } as const;
    send({ action: "ready" });
    send({ action: "inspect", id: 1 });
    send({ action: "select-microphone", id: 1, index: 0 });
    const ready = { ...inspect.mock.results[0]?.value, inputs };
    inspect.mockImplementation(({ id }) => ({ ...ready, id }));
    send({ action: "inspect", id: 2 });
    send({ action: "inspect", id: 3 });
    const choice = { action: "select-microphone", id: 3, index: 1 };
    for (const id of [undefined, 0, 2, "3", 3.1, 2 ** 31]) send({ ...choice, id });
    for (const index of [undefined, -1, 0.5, "0", 2, 32]) send({ ...choice, index });
    send({ ...choice, action: "select-language" });
    send({ ...choice, deviceId: "private" });
    child.stdout.write('{"action":"select-microphone","id":3,"index":0,"index":1}\n');
    expect(command).not.toHaveBeenCalled();
    send(choice);
    send({ ...choice, action: "select-language", index: 0 });
    expect(command).toHaveBeenCalledExactlyOnceWith(choice);
    inspect.mockReturnValueOnce({ ...ready, id: 4, status: "busy" });
    send({ action: "inspect", id: 4 });
    send({ ...choice, id: 4 });
    expect(command).toHaveBeenCalledOnce();
    send({ action: "inspect", id: 5 });
    send({ action: "select-language", id: 5, index: 0 });
    expect(command).toHaveBeenLastCalledWith({ action: "select-language", id: 5, index: 0 });
    dispose();
  });

  it("状態を返せなくてもアプリは終了しない", () => {
    const { send, inspect, unavailable } = setup();
    send({ action: "ready" });
    inspect.mockImplementationOnce(() => { throw new Error("unavailable"); });
    send({ action: "inspect", id: 1 });
    expect(unavailable).toHaveBeenCalledOnce();
  });

  it("不正な行・余分なキー・範囲外の PID と ID を無視する", () => {
    const { child, send, command, dispose, inspect } = setup();
    send({ action: "ready" });
    child.stdout.write('invalid\nnull\n{}\n');
    send({ action: "unknown" });
    send({ action: "quit-recorder", pid: 23 });
    for (const n of [undefined, -1, 0, 1.5, "123", 2 ** 31]) {
      send({ action: "inspect", id: n });
      send({ action: "paste-last", pid: n });
    }
    expect(inspect).not.toHaveBeenCalled();
    send({ action: "inspect", id: 1 });
    send({ action: "paste-last" });
    child.stdout.write('{"action":"paste-last","pid":1,"pid":2}\n');
    send({ action: "paste-last", pid: 17, text: "ignore" });
    expect(command).not.toHaveBeenCalled();
    send({ action: "paste-last", pid: 2 ** 31 - 1 });
    expect(command).toHaveBeenCalledExactlyOnceWith({ action: "paste-last", pid: 2 ** 31 - 1 });
    dispose();
  });

  it.each(["timeout", "exit", "stdin", "stdout", "oversize"] as const)("%s で停止し、代替メニューを一度だけ開く", (failure) => {
    vi.useFakeTimers();
    const { child, send, command, unavailable } = setup();
    if (failure === "timeout") vi.advanceTimersByTime(5000);
    else {
      send({ action: "ready" });
      if (failure === "exit") child.emit("exit");
      else if (failure === "oversize") {
        child.stdout.write("x".repeat(512));
        child.stdout.write("x");
      } else child[failure].emit("error", new Error("disconnected"));
    }
    expect(unavailable).toHaveBeenCalledOnce();
    child.emit("exit");
    send({ action: "ready" });
    send({ action: "inspect", id: 1 });
    send({ action: "open-recorder" });
    expect(command).not.toHaveBeenCalled();
    expect(unavailable).toHaveBeenCalledOnce();
  });

  it("起動できないときはトレイに戻す", () => {
    spawn.mockImplementationOnce(() => { throw new Error("unavailable"); });
    expect(setup().unavailable).toHaveBeenCalledOnce();
  });
});
