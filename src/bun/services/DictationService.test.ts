import { afterEach, expect, it, vi } from "vitest";
import type { TranscriptionResult } from "../../shared/types.js";
import { DictationService } from "./DictationService.js";

function setup(status = "inserted") {
  const target = { insert: vi.fn(async (_text: string) => status), cancel: vi.fn() };
  const open = vi.fn(() => target);
  const callbacks: Array<(result: TranscriptionResult) => void> = [];
  const service = new DictationService(open, (_id, _kind, notify, options) => {
    expect(options?.allowNativeFallback).toBe(false);
    callbacks.push(notify);
    return { status: "transcribing" };
  });
  const notify = vi.fn();
  const { token } = service.begin();
  expect(open).toHaveBeenCalledOnce();
  service.finish(token, "clip", notify);
  function done(text: string) {
    callbacks[0]?.({ status: "done", trackKind: "mic", text });
  }
  return { service, target, token, notify, done, callbacks };
}

afterEach(() => { vi.useRealTimers(); });

it("sends cleaned text only once and keeps the raw transcript", async () => {
  const { service, target, token, notify, done, callbacks } = setup();
  service.finish(token, "clip", notify);
  expect(callbacks).toHaveLength(1);
  done("えっと、 こんにちは");
  done("repeat");
  await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(target.insert).toHaveBeenCalledExactlyOnceWith("こんにちは");
  expect(notify).toHaveBeenCalledWith({
    token, recordingId: "clip", text: "こんにちは", raw: "えっと、 こんにちは", status: "inserted",
  });
});

it.each(["discard", "replace", "dispose"])("ignores late replies after %s", (action) => {
  const { service, target, token, notify, done } = setup();
  if (action === "replace") service.begin();
  else if (action === "discard") service.discard(token);
  else service.dispose();
  done("stale");
  expect(target.cancel).toHaveBeenCalledOnce();
  expect(target.insert).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  service.dispose();
});

it.each(["tab\there", "submit\n", "escape\u001b", "separator\u2028"])("rejects controls before cleanup", (text) => {
  const { target, done, notify } = setup();
  done(text);
  expect(target.insert).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "copy", reason: "unsafe-text" }));
});

it.each(["focus-changed", "permission", "unsupported", "failed"])("offers manual copying on %s", async (reason) => {
  const { done, notify } = setup(reason);
  done("hello");
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ status: "copy", reason, text: "hello" }),
  ));
});

it("times out a stalled transcription and ignores its late result", () => {
  vi.useFakeTimers();
  const { target, notify, done } = setup();
  vi.advanceTimersByTime(120_001);
  done("late");
  expect(target.insert).not.toHaveBeenCalled();
  expect(target.cancel).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", reason: "timeout" }));
});

it("terminates an unresponsive helper", () => {
  vi.useFakeTimers();
  const { target, notify, done } = setup();
  target.insert.mockImplementation(() => new Promise<string>(() => {}));
  done("hello");
  vi.advanceTimersByTime(5_001);
  expect(target.cancel).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "copy", reason: "timeout" }));
});
