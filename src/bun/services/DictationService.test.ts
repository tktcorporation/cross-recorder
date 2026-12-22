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
  }, "linux");
  const notify = vi.fn();
  const { token } = service.begin();
  expect(open).toHaveBeenCalledOnce();
  const library = vi.fn();
  const copyToClipboard = vi.fn((_text: string) => false);
  if (recordingMs) vi.advanceTimersByTime(recordingMs);
  service.requestTranscriptionAndInsertion(token, "clip", notify, library, preferences, copyToClipboard);
  function done(text: string) {
    callbacks[0]?.({ status: "done", trackKind: "mic", text });
  }
  return { service, target, token, notify, done, callbacks, library, copyToClipboard };
}

afterEach(() => { vi.useRealTimers(); });

it("sends cleaned text only once and keeps the raw transcript", async () => {
  const { service, target, token, notify, done, callbacks, copyToClipboard } = setup();
  service.requestTranscriptionAndInsertion(token, "clip", notify);
  expect(callbacks).toHaveLength(1);
  done("えっと、 こんにちは");
  done("repeat");
  await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(target.insert).toHaveBeenCalledExactlyOnceWith("こんにちは");
  expect(copyToClipboard).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith({
    token, recordingId: "clip", text: "こんにちは", raw: "えっと、 こんにちは", status: "inserted",
  });
});

it.each(["discard", "replace", "discardCurrentSession"])("ignores late replies after %s", (action) => {
  const { service, target, token, notify, done, library, copyToClipboard } = setup();
  if (action === "replace") service.begin();
  else if (action === "discard") service.discard(token);
  else service.discardCurrentSession();
  done("stale");
  expect(library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: "stale" });
  expect(target.cancel).toHaveBeenCalledOnce();
  expect(target.insert).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  expect(copyToClipboard).not.toHaveBeenCalled();
  service.discardCurrentSession();
});

it.each(["tab\there", "submit\n", "escape\u001b", "separator\u2028"])("rejects controls before cleanup", (text) => {
  const { target, done, notify } = setup();
  done(text);
  expect(target.insert).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "copy", reason: "unsafe-text" }));
});

it.each([
  "focus-changed", "permission", "unsupported", "unsupported-role", "unsupported-enabled",
  "unsupported-focused", "unsupported-protected", "protection-unknown", "unsupported-write-access", "unsupported-caret",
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

it("allows a write started just before expiry to finish within its own timeout", async () => {
  vi.useFakeTimers();
  const { target, done, notify } = setup("inserted", undefined, 299_999);
  target.insert.mockImplementationOnce(() => new Promise<string>((resolve) => {
    setTimeout(() => resolve("inserted"), 4_999);
  }));
  done("hello");
  await vi.advanceTimersByTimeAsync(4_999);
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "inserted" }));
});

it("offers the raw transcript when cleanup removes all speech", () => {
  const { target, done, notify, copyToClipboard } = setup();
  done("えっと");
  expect(target.insert).not.toHaveBeenCalled();
  expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith("えっと");
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({
    status: "copy", text: "えっと", reason: "unsafe-text", copiedToClipboard: false,
  }));
});

it("expires the destination five minutes from start even while recognizing speech", () => {
  vi.useFakeTimers();
  const { target, notify, done, library, copyToClipboard } = setup("inserted", undefined, 290_000);
  vi.advanceTimersByTime(10_000);
  expect(target.cancel).toHaveBeenCalledOnce();
  done("全文");
  expect(target.insert).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "copy", text: "全文", reason: "expired" }));
  expect(library).toHaveBeenCalledWith(expect.objectContaining({ text: "全文" }));
  expect(copyToClipboard).not.toHaveBeenCalled();
});

it("does not reopen the clipboard window if the clock moves back after expiry", () => {
  vi.useFakeTimers();
  const { done, copyToClipboard } = setup("inserted", undefined, 300_000);
  vi.setSystemTime(Date.now() - 60_000);
  done("hello");
  expect(copyToClipboard).not.toHaveBeenCalled();
});

it("copies the finished formatted transcript once after insertion fails", async () => {
  const { done, notify, copyToClipboard } = setup("focus-changed");
  copyToClipboard.mockReturnValueOnce(true);
  done("えっと、 こんにちは");
  done("duplicate");
  await vi.waitFor(() => expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status: "copy", text: "こんにちは", reason: "focus-changed", copiedToClipboard: true,
  })));
  expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith("こんにちは");
});

it("keeps the manual option when the native clipboard rejects the write", async () => {
  const { done, notify, copyToClipboard } = setup("permission");
  copyToClipboard.mockImplementationOnce(() => { throw new Error("clipboard unavailable"); });
  done("hello");
  await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(notify.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ status: "copy", text: "hello" }));
  expect(notify.mock.calls[0]?.[0]).toHaveProperty("copiedToClipboard", false);
});

it("does not copy an empty or failed transcription", () => {
  const first = setup("permission");
  first.done("  ");
  expect(first.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error" }));
  expect(first.copyToClipboard).not.toHaveBeenCalled();
  const second = setup("permission");
  second.callbacks[0]?.({ status: "error", error: "recognition failed" });
  expect(second.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error" }));
  expect(second.copyToClipboard).not.toHaveBeenCalled();
});

it("never copies a late insertion reply after cancellation", async () => {
  const { service, target, token, notify, done, copyToClipboard } = setup();
  let rejectTarget!: (status: string) => void;
  target.insert.mockImplementationOnce(() => new Promise<string>((resolve) => { rejectTarget = resolve; }));
  done("hello");
  expect(target.insert).toHaveBeenCalledOnce();
  service.discard(token);
  rejectTarget("focus-changed");
  await Promise.resolve();
  expect(notify).not.toHaveBeenCalled();
  expect(copyToClipboard).not.toHaveBeenCalled();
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
    bindingStatus: new Promise<string>((resolve) => { ready = resolve; }),
    insert: vi.fn(async (_text: string) => "inserted"),
    cancel: vi.fn(),
  };
  const open = vi.fn(() => target);
  const notify = vi.fn();
  const service = new DictationService(open, (_id, _kind, onResult) => {
    onResult({ status: "done", trackKind: "mic", text: "hello" });
    return { status: "transcribing" };
  }, "linux");
  return { service, target, ready, notify, open };
}

it("does not open a target after a delayed shortcut RPC", async () => {
  const { service, open, notify } = bindingFixture();
  const job = service.begin(performance.now() - 300);
  await job.startupSettled;
  service.requestTranscriptionAndInsertion(job.token, "clip", notify);
  expect(open).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "copy", reason: "timeout" }));
});

it.each(["unsupported-focus", "unsupported-role", "unsupported-enabled", "unsupported-focused",
  "unsupported-protected", "protection-unknown", "unsupported-write-access", "unsupported-caret"])(
  "reports %s without giving the helper the transcript",
  async (reason) => {
    const { service, target, ready, notify } = bindingFixture();
    const job = service.begin();
    ready(reason);
    await job.startupSettled;
    service.requestTranscriptionAndInsertion(job.token, "clip", notify);
    expect(target.cancel).toHaveBeenCalledOnce();
    expect(target.insert).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason }));
  },
);

it("treats unknown handshake output as a timeout and omits unattempted clipboard status", async () => {
  const { service, target, ready, notify } = bindingFixture();
  const job = service.begin();
  ready("unknown-helper-status");
  await job.startupSettled;
  expect(service.requestTranscriptionAndInsertion(job.token, "clip", notify)).toBe(true);
  expect(target.insert).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledExactlyOnceWith({
    token: job.token, recordingId: "clip", status: "copy", reason: "timeout", text: "hello", raw: "hello",
  });
});

it.each(["unknown-helper-status", "paste-sent", "pasteboard-changed", "pasteboard-unavailable"])("rejects %s from the Linux insertion helper", async (status) => {
  const { done, notify } = setup(status);
  done("hello");
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ status: "copy", reason: "failed" }),
  ));
});

it("allows only a helper which acknowledged binding before transcription", async () => {
  const { service, target, ready, notify } = bindingFixture();
  const job = service.begin();
  service.requestTranscriptionAndInsertion(job.token, "clip", notify);
  expect(target.insert).not.toHaveBeenCalled();
  ready("ready");
  await job.startupSettled;
  service.requestTranscriptionAndInsertion(job.token, "clip", notify);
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
  await job.startupSettled;
  service.requestTranscriptionAndInsertion(job.token, "clip", notify);
  expect(target.insert).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "copy", reason: "timeout" }));
});

it.each(["focus-changed", "permission", "unsupported", "failed"])("preserves early helper status %s without writing stdin", async (reason) => {
  const { service, target, ready, notify } = bindingFixture();
  const job = service.begin();
  ready(reason);
  await job.startupSettled;
  service.requestTranscriptionAndInsertion(job.token, "clip", notify);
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

function macFixture(
  initialFocus: string | null = null,
  shortcutDelay = 350,
  prepare?: (signal: AbortSignal) => Promise<string | undefined>,
  retainForPasteLast = false,
) {
  vi.useFakeTimers();
  let focus = initialFocus;
  let acknowledge!: (status: string) => void;
  let recognize!: (result: TranscriptionResult) => void;
  const insert = vi.fn(async (_field: string | null, _text: string) => "inserted");
  const cancel = vi.fn();
  const open = vi.fn(() => {
    const field = focus;
    return {
      bindingStatus: new Promise<string>((resolve) => { acknowledge = resolve; }),
      insert: (text: string) => insert(field, text),
      cancel,
    };
  });
  const service = new DictationService(open, (_id, _kind, onResult) => {
    recognize = onResult;
    return { status: "transcribing" };
  }, "darwin", prepare);
  const notify = vi.fn();
  const copy = vi.fn(() => true);
  const library = vi.fn();
  const job = service.begin(performance.now() - shortcutDelay, retainForPasteLast);
  expect(open).not.toHaveBeenCalled();
  expect(service.requestTranscriptionAndInsertion(job.token, "clip", notify, library, undefined, copy)).toBe(true);
  expect(open).not.toHaveBeenCalled();
  return {
    service, open, notify, cancel, insert, copy, library, startupSettled: job.startupSettled,
    focus: (field: string) => { focus = field; },
    done: (text = "hello") => recognize({ status: "done", trackKind: "mic", text }),
    ready: (status = "ready") => acknowledge(status),
    discard: () => service.discard(job.token),
  };
}

it("prepares accessibility without waiting for it or binding the initial Mac app", async () => {
  const output = Promise.withResolvers<string>();
  const prepare = vi.fn((_signal: AbortSignal) => output.promise);
  const mac = macFixture("A", 0, prepare);
  await mac.startupSettled;
  expect(prepare).toHaveBeenCalledOnce();
  expect(mac.open).not.toHaveBeenCalled();
  output.resolve("1234\n");
  await vi.advanceTimersByTimeAsync(0);
  mac.focus("B");
  mac.done();
  expect(mac.open).toHaveBeenCalledExactlyOnceWith(1234);
  await vi.advanceTimersByTimeAsync(2_400);
  expect(mac.insert).not.toHaveBeenCalled();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("B", "hello");
  expect(mac.copy).not.toHaveBeenCalled();
});

it.each(["0\n", "-1\n", "123\n456\n", "2147483648\n", undefined, "rejected"])(
  "binds normally when Mac accessibility preparation returns %s",
  async (output) => {
    const mac = macFixture("A", 0, async () => {
      if (output === "rejected") throw new Error("Unavailable");
      return output;
    });
    await vi.advanceTimersByTimeAsync(0);
    mac.done();
    expect(mac.open).toHaveBeenCalledExactlyOnceWith(undefined);
    mac.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", "hello");
  },
);

it("does not reuse an accessibility request from a previous Mac dictation", async () => {
  vi.useFakeTimers();
  const prepare = vi.fn(async (): Promise<string | undefined> => undefined).mockResolvedValueOnce("1234\n");
  const open = vi.fn(() => null);
  const service = new DictationService(open, () => ({
    status: "done", trackKind: "mic", text: "hello",
  }), "darwin", prepare);
  service.begin();
  await vi.advanceTimersByTimeAsync(0);
  const next = service.begin();
  await vi.advanceTimersByTimeAsync(0);
  service.requestTranscriptionAndInsertion(next.token, "clip", vi.fn());
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenCalledExactlyOnceWith(undefined);
});

it.each(["discard", "bind"])("stops pending accessibility preparation on %s", async (action) => {
  const output = Promise.withResolvers<string>();
  const prepare = vi.fn((_signal: AbortSignal) => output.promise);
  const mac = macFixture("A", 0, prepare);
  await mac.startupSettled;
  const signal = prepare.mock.calls[0]?.[0];
  expect(signal?.aborted).toBe(false);
  if (action === "discard") mac.discard();
  else mac.done();
  expect(signal?.aborted).toBe(true);
  output.resolve("1234\n");
  await vi.advanceTimersByTimeAsync(0);
  if (action === "discard") expect(mac.open).not.toHaveBeenCalled();
  else expect(mac.open).toHaveBeenCalledExactlyOnceWith(undefined);
  mac.discard();
});

it.each(["A", null])("macOS ignores startup focus %s and waits for field B when recognition finishes", async (initial) => {
  const mac = macFixture(initial);
  vi.advanceTimersByTime(15_000);
  mac.focus("B");
  mac.done();
  mac.done("duplicate");
  expect(mac.open).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(350);
  expect(mac.insert).not.toHaveBeenCalled();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("B", "hello");
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "inserted" }));
  expect(mac.copy).not.toHaveBeenCalled();
});

it.each(["expired", "unsafe", "cancelled"])("macOS never looks up a field for %s speech", (reason) => {
  const mac = macFixture(null, reason === "expired" ? 300_001 : 0);
  if (reason === "cancelled") mac.discard();
  mac.done(reason === "unsafe" ? "line\nbreak" : "hello");
  expect(mac.open).not.toHaveBeenCalled();
});

it.each([["hello", "expired"], ["line\nbreak", "unsafe-text"]])(
  "macOS keeps the clipboard intact when recognition finishes after expiry (%s)",
  (raw, reason) => {
    const mac = macFixture("A", 0);
    vi.setSystemTime(Date.now() + 300_000);
    mac.done(raw);
    expect(mac.open).not.toHaveBeenCalled();
    expect(mac.copy).not.toHaveBeenCalled();
    expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason, raw }));
    expect(mac.notify.mock.calls[0]?.[0]).not.toHaveProperty("copiedToClipboard");
    expect(mac.library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: raw });
  },
);

it("macOS lets an in-time write finish without starting a late clipboard fallback", async () => {
  const mac = macFixture("A", 299_900);
  const pending = Promise.withResolvers<string>();
  mac.insert.mockReturnValueOnce(pending.promise);
  mac.done();
  mac.ready();
  await vi.advanceTimersByTimeAsync(100);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", "hello");
  expect(mac.cancel).not.toHaveBeenCalled();
  pending.resolve("focus-changed");
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.copy).not.toHaveBeenCalled();
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status: "copy", text: "hello", reason: "focus-changed",
  }));
});

it.each(["discard", "timeout", "expired"])("macOS ignores a late focus acknowledgement after %s", async (reason) => {
  const mac = macFixture("B", reason === "expired" ? 299_900 : 0);
  mac.done();
  if (reason === "discard") mac.discard();
  await vi.advanceTimersByTimeAsync(3_001);
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.cancel).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  expect(mac.insert).not.toHaveBeenCalled();
  expect(mac.copy).not.toHaveBeenCalled();
  if (reason === "discard") {
    expect(mac.notify).not.toHaveBeenCalled();
  } else {
    expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "copy", reason: reason === "expired" ? "expired" : "bind-timeout",
    }));
    expect(mac.notify.mock.calls[0]?.[0]).not.toHaveProperty("copiedToClipboard");
    expect(mac.library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: "hello" });
  }
});

it.each([
  "focus-busy", "focus-window-busy", "focus-app-busy",
  "focus-unavailable", "focus-access", "focus-changed", "permission", "unsupported-focus",
  "unsupported-protected", "protection-unknown",
])("macOS copies formatted text once without inserting on %s during lookup", async (status) => {
  const mac = macFixture("B");
  const raw = "えっと、  明日の予定を確認。";
  const text = "明日の予定を確認。";
  mac.done(raw);
  mac.ready(status);
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).not.toHaveBeenCalled();
  expect(mac.cancel).toHaveBeenCalledOnce();
  expect(mac.copy).toHaveBeenCalledExactlyOnceWith(text);
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status: "copy", reason: status, text, raw, copiedToClipboard: true,
  }));
});

it.each([
  ["pasteboard-changed", "pasteboard-changed"],
  ["failed", "bind-failed"],
  ["unknown", "bind-timeout"],
  ["pasteboard-changed", "expired"],
  ["failed", "expired"],
  ["ready", "expired"],
])("macOS preserves the clipboard on lookup response %s reported as %s", async (status, reason) => {
  const mac = macFixture("B");
  const raw = "えっと、 こんにちは";
  mac.done(raw);
  await vi.advanceTimersByTimeAsync(500);
  if (reason === "expired") vi.setSystemTime(Date.now() + 300_000);
  mac.ready(status);
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.cancel).toHaveBeenCalledOnce();
  expect(mac.insert).not.toHaveBeenCalled();
  expect(mac.copy).not.toHaveBeenCalled();
  expect(mac.library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: raw });
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status: "copy", reason, text: "こんにちは", raw,
  }));
  expect(mac.notify.mock.calls[0]?.[0]).not.toHaveProperty("copiedToClipboard");
});

it("macOS accepts paste-sent only after a write and does not copy or insert again", async () => {
  const mac = macFixture("B");
  mac.insert.mockResolvedValueOnce("paste-sent");
  mac.done("えっと、 こんにちは");
  mac.ready();
  await vi.advanceTimersByTimeAsync(5_001);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("B", "こんにちは");
  expect(mac.copy).not.toHaveBeenCalled();
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status: "paste-sent", text: "こんにちは", raw: "えっと、 こんにちは",
  }));
  expect(mac.notify.mock.calls[0]?.[0]).not.toHaveProperty("copiedToClipboard");
});

it.each(["pasteboard-changed", "pasteboard-unavailable", "failed"])(
  "macOS preserves the clipboard and Library transcript on %s",
  async (reason) => {
    const mac = macFixture("B");
    mac.insert.mockResolvedValueOnce(reason);
    const raw = "えっと、 こんにちは";
    mac.done(raw);
    mac.ready();
    await vi.advanceTimersByTimeAsync(5_001);
    expect(mac.insert).toHaveBeenCalledExactlyOnceWith("B", "こんにちは");
    expect(mac.library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: raw });
    expect(mac.copy).not.toHaveBeenCalled();
    expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "copy", reason, text: "こんにちは", raw,
    }));
    expect(mac.notify.mock.calls[0]?.[0]).not.toHaveProperty("copiedToClipboard");
  },
);

it("macOS still copies once for a known field rejection before pasting", async () => {
  const mac = macFixture("B");
  mac.insert.mockResolvedValueOnce("focus-changed");
  mac.done();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.copy).toHaveBeenCalledExactlyOnceWith("hello");
});

it("rejects paste-sent during the Mac focus handshake", async () => {
  const mac = macFixture("B");
  mac.done();
  mac.ready("paste-sent");
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).not.toHaveBeenCalled();
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason: "bind-timeout" }));
});

it.each(["discard", "timeout"])("allows Mac pasteboard cleanup after %s and ignores a late paste-sent", async (action) => {
  const mac = macFixture("B");
  const pending = Promise.withResolvers<string>();
  mac.insert.mockReturnValueOnce(pending.promise);
  mac.done();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  if (action === "discard") mac.discard();
  else await vi.advanceTimersByTimeAsync(5_001);
  expect(mac.cancel).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  pending.resolve("paste-sent");
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledOnce();
  expect(mac.copy).not.toHaveBeenCalled();
  if (action === "discard") expect(mac.notify).not.toHaveBeenCalled();
  else expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason: "timeout" }));
});

it.each(["off", "revoked"])("finishes the original Mac insertion without retaining speech when Paste Last is %s", async (mode) => {
  const mac = macFixture("A", 0, undefined, mode === "revoked");
  mac.done();
  if (mode === "revoked") mac.service.revokePasteLast();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", "hello");
  expect(mac.library).toHaveBeenCalledOnce();
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "inserted" }));
  mac.service.pasteLast();
  expect(mac.open).toHaveBeenCalledOnce();
});

it.each(["unsupported-role", "timeout"])("retries once in a fresh Mac target after %s without repeating recognition or feedback", async (failure) => {
  const mac = macFixture("A", 0, undefined, true);
  mac.service.pasteLast();
  expect(mac.open).not.toHaveBeenCalled();
  mac.done("えっと、 こんにちは");
  if (failure === "timeout") await vi.advanceTimersByTimeAsync(3_000);
  else {
    mac.ready(failure);
    await vi.advanceTimersByTimeAsync(0);
    expect(mac.copy).toHaveBeenCalledExactlyOnceWith("こんにちは");
  }
  mac.focus("B");
  mac.service.pasteLast();
  mac.service.pasteLast();
  expect(mac.open).toHaveBeenCalledTimes(2);
  expect(mac.open).toHaveBeenLastCalledWith(undefined, true);
  expect(mac.insert).not.toHaveBeenCalled();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("B", "こんにちは");
  expect(mac.library).toHaveBeenCalledOnce();
  expect(mac.notify).toHaveBeenCalledOnce();
  expect(mac.copy).toHaveBeenCalledTimes(failure === "timeout" ? 0 : 1);
});

it.each(["unsafe", "empty", "expired", "discarded", "deleted"])("excludes %s speech from Paste Last", async (reason) => {
  const mac = macFixture("A", reason === "expired" ? 300_000 : 0, undefined, true);
  if (reason === "discarded") mac.discard();
  if (reason === "deleted") mac.service.forgetRecording("clip");
  mac.done(reason === "unsafe" ? "hi\n" : reason === "empty" ? "えっと" : "hi");
  mac.service.pasteLast();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.open).not.toHaveBeenCalled();
});

it.each(["disable", "delete", "discard", "replace", "expire", "timeout", "protected"])("revokes a Mac paste during binding on %s", async (reason) => {
  const mac = macFixture("A", 0, undefined, true);
  mac.done();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  if (reason === "expire") vi.advanceTimersByTime(299_999);
  mac.service.pasteLast();
  if (reason === "disable") mac.service.revokePasteLast();
  if (reason === "delete") mac.service.forgetRecording("clip");
  if (reason === "discard") mac.discard();
  if (reason === "replace") mac.service.begin();
  if (reason === "expire") await vi.advanceTimersByTimeAsync(1);
  if (reason === "timeout") await vi.advanceTimersByTimeAsync(3_000);
  mac.ready(reason === "protected" ? "unsupported-protected" : "ready");
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.cancel).toHaveBeenLastCalledWith("SIGKILL");
  expect(mac.insert).toHaveBeenCalledOnce();
  expect(mac.copy).not.toHaveBeenCalled();
  if (reason !== "timeout" && reason !== "protected") mac.service.pasteLast();
  expect(mac.open).toHaveBeenCalledTimes(2);
});
