import { afterEach, expect, it, vi } from "vitest";
import type { DictationPreferences } from "../../shared/dictationPreferences.js";
import type { TranscriptionResult } from "../../shared/types.js";
import { DictationService } from "./DictationService.js";

function setup(status = "inserted", preferences?: DictationPreferences, recordingMs = 0) {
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
  const library = vi.fn();
  if (recordingMs) vi.advanceTimersByTime(recordingMs);
  service.finish(token, "clip", notify, library, preferences);
  function done(text: string) {
    callbacks[0]?.({ status: "done", trackKind: "mic", text });
  }
  return { service, target, token, notify, done, callbacks, library };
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
  const { service, target, token, notify, done, library } = setup();
  if (action === "replace") service.begin();
  else if (action === "discard") service.discard(token);
  else service.dispose();
  done("stale");
  expect(library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: "stale" });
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

it.each([
  "focus-changed", "permission", "unsupported", "unsupported-role", "unsupported-enabled",
  "unsupported-focused", "unsupported-protected", "unsupported-write-access", "unsupported-caret",
  "unsupported-write", "failed",
])("offers manual copying on %s", async (reason) => {
  const { done, notify } = setup(reason);
  done("hello");
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ status: "copy", reason, text: "hello" }),
  ));
});

it.each(["inserted", "focus-changed"])("keeps the original target for a 125s recording and 15s of recognition (%s)", async (status) => {
  vi.useFakeTimers();
  const { target, notify, done } = setup(status, undefined, 125_000);
  vi.advanceTimersByTime(15_000);
  expect(target.cancel).not.toHaveBeenCalled();
  done("冒頭から最後まで");
  await Promise.resolve();
  expect(target.insert).toHaveBeenCalledExactlyOnceWith("冒頭から最後まで");
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({
    status: status === "inserted" ? "inserted" : "copy", text: "冒頭から最後まで",
  }));
});

it("expires the destination five minutes from start even while recognizing speech", () => {
  vi.useFakeTimers();
  const { target, notify, done, library } = setup("inserted", undefined, 290_000);
  vi.advanceTimersByTime(10_000);
  expect(target.cancel).toHaveBeenCalledOnce();
  done("全文");
  expect(target.insert).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "copy", text: "全文", reason: "expired" }));
  expect(library).toHaveBeenCalledWith(expect.objectContaining({ text: "全文" }));
});

it("times out a stalled transcription and ignores its late result", () => {
  vi.useFakeTimers();
  const { target, notify, done, library } = setup();
  vi.advanceTimersByTime(120_001);
  expect(library).not.toHaveBeenCalled();
  done("late");
  expect(library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: "late" });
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

function bindingFixture() {
  let ready!: (status: string) => void;
  const target = {
    ready: new Promise<string>((resolve) => { ready = resolve; }),
    insert: vi.fn(async (_text: string) => "inserted"),
    cancel: vi.fn(),
  };
  const open = vi.fn(() => target);
  const notify = vi.fn();
  const service = new DictationService(open, (_id, _kind, onResult) => {
    onResult({ status: "done", trackKind: "mic", text: "hello" });
    return { status: "transcribing" };
  });
  return { service, target, ready, notify, open };
}

it("does not open a target after a delayed shortcut RPC", async () => {
  const { service, open, notify } = bindingFixture();
  const job = service.begin(performance.now() - 300);
  await job.ready;
  service.finish(job.token, "clip", notify);
  expect(open).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "copy", reason: "timeout" }));
});

it.each(["unsupported-focus", "unsupported-role", "unsupported-enabled", "unsupported-focused",
  "unsupported-protected", "unsupported-write-access", "unsupported-caret"])(
  "reports %s without giving the helper the transcript",
  async (reason) => {
    const { service, target, ready, notify } = bindingFixture();
    const job = service.begin();
    ready(reason);
    await job.ready;
    service.finish(job.token, "clip", notify);
    expect(target.cancel).toHaveBeenCalledOnce();
    expect(target.insert).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason }));
  },
);

it("does not display unknown output from the insertion helper", async () => {
  const { done, notify } = setup("unknown-helper-status");
  done("hello");
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ status: "copy", reason: "failed" }),
  ));
});

it("allows only a helper which acknowledged binding before transcription", async () => {
  const { service, target, ready, notify } = bindingFixture();
  const job = service.begin();
  service.finish(job.token, "clip", notify);
  expect(target.insert).not.toHaveBeenCalled();
  ready("ready");
  await job.ready;
  service.finish(job.token, "clip", notify);
  expect(target.insert).toHaveBeenCalledExactlyOnceWith("hello");
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "inserted" })));
});

it("counts RPC time against the startup budget and ignores a late acknowledgement", async () => {
  vi.useFakeTimers();
  const { service, target, ready, notify } = bindingFixture();
  const job = service.begin(performance.now() - 120);
  await vi.advanceTimersByTimeAsync(90);
  expect(target.cancel).toHaveBeenCalledOnce();
  ready("ready");
  await job.ready;
  service.finish(job.token, "clip", notify);
  expect(target.insert).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "copy", reason: "timeout" }));
});

it.each(["permission", "unsupported", "failed"])("preserves early helper status %s without writing stdin", async (reason) => {
  const { service, target, ready, notify } = bindingFixture();
  const job = service.begin();
  ready(reason);
  await job.ready;
  service.finish(job.token, "clip", notify);
  expect(target.cancel).toHaveBeenCalledOnce();
  expect(target.insert).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "copy", reason }));
});

it.each(["inserted", "focus-changed"])("uses dictionary output for %s but preserves raw library text", async (status) => {
  const { target, notify, done, library } = setup(status, {
    cleanup: false,
    replacements: [{ from: "こーでっくす", to: "Codex" }, { from: "OK", to: "unsafe\n" }],
  });
  const raw = "えっと、  こーでっくす OK";
  const text = "えっと、  Codex OK";
  done(raw);
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({
    status: status === "inserted" ? "inserted" : "copy", text, raw,
  })));
  expect(target.insert).toHaveBeenCalledExactlyOnceWith(text);
  expect(library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: raw });
});
