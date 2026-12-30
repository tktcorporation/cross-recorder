import { afterEach, assert, expect, it, vi } from "vitest";
import type { DictationPreferences } from "../../shared/dictationPreferences.js";
import type { TranscriptionResult } from "../../shared/types.js";
import { DictationService, insertionResult } from "./DictationService.js";
import { selectFillers } from "./LocalFillers.js";

vi.mock("./LocalFillers.js", () => ({ selectFillers: vi.fn(async () => []) }));
const select = vi.mocked(selectFillers);

function setup(status = "inserted", preferences?: DictationPreferences, recordingMs = 0) {
  const target = { insert: vi.fn(async (_text: string) => status), cancel: vi.fn() };
  const open = vi.fn(() => target);
  const callbacks: Array<(result: TranscriptionResult) => void> = [];
  const service = new DictationService(open, (_id, _kind, notify, options) => {
    expect(options?.allowNativeFallback).toBe(false);
    options?.onLanguage?.("en-US");
    callbacks.push(notify);
    return { status: "transcribing" };
  }, "linux");
  const notify = vi.fn();
  const { token } = service.begin();
  expect(open).not.toHaveBeenCalled();
  const library = vi.fn();
  const copyToClipboard = vi.fn((_text: string) => false);
  if (recordingMs) vi.advanceTimersByTime(recordingMs);
  service.requestTranscriptionAndInsertion(token, "clip", notify, library, preferences, copyToClipboard);
  function done(text: string) {
    callbacks[0]?.({ status: "done", trackKind: "mic", text });
  }
  return { service, open, target, token, notify, done, callbacks, library, copyToClipboard };
}

afterEach(() => {
  select.mockReset();
  vi.useRealTimers();
});

it.for(["late save", "timeout", "sleep", "replacement", "cancel", "error", "complete"])(
  "revokes the original terms getter on %s", async (outcome, context) => {
    const native = await import("./NativeTranscription.js");
    const capture = vi.spyOn(native, "captureWindowTerms").mockResolvedValue(["SyntheticTerm"]);
    context.onTestFinished(() => capture.mockRestore());
    vi.useFakeTimers();
    let finish: (update: TranscriptionResult) => void = () => { throw new Error("Missing recognition"); };
    const service = new DictationService(() => null, (_id, _kind, publish) => {
      finish = publish;
      return { status: "transcribing" };
    }, "darwin");
    const { token } = service.begin();
    service.collectTerms(token, "clip", "ja");
    await Promise.resolve();
    const terms = service.terms;
    expect(terms?.get()).toEqual(["SyntheticTerm"]);
    terms?.stop();
    if (outcome === "late save") vi.advanceTimersByTime(30_000);
    service.requestTranscriptionAndInsertion(token, "clip", vi.fn());
    if (outcome === "timeout") vi.advanceTimersByTime(120_000);
    if (outcome === "sleep") vi.setSystemTime(Date.now() + 120_000);
    if (outcome === "replacement") service.begin();
    if (outcome === "cancel") service.discard(token);
    if (outcome === "error") finish({ status: "error" });
    if (outcome === "complete") finish({ status: "done", text: "hello" });
    expect(terms?.get()).toBeUndefined();
    expect(terms?.signal.aborted).toBe(true);
    service.discardCurrentSession();
  },
);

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
  expect(target.cancel).not.toHaveBeenCalled();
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

it("allows an in-flight write to finish within its own timeout", async () => {
  vi.useFakeTimers();
  const { target, done, notify } = setup("inserted", undefined, 600_000);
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
  expect(target.cancel).not.toHaveBeenCalled();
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

it.each(["unsupported-focus", "unsupported-role", "unsupported-enabled", "unsupported-focused",
  "unsupported-protected", "protection-unknown", "unsupported-write-access", "unsupported-caret"])(
  "reports %s without giving the helper the transcript",
  async (reason) => {
    const { service, target, ready, notify } = bindingFixture();
    const job = service.begin();
    service.requestTranscriptionAndInsertion(job.token, "clip", notify);
    ready(reason);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
    expect(target.cancel).toHaveBeenCalledOnce();
    expect(target.insert).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason }));
  },
);

it("treats unknown handshake output as a timeout and omits unattempted clipboard status", async () => {
  const { service, target, ready, notify } = bindingFixture();
  const job = service.begin();
  expect(service.requestTranscriptionAndInsertion(job.token, "clip", notify)).toBe(true);
  ready("unknown-helper-status");
  await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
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

it("counts the binding budget from recognition, not the keypress", async () => {
  vi.useFakeTimers();
  const { service, target, ready, notify, open } = bindingFixture();
  const job = service.begin(performance.now() - 500);
  await job.startupSettled;
  expect(open).not.toHaveBeenCalled();
  service.requestTranscriptionAndInsertion(job.token, "clip", notify);
  await vi.advanceTimersByTimeAsync(190);
  expect(target.insert).not.toHaveBeenCalled();
  expect(target.cancel).not.toHaveBeenCalled();
  ready("ready");
  await vi.advanceTimersByTimeAsync(0);
  expect(target.insert).toHaveBeenCalledExactlyOnceWith("hello");
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ status: "inserted" }));
});

it.each(["focus-changed", "permission", "unsupported", "failed"])("preserves early helper status %s without writing stdin", async (reason) => {
  const { service, target, ready, notify } = bindingFixture();
  const job = service.begin();
  service.requestTranscriptionAndInsertion(job.token, "clip", notify);
  ready(reason);
  await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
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

function deliveryFixture(
  platform: NodeJS.Platform,
  initialFocus: string | null,
  retainForPasteLast = false,
  recordingMs = 0,
  preferences?: DictationPreferences,
  language: string | null = "ja",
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
  const service = new DictationService(open, (_id, _kind, onResult, options) => {
    if (language !== null) options?.onLanguage?.(language);
    recognize = onResult;
    return { status: "transcribing" };
  }, platform);
  const notify = vi.fn();
  const copy = vi.fn(() => true);
  const library = vi.fn();
  const job = service.begin(performance.now(), retainForPasteLast);
  vi.advanceTimersByTime(recordingMs);
  expect(open).not.toHaveBeenCalled();
  expect(service.requestTranscriptionAndInsertion(job.token, "clip", notify, library, preferences, copy)).toBe(true);
  expect(open).not.toHaveBeenCalled();
  return {
    service, open, notify, cancel, insert, copy, library, recognize, token: job.token, startupSettled: job.startupSettled,
    focus: (field: string) => { focus = field; },
    done: (text = "hello") => recognize({ status: "done", trackKind: "mic", text }),
    ready: (status = "ready") => acknowledge(status),
    discard: () => service.discard(job.token),
  };
}

function macFixture(focus: string | null, retainForPasteLast = false, preferences?: DictationPreferences) {
  return deliveryFixture("darwin", focus, retainForPasteLast, 0, preferences);
}

const local: DictationPreferences = {
  cleanup: true, fillerModel: "apple", replacements: [{ from: "voice", to: "Voice" }],
};

it.each([
  ["pt-BR", "Quero um café."],
  ["de", "Treffen um acht Uhr."],
  ["", "Tenho um livro."],
  [null, "Morgen um sieben fahren wir los."],
] as const)("keeps ordinary words when recognition language is %s", async (language, raw) => {
  const mac = deliveryFixture("darwin", "A", false, 0, local, language);
  mac.done(raw + " voice");
  expect(select).not.toHaveBeenCalled();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", raw + " Voice");
});

it.each(["en", "en_GB", "JA-Jpan-JP"])("offers fillers for %s dictation", async (language) => {
  const mac = deliveryFixture("darwin", "A", false, 0, local, language);
  select.mockResolvedValueOnce([1]);
  mac.done("Um, voice");
  expect(select).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(0);
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", "Voice");
});

it.each([
  { preferences: undefined, raw: "Um,   hello !", text: "hello!" },
  { preferences: { cleanup: true, replacements: [] }, raw: "Um,  hello !", text: "hello!" },
  { preferences: { ...local, cleanup: false }, raw: "Um,  voice !", text: "Um,  Voice !" },
  { preferences: local, raw: "「えっと、」  voice !", text: "「えっと、」  Voice !" },
])("starts insertion synchronously without a model request for $raw", async ({ preferences, raw, text }) => {
  const mac = macFixture("A", false, preferences);
  mac.done(raw);
  expect(select).not.toHaveBeenCalled();
  expect(mac.open).toHaveBeenCalledOnce();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", text);
});

it.each(["apple", "ollama"] as const)("publishes raw speech before %s and binds once to the final field", async (fillerModel) => {
  const preferences = { ...local, fillerModel };
  const mac = macFixture("before", true, preferences);
  const pending = Promise.withResolvers<number[]>();
  select.mockReturnValueOnce(pending.promise);
  preferences.fillerModel = fillerModel === "apple" ? "ollama" : "apple";
  const raw = "Um,  voice   uh here !";
  const text = "Voice   uh here !";
  vi.advanceTimersByTime(119_999);
  mac.done(raw);
  mac.done("Um, duplicate");
  expect(mac.service.phase).toBe("preparing");
  expect(mac.library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: raw });
  expect(mac.library).toHaveBeenCalledBefore(select);
  expect(select).toHaveBeenCalledExactlyOnceWith(fillerModel, [
    expect.objectContaining({ id: 1, word: "Um" }), expect.objectContaining({ id: 2, word: "uh" }),
  ], expect.any(AbortSignal));
  await vi.advanceTimersByTimeAsync(3_999);
  mac.service.pasteLast();
  expect(mac.open).not.toHaveBeenCalled();
  expect(mac.copy).not.toHaveBeenCalled();
  expect(mac.notify).not.toHaveBeenCalled();
  mac.focus("after");
  pending.resolve([1]);
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.open).toHaveBeenCalledOnce();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("after", text);
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "inserted", text, raw }));
  mac.focus("retry");
  mac.service.pasteLast();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenLastCalledWith("retry", text);
  expect(select).toHaveBeenCalledOnce();
  expect(mac.library).toHaveBeenCalledOnce();
  expect(mac.notify).toHaveBeenCalledOnce();
  expect(mac.copy).not.toHaveBeenCalled();
});

it("leaves a replacement dictation's settings and insertion intact when a cancelled model replies", async () => {
  vi.useFakeTimers();
  const first = setup("inserted", { ...local, fillerModel: "ollama" });
  const pending = Promise.withResolvers<number[]>();
  select.mockReturnValueOnce(pending.promise);
  first.done("Um, old voice");
  const next = first.service.begin();
  const notify = vi.fn();
  first.service.requestTranscriptionAndInsertion(next.token, "next", notify);
  first.callbacks[1]?.({ status: "done", text: "Um,   new voice !" });
  pending.resolve([1]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(first.notify).not.toHaveBeenCalled();
  expect(first.copyToClipboard).not.toHaveBeenCalled();
  expect(select).toHaveBeenCalledOnce();
  expect(first.target.insert).toHaveBeenCalledExactlyOnceWith("new voice!");
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "inserted", token: next.token }));
});

it.each([
  ["permission", 2_999, true],
  ["permission", 3_000, false],
  ["pasteboard-changed", 0, false],
] as const)("respects %s after %s ms of focus lookup following model selection", async (reason, elapsed, copy) => {
  const mac = macFixture("A", false, local);
  select.mockResolvedValueOnce([1]);
  mac.done("Um, voice");
  await vi.advanceTimersByTimeAsync(0);
  vi.setSystemTime(Date.now() + elapsed);
  mac.ready(reason);
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).not.toHaveBeenCalled();
  if (copy) expect(mac.copy).toHaveBeenCalledExactlyOnceWith("Voice");
  else expect(mac.copy).not.toHaveBeenCalled();
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status: "copy", reason, raw: "Um, voice", text: "Voice",
  }));
});

it("omits speech and error details from model and delivery diagnostics", async ({ onTestFinished }) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  const mac = macFixture("A", false, local);
  const raw = "Um, private snippet";
  select.mockRejectedValueOnce(new Error(raw));
  mac.library.mockImplementationOnce(() => { throw new Error(raw); });
  mac.notify.mockImplementationOnce(() => { throw new Error(raw); });
  mac.done(raw);
  await vi.advanceTimersByTimeAsync(0);
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", raw);
  expect(log.mock.calls).toEqual([["[Dictation] Library delivery failed"], ["[Dictation] Result delivery failed"]]);
});

it.for(["rejection", "invalid IDs", "no selection", "timeout", "sleep", "clock rollback"])(
  "keeps speech and dictionary edits only on %s, even if a late selection arrives", async (outcome, context) => {
    const mac = macFixture("A", true, local);
    const pending = Promise.withResolvers<number[]>();
    select.mockReturnValueOnce(pending.promise);
    const raw = "Um,   voice !";
    const text = "Um,   Voice !";
    mac.done(raw);
    const signal = select.mock.calls[0]?.[2];
    expect(signal?.aborted).toBe(false);
    if (outcome === "timeout") {
      await vi.advanceTimersByTimeAsync(3_999);
      expect(mac.open).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
    }
    if (outcome === "sleep") vi.setSystemTime(Date.now() + 4_000);
    if (outcome === "clock rollback") {
      vi.setSystemTime(Date.now() - 10_000);
      const clock = vi.spyOn(performance, "now").mockReturnValue(4_000);
      context.onTestFinished(() => clock.mockRestore());
    }
    if (outcome === "rejection") pending.reject(new Error("private snippet"));
    else if (outcome === "invalid IDs") pending.resolve([1, 99]);
    else if (outcome === "no selection") pending.resolve([]);
    else pending.resolve([1]);
    await vi.advanceTimersByTimeAsync(0);
    if (["timeout", "sleep", "clock rollback"].includes(outcome)) expect(signal?.aborted).toBe(true);
    expect(mac.open).toHaveBeenCalledOnce();
    expect(mac.copy).not.toHaveBeenCalled();
    mac.ready("permission");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mac.insert).not.toHaveBeenCalled();
    expect(mac.copy).toHaveBeenCalledExactlyOnceWith(text);
    expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "copy", text, raw, reason: "permission", copiedToClipboard: true,
    }));
  },
);

it.each(["cancel", "shutdown", "delete", "clear", "replace", "expired"])(
  "aborts pending filler selection and prevents writes on %s", async (action) => {
    const mac = macFixture("A", true, local);
    const pending = Promise.withResolvers<number[]>();
    select.mockReturnValueOnce(pending.promise);
    const raw = "Um, voice";
    mac.done(raw);
    const delivered = vi.fn();
    void mac.service.waitForDelivery(mac.token).then(delivered);
    const signal = select.mock.calls[0]?.[2];
    if (action === "cancel") mac.discard();
    if (action === "shutdown") mac.service.discardCurrentSession();
    if (action === "delete") mac.service.forgetRecording("clip");
    if (action === "clear") mac.service.clearLast();
    if (action === "replace") mac.service.begin();
    if (action === "expired") vi.setSystemTime(Date.now() + 300_000);
    pending.resolve([1]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(signal?.aborted).toBe(true);
    expect(delivered).toHaveBeenCalledOnce();
    expect(mac.library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: raw });
    mac.service.pasteLast();
    expect(mac.open).not.toHaveBeenCalled();
    expect(mac.copy).not.toHaveBeenCalled();
    if (action === "expired") {
      expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        status: "copy", reason: "expired", raw, text: "Um, Voice",
      }));
    } else expect(mac.notify).not.toHaveBeenCalled();
    if (action === "replace") expect(mac.service.phase).toBe("recording");
    mac.service.discardCurrentSession();
  },
);

it("allows delivery without reuse when Paste Last is disabled during selection", async () => {
  const mac = macFixture("A", true, local);
  select.mockResolvedValueOnce([1]);
  mac.done("Um, voice");
  mac.service.revokePasteLast();
  await vi.advanceTimersByTimeAsync(0);
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", "Voice");
  expect(mac.service.canPasteLast()).toBe(false);
});

it.each(["unsafe", "incomplete", "error", "cancelled in Library", "late"])(
  "skips the local model for %s recognition", async (reason) => {
    const mac = macFixture("A", true, local);
    if (reason === "cancelled in Library") mac.library.mockImplementationOnce(mac.discard);
    if (reason === "late") vi.setSystemTime(Date.now() + 120_000);
    const raw = reason === "unsafe" ? "Um, voice\n" : "Um, voice";
    mac.recognize({
      status: reason === "error" ? "error" : "done", text: raw, incomplete: reason === "incomplete" ? true : undefined,
    });
    expect(mac.library).toHaveBeenCalledOnce();
    expect(mac.open).not.toHaveBeenCalled();
    if (reason === "late") {
      mac.service.pasteLast();
      mac.ready();
      await vi.advanceTimersByTimeAsync(0);
      expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", "Um, Voice");
      expect(mac.copy).not.toHaveBeenCalled();
    }
    expect(select).not.toHaveBeenCalled();
  },
);

it.each(["on time", "timed out", "overdue", "superseded"])("keeps partial dictation in Library only (%s)", (timing) => {
  const mac = macFixture("field", true);
  if (timing === "timed out") vi.advanceTimersByTime(120_000);
  if (timing === "overdue") vi.setSystemTime(Date.now() + 120_000);
  if (timing === "superseded") mac.service.begin();
  const partial: TranscriptionResult = {
    status: "done", trackKind: "mic", incomplete: true, text: "えっと、冒頭[00:10–00:30 未認識]末尾",
  };
  mac.recognize(partial);
  mac.recognize({ status: "done", trackKind: "mic", text: "duplicate" });
  mac.service.pasteLast();
  expect(mac.library).toHaveBeenCalledExactlyOnceWith(partial);
  if (timing === "superseded") expect(mac.notify).not.toHaveBeenCalled();
  else expect(mac.notify).toHaveBeenCalledExactlyOnceWith({
    token: mac.token, recordingId: "clip", status: "error", text: "",
    reason: timing === "on time" ? "incomplete" : "timeout",
  });
  expect(mac.open).not.toHaveBeenCalled();
  expect(mac.insert).not.toHaveBeenCalled();
  expect(mac.copy).not.toHaveBeenCalled();
  mac.service.discardCurrentSession();
});

it.each(["inserted", "fallback", "discard", "timeout"])("releases maintenance after Mac delivery (%s)", async (outcome) => {
  const mac = macFixture("field");
  const maintenance = vi.fn();
  mac.library.mockImplementation(() => {
    void mac.service.waitForDelivery(mac.token).then(maintenance);
  });
  mac.done();
  await Promise.resolve();
  expect(mac.library).toHaveBeenCalledOnce();
  expect(maintenance).not.toHaveBeenCalled();
  if (outcome === "discard") mac.discard();
  else if (outcome === "timeout") await vi.advanceTimersByTimeAsync(3_001);
  else if (outcome === "fallback") mac.ready("unsupported-focus");
  else {
    let finish!: (status: string) => void;
    mac.insert.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    mac.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(mac.insert).toHaveBeenCalledOnce();
    expect(maintenance).not.toHaveBeenCalled();
    finish("inserted");
  }
  await vi.advanceTimersByTimeAsync(0);
  expect(maintenance).toHaveBeenCalledOnce();
  expect(mac.cancel).toHaveBeenCalledBefore(maintenance);
  if (outcome === "fallback") expect(mac.copy).toHaveBeenCalledBefore(maintenance);
});

it("does not hold late maintenance behind a replacement dictation", async () => {
  const mac = macFixture("field");
  mac.service.begin();
  mac.done();
  await mac.service.waitForDelivery(mac.token);
  mac.service.discardCurrentSession();
});

for (const platform of ["darwin", "win32", "linux"] as const) {
  it.each(["ready", "unsupported-focus"])(`${platform} delivers only at completion after a long recording (%s)`, async (status) => {
    const job = deliveryFixture(platform, "original field", false, 600_000);
    await job.startupSettled;
    job.focus("intermediate field");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(job.open).not.toHaveBeenCalled();
    expect(job.insert).not.toHaveBeenCalled();
    expect(job.copy).not.toHaveBeenCalled();
    job.focus("final field");
    job.done("冒頭から最後まで");
    expect(job.open).toHaveBeenCalledOnce();
    expect(job.copy).not.toHaveBeenCalled();
    expect(job.insert).not.toHaveBeenCalled();
    job.ready(status);
    await vi.advanceTimersByTimeAsync(0);
    expect(job.library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: "冒頭から最後まで" });
    if (status === "ready") {
      expect(job.insert).toHaveBeenCalledExactlyOnceWith("final field", "冒頭から最後まで");
      expect(job.copy).not.toHaveBeenCalled();
    } else {
      expect(job.insert).not.toHaveBeenCalled();
      expect(job.copy).toHaveBeenCalledExactlyOnceWith("冒頭から最後まで");
    }
  });
}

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

it.each(["unsafe", "cancelled"])("macOS never looks up a field for %s speech", (reason) => {
  const mac = macFixture(null);
  if (reason === "cancelled") mac.discard();
  mac.done(reason === "unsafe" ? "line\nbreak" : "hello");
  expect(mac.open).not.toHaveBeenCalled();
});

it.each(["discard", "timeout"])("macOS ignores a late focus acknowledgement after %s", async (reason) => {
  const mac = macFixture("B");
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
      status: "copy", reason: "bind-timeout",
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
  ["failed", "bind-failed"],
  ["unknown", "bind-timeout"],
  ["paste-sent", "bind-timeout"],
  ["pasteboard-changed", "pasteboard-changed"],
  ["pasteboard-unavailable", "pasteboard-unavailable"],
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

it.each([
  [2_999, "permission", "permission", true],
  [3_000, "permission", "permission", false],
  [3_001, "ready", "bind-timeout", false],
] as const)("checks %s ms of sleep before acting on lookup %s", async (elapsed, status, reason, copied) => {
  const mac = macFixture("A");
  mac.done();
  vi.setSystemTime(Date.now() + elapsed);
  mac.ready(status);
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).not.toHaveBeenCalled();
  expect(mac.copy).toHaveBeenCalledTimes(copied ? 1 : 0);
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason }));
  if (!copied) expect(mac.notify.mock.calls[0]?.[0]).not.toHaveProperty("copiedToClipboard");
  expect(mac.library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: "hello" });
});

it.each([340, 599])("Linux inserts as soon as the field is ready after %s ms", async (elapsed) => {
  const job = deliveryFixture("linux", "field");
  job.done();
  await vi.advanceTimersByTimeAsync(elapsed);
  expect(job.cancel).not.toHaveBeenCalled();
  expect(job.insert).not.toHaveBeenCalled();
  expect(job.notify).not.toHaveBeenCalled();
  job.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(job.insert).toHaveBeenCalledExactlyOnceWith("field", "hello");
  expect(job.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "inserted" }));
  expect(job.copy).not.toHaveBeenCalled();
});

it.each([["linux", 600], ["win32", 200]] as const)("%s ignores an acknowledgement after its %s ms timer", async (platform, ms) => {
  const job = deliveryFixture(platform, "field");
  job.done();
  await vi.advanceTimersByTimeAsync(ms);
  expect(job.cancel).toHaveBeenCalledOnce();
  job.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(job.insert).not.toHaveBeenCalled();
  expect(job.copy).not.toHaveBeenCalled();
  expect(job.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason: "timeout" }));
});

it.each([
  [199, "permission", "permission", true],
  [200, "permission", "permission", false],
  [340, "focus-changed", "focus-changed", false],
  [340, "unknown", "timeout", false],
  [340, "failed", "failed", false],
  [600, "ready", "timeout", false],
] as const)("Linux checks %s ms of sleep before acting on lookup %s", async (elapsed, status, reason, copied) => {
  const job = deliveryFixture("linux", "field");
  job.done();
  vi.setSystemTime(Date.now() + elapsed);
  job.ready(status);
  await vi.advanceTimersByTimeAsync(0);
  expect(job.insert).not.toHaveBeenCalled();
  expect(job.copy).toHaveBeenCalledTimes(copied ? 1 : 0);
  expect(job.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason }));
  if (!copied) expect(job.notify.mock.calls[0]?.[0]).not.toHaveProperty("copiedToClipboard");
});

it.each(["permission", "ready"])("Linux counts startup sleep even if the clock rolls back before %s", async (status) => {
  const job = deliveryFixture("linux", "field");
  const open = job.open.getMockImplementation();
  assert.isDefined(open);
  job.open.mockImplementationOnce(() => {
    vi.setSystemTime(Date.now() + 150);
    return open();
  });
  job.insert.mockResolvedValueOnce("focus-changed");
  job.done();
  await vi.advanceTimersByTimeAsync(100);
  vi.setSystemTime(Date.now() - 150);
  job.ready(status);
  await vi.advanceTimersByTimeAsync(0);
  expect(job.insert).toHaveBeenCalledTimes(status === "ready" ? 1 : 0);
  expect(job.copy).not.toHaveBeenCalled();
  expect(job.notify.mock.calls[0]?.[0]).not.toHaveProperty("copiedToClipboard");
});

it("Linux ignores an immediately ready field if startup already exhausted the lookup budget", async () => {
  const job = deliveryFixture("linux", "field");
  const open = job.open.getMockImplementation();
  assert.isDefined(open);
  job.open.mockImplementationOnce(() => {
    vi.advanceTimersByTime(250);
    vi.setSystemTime(Date.now() + 400);
    return open();
  });
  job.done();
  vi.setSystemTime(Date.now() - 400);
  job.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(job.insert).not.toHaveBeenCalled();
  expect(job.copy).not.toHaveBeenCalled();
  expect(job.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason: "timeout" }));
});

it("Linux remembers an expired lookup even if the clock rolls back just before insertion", async () => {
  const job = deliveryFixture("linux", "field");
  job.done();
  await vi.advanceTimersByTimeAsync(250);
  vi.setSystemTime(Date.now() + 400);
  job.ready();
  // Wait for the lookup timer to be cleared, before the queued write runs.
  for (let i = 0; i < 10 && vi.getTimerCount(); i++) await Promise.resolve();
  expect(vi.getTimerCount()).toBe(0);
  vi.setSystemTime(Date.now() - 400);
  await vi.advanceTimersByTimeAsync(0);
  expect(job.insert).not.toHaveBeenCalled();
  expect(job.copy).not.toHaveBeenCalled();
  expect(job.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason: "timeout" }));
});

it("Linux keeps the clipboard intact if the clock rolls back during late rejection cleanup", async () => {
  const job = deliveryFixture("linux", "field");
  job.done();
  const start = Date.now();
  vi.setSystemTime(start + 340);
  job.cancel.mockImplementationOnce(() => vi.setSystemTime(start));
  job.ready("permission");
  await vi.advanceTimersByTimeAsync(0);
  expect(job.cancel).toHaveBeenCalledOnce();
  expect(job.copy).not.toHaveBeenCalled();
  expect(job.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason: "permission" }));
});

it.each([199, 200, 340])("Linux keeps original copy eligibility after the field becomes ready at %s ms", async (elapsed) => {
  const job = deliveryFixture("linux", "field");
  const pending = Promise.withResolvers<string>();
  job.insert.mockReturnValueOnce(pending.promise);
  job.done();
  vi.setSystemTime(Date.now() - 10_000);
  await vi.advanceTimersByTimeAsync(elapsed);
  job.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(job.insert).toHaveBeenCalledExactlyOnceWith("field", "hello");
  await vi.advanceTimersByTimeAsync(300);
  pending.resolve("focus-changed");
  await vi.advanceTimersByTimeAsync(0);
  expect(job.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason: "focus-changed" }));
  expect(job.copy).toHaveBeenCalledTimes(elapsed < 200 ? 1 : 0);
  if (elapsed >= 200) expect(job.notify.mock.calls[0]?.[0]).not.toHaveProperty("copiedToClipboard");
});

it("counts synchronous helper startup against the Linux lookup budget without a handshake", () => {
  vi.useFakeTimers();
  const job = setup();
  job.open.mockImplementationOnce(() => {
    vi.setSystemTime(Date.now() + 600);
    return job.target;
  });
  job.done("hello");
  expect(job.target.insert).not.toHaveBeenCalled();
  expect(job.copyToClipboard).not.toHaveBeenCalled();
  expect(job.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason: "timeout" }));
});

it("rechecks monotonic time after helper cleanup before copying", async () => {
  const mac = macFixture("A");
  mac.done();
  mac.cancel.mockImplementationOnce(() => vi.advanceTimersByTime(3_000));
  vi.setSystemTime(Date.now() - 10_000);
  mac.ready("permission");
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.copy).not.toHaveBeenCalled();
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: "permission" }));
});

it.each([4_999, 5_000, 300_000])("checks %s ms of sleep before copying after an insertion rejection", async (elapsed) => {
  const mac = macFixture("A");
  const pending = Promise.withResolvers<string>();
  mac.insert.mockReturnValueOnce(pending.promise);
  mac.done();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", "hello");
  vi.setSystemTime(Date.now() + elapsed);
  pending.resolve("focus-changed");
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.copy).toHaveBeenCalledTimes(elapsed < 5_000 ? 1 : 0);
  if (elapsed >= 5_000) expect(mac.notify.mock.calls[0]?.[0]).not.toHaveProperty("copiedToClipboard");
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status: "copy", text: "hello", reason: "focus-changed",
  }));
});

it("keeps the Fn release on one automatic insertion through delayed recognition", async () => {
  vi.useFakeTimers();
  const open = vi.fn(() => ({ insert: vi.fn(async () => "paste-sent"), cancel: vi.fn() }));
  const jobs: Array<(result: TranscriptionResult) => void> = [];
  const service = new DictationService(open, (_id, _kind, complete) => {
    jobs.push(complete);
    return { status: "transcribing" };
  }, "darwin");
  const notify = vi.fn();
  const run = (micros?: number) => {
    const { token } = service.begin(performance.now(), true);
    service.requestTranscriptionAndInsertion(token, "clip", notify, undefined, undefined, undefined, undefined, micros);
  };
  const result = { status: "done", trackKind: "mic", text: "hello" } as const;
  run(123);
  run(456);
  jobs[0]?.(result);
  expect(open).not.toHaveBeenCalled();
  jobs[1]?.(result);
  await vi.advanceTimersByTimeAsync(0);
  expect(open).toHaveBeenCalledExactlyOnceWith(undefined, 456);
  expect(notify.mock.calls[0]?.[0]).not.toHaveProperty("releaseMicros");
  service.pasteLast();
  await vi.advanceTimersByTimeAsync(0);
  expect(open).toHaveBeenLastCalledWith("--paste-last");
  for (const invalid of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    run(invalid);
    jobs.at(-1)?.(result);
    await vi.advanceTimersByTimeAsync(0);
    expect(open).toHaveBeenLastCalledWith(undefined);
  }
  service.clearLast();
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

it.for(["dispatch", "copy", "practice", "cancel", "replace", "timeout", "untimed", "linux"])(
  "accepts timing only for the current automatic Mac dispatch (%s)", async mode => {
    vi.useFakeTimers();
    const cleanup = Promise.withResolvers<string>();
    const timing = { dispatched: vi.fn(), record: vi.fn() };
    const open = vi.fn(() => ({ timing, insert: () => cleanup.promise, cancel: vi.fn() }));
    const service = new DictationService(open, () => ({ status: "done", text: "hello" }),
      mode === "linux" ? "linux" : "darwin");
    const { token } = service.begin(performance.now(), true);
    const stop = mode === "untimed" ? undefined : { rendererMs: 0, finalizeAt: performance.now() };
    service.requestTranscriptionAndInsertion(token, "clip", vi.fn(), undefined, undefined, undefined, undefined, undefined, stop);
    if (mode === "linux" || !stop) expect(open).toHaveBeenCalledExactlyOnceWith(undefined);
    else expect(open).toHaveBeenCalledExactlyOnceWith(undefined, undefined, stop);
    if (mode === "cancel") service.discard(token);
    if (mode === "replace") service.begin();
    if (mode === "timeout") vi.advanceTimersByTime(5_001);
    cleanup.resolve(mode === "copy" ? "focus-changed" : mode === "practice" ? "inserted" : "paste-sent");
    await vi.advanceTimersByTimeAsync(0);
    if (mode === "dispatch") {
      service.pasteLast();
      expect(open).toHaveBeenLastCalledWith("--paste-last");
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(timing.record).toHaveBeenCalledTimes(mode === "dispatch" ? 1 : 0);
    service.discardCurrentSession();
    service.clearLast();
  },
);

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

it.each(["discard", "timeout"])("allows Mac pasteboard cleanup after %s and ignores a late paste-sent", async (action) => {
  const mac = macFixture("B", true);
  const pending = Promise.withResolvers<string>();
  const restored = Promise.withResolvers<void>();
  mac.cancel.mockReturnValueOnce(restored.promise);
  mac.insert.mockReturnValueOnce(pending.promise);
  mac.done();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  if (action === "discard") mac.discard();
  else await vi.advanceTimersByTimeAsync(5_001);
  expect(mac.cancel).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  pending.resolve("paste-sent");
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.service.phase).toBe("inserting");
  expect(mac.service.canPasteLast()).toBe(false);
  restored.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.service.phase).toBeUndefined();
  expect(mac.service.canPasteLast()).toBe(action === "timeout");
  expect(mac.insert).toHaveBeenCalledOnce();
  expect(mac.copy).not.toHaveBeenCalled();
  if (action === "discard") expect(mac.notify).not.toHaveBeenCalled();
  else expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "copy", reason: "timeout" }));
});

it.each(["off", "revoked"])("finishes the original Mac insertion without retaining speech when Paste Last is %s", async (mode) => {
  const mac = macFixture("A", mode === "revoked");
  mac.done();
  if (mode === "revoked") mac.service.revokePasteLast();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", "hello");
  expect(mac.library).toHaveBeenCalledOnce();
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "inserted" }));
  expect(mac.service.canPasteLast()).toBe(false);
  mac.service.pasteLast();
  expect(mac.open).toHaveBeenCalledOnce();
});

it.each(["ready", "focus-changed", "unsupported-protected", "late focus change"])("pins a menu paste to the foreground app through %s", async (reply) => {
  const mac = macFixture("A", true);
  expect(mac.service.phase).toBe("transcribing");
  expect(mac.service.canPasteLast()).toBe(false);
  mac.done();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.service.canPasteLast()).toBe(true);
  // Reading availability must neither bind a target nor extend retention.
  vi.advanceTimersByTime(299_000);
  expect(mac.service.canPasteLast()).toBe(true);
  expect(mac.open).toHaveBeenCalledOnce();
  mac.service.pasteLast(42);
  expect(mac.service.phase).toBe("preparing");
  expect(mac.service.canPasteLast()).toBe(false);
  expect(mac.open).toHaveBeenLastCalledWith("--paste-last-pid=42");
  const late = reply === "late focus change";
  if (late) mac.insert.mockResolvedValueOnce("focus-changed");
  mac.ready(late ? "ready" : reply);
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledTimes(late || reply === "ready" ? 2 : 1);
  expect(mac.service.phase).toBeUndefined();
  expect(mac.copy).not.toHaveBeenCalled();
  expect(mac.notify).toHaveBeenCalledOnce();
  expect(mac.library).toHaveBeenCalledOnce();
  vi.setSystemTime(Date.now() + 1_000);
  expect(mac.service.canPasteLast()).toBe(false);
  mac.service.pasteLast(42);
  expect(mac.open).toHaveBeenCalledTimes(2);
});

it.each(["unsupported-role", "timeout"])("retries once in a fresh Mac target after %s without repeating recognition or feedback", async (failure) => {
  const mac = macFixture("A", true);
  mac.service.pasteLast();
  expect(mac.open).not.toHaveBeenCalled();
  mac.done("えっと、 こんにちは");
  if (failure === "timeout") await vi.advanceTimersByTimeAsync(3_000);
  else {
    mac.ready(failure);
    await vi.advanceTimersByTimeAsync(0);
  }
  mac.focus("B");
  mac.service.pasteLast();
  mac.service.pasteLast();
  expect(mac.open).toHaveBeenCalledTimes(2);
  expect(mac.open).toHaveBeenLastCalledWith("--paste-last");
  expect(mac.insert).not.toHaveBeenCalled();
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("B", "こんにちは");
  expect(mac.library).toHaveBeenCalledOnce();
  expect(mac.notify).toHaveBeenCalledOnce();
  expect(mac.copy).toHaveBeenCalledTimes(failure === "timeout" ? 0 : 1);
});

it("keeps the full insertion budget for recognition just before the deadline", async () => {
  const mac = macFixture("A");
  vi.setSystemTime(Date.now() + 119_999);
  mac.done();
  vi.advanceTimersByTime(500);
  mac.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("A", "hello");
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "inserted" }));
});

it.each([120_000, 120_001, 420_000])("checks speech after %s ms of sleep before the timer runs", async (elapsed) => {
  const mac = macFixture("A", true);
  vi.setSystemTime(Date.now() + elapsed);
  mac.done("えっと、 こんにちは");
  mac.done("duplicate");
  expect(mac.open).not.toHaveBeenCalled();
  expect(mac.library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: "えっと、 こんにちは" });
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", reason: "timeout" }));
  mac.focus("B");
  mac.service.pasteLast();
  if (elapsed < 420_000) {
    expect(mac.open).toHaveBeenCalledExactlyOnceWith("--paste-last");
    mac.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(mac.insert).toHaveBeenCalledExactlyOnceWith("B", "こんにちは");
  } else expect(mac.open).not.toHaveBeenCalled();
  vi.advanceTimersByTime(120_000);
  expect(mac.notify).toHaveBeenCalledOnce();
  expect(mac.copy).not.toHaveBeenCalled();
});

it.each(["unsafe", "cancelled", "clock rollback"])("never writes overdue speech after %s", (mode) => {
  const mac = macFixture("A", true);
  if (mode === "cancelled") mac.discard();
  const clock = vi.spyOn(performance, "now");
  try {
    vi.setSystemTime(Date.now() - 10_000);
    clock.mockReturnValue(120_000);
    const text = mode === "unsafe" ? "hello\n" : "hello";
    mac.done(text);
    expect(mac.open).not.toHaveBeenCalled();
    expect(mac.copy).not.toHaveBeenCalled();
    expect(mac.library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text });
    if (mode === "cancelled") expect(mac.notify).not.toHaveBeenCalled();
    else expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", reason: "timeout" }));
    if (mode === "clock rollback") clock.mockReturnValue(420_000);
    mac.service.pasteLast();
    expect(mac.open).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

it("recovers late Mac speech only on a fresh shortcut within five minutes of timeout", async () => {
  const mac = macFixture("A", true);
  vi.advanceTimersByTime(120_000);
  expect(mac.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", reason: "timeout" }));
  expect(mac.service.canPasteLast()).toBe(false);
  mac.service.pasteLast();
  vi.advanceTimersByTime(290_000);
  mac.done("えっと、 こんにちは");
  expect(mac.library).toHaveBeenCalledExactlyOnceWith({ status: "done", trackKind: "mic", text: "えっと、 こんにちは" });
  expect(mac.open).not.toHaveBeenCalled();
  mac.focus("B");
  expect(mac.service.canPasteLast()).toBe(true);
  mac.service.pasteLast();
  expect(mac.open).toHaveBeenCalledExactlyOnceWith("--paste-last");
  mac.ready();
  await vi.advanceTimersByTimeAsync(10_000);
  mac.service.pasteLast();
  expect(mac.open).toHaveBeenCalledOnce();
  expect(mac.insert).toHaveBeenCalledExactlyOnceWith("B", "こんにちは");
  expect(mac.notify).toHaveBeenCalledOnce();
  expect(mac.copy).not.toHaveBeenCalled();
});

it.each(["off", "unsafe", "empty", "disable", "delete", "discard", "replace", "meeting", "expired"])(
  "never recovers late Mac speech after %s", (reason) => {
    const mac = macFixture("A", reason !== "off");
    vi.advanceTimersByTime(120_000);
    if (reason === "disable") mac.service.revokePasteLast();
    if (reason === "delete") mac.service.forgetRecording("clip");
    if (reason === "discard") mac.discard();
    if (reason === "replace") mac.service.discard(mac.service.begin().token);
    if (reason === "meeting") mac.service.clearLast();
    if (reason === "expired") vi.setSystemTime(Date.now() + 300_000);
    mac.done(reason === "unsafe" ? "hi\n" : reason === "empty" ? "えっと" : "hi");
    mac.service.pasteLast();
    expect(mac.open).not.toHaveBeenCalled();
    expect(mac.copy).not.toHaveBeenCalled();
    expect(mac.library).toHaveBeenCalledOnce();
    expect(mac.notify).toHaveBeenCalledOnce();
  },
);

it.each(["unsafe", "empty", "discarded", "deleted"])("excludes %s speech from Paste Last", async (reason) => {
  const mac = macFixture("A", true);
  if (reason === "discarded") mac.discard();
  if (reason === "deleted") mac.service.forgetRecording("clip");
  mac.done(reason === "unsafe" ? "hi\n" : reason === "empty" ? "えっと" : "hi");
  mac.service.pasteLast();
  await vi.advanceTimersByTimeAsync(0);
  expect(mac.open).not.toHaveBeenCalled();
});

it.each(["disable", "delete", "discard", "replace", "expire", "timeout", "protected"])("revokes a Mac paste during binding on %s", async (reason) => {
  const mac = macFixture("A", true);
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

it.each(["done", "error"] as const)("keeps preview text private until strict recognition ends with %s", async (status) => {
  const takePreview = vi.fn(() => new Map([[0, { bytes: 4, digest: "fixture", result: "冒頭" }]]));
  const target = { insert: vi.fn(async () => "inserted"), cancel: vi.fn() };
  const open = vi.fn(() => target);
  const copy = vi.fn(() => true);
  const notify = vi.fn();
  const library = vi.fn();
  let finish: (update: TranscriptionResult) => void = () => { throw new Error("Missing transcription callback"); };
  const service = new DictationService(open, (id, kind, publish, options) => {
    finish = publish;
    options?.takePreview?.(id, kind, "ja");
    return { status: "transcribing" };
  }, "darwin");
  const { token } = service.begin();
  service.requestTranscriptionAndInsertion(token, "long", notify, library, undefined, copy, takePreview);
  expect(takePreview).toHaveBeenCalledExactlyOnceWith("long", "mic", "ja");
  expect(open).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  expect(library).not.toHaveBeenCalled();

  const result: TranscriptionResult = status === "done"
    ? { status, text: "冒頭から末尾まで" }
    : { status, error: "Incomplete speech recognition" };
  finish(result);
  finish({ status: "done", text: "late" });
  await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(library).toHaveBeenCalledExactlyOnceWith(result);
  if (status === "done") expect(target.insert).toHaveBeenCalledExactlyOnceWith(result.text);
  else expect(open).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
});

it("cues dispatch once without waiting for or skipping clipboard restoration", async () => {
  const cleanup = Promise.withResolvers<number>();
  const cue = vi.fn();
  const finished = vi.fn();
  const result = insertionResult(Promise.resolve("paste-sent"), cleanup.promise, cue).then(finished);
  await Promise.resolve();
  expect(cue).toHaveBeenCalledOnce();
  expect(finished).not.toHaveBeenCalled();
  cleanup.resolve(0);
  await result;
  expect(finished).toHaveBeenCalledExactlyOnceWith("paste-sent");
  expect(cue).toHaveBeenCalledOnce();
});

it.each(["inserted", "pasteboard-changed", "permission", "failed"])(
  "leaves feedback for %s to the final result", async (status) => {
    const cue = vi.fn();
    expect(await insertionResult(Promise.resolve(status), Promise.resolve(0), cue)).toBe(status);
    expect(cue).not.toHaveBeenCalled();
  },
);
