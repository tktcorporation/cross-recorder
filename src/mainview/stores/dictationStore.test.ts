import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DictationResult, RecordingMetadata } from "@shared/types.js";
import { useDictationStore } from "./dictationStore.js";
import { useRecordingStore } from "./recordingStore.js";

const state = useDictationStore.getState;
const library = useRecordingStore.getState;
const history = () => state().formattedById;

function recording(id: string): RecordingMetadata {
  return {
    id, fileName: id, filePath: "/" + id, createdAt: "2026-01-01T00:00:00Z",
    durationMs: 1000, fileSizeBytes: 96044,
    tracks: [{ trackKind: "mic", fileName: "mic.wav", filePath: "/mic.wav", channels: 1, fileSizeBytes: 96044 }],
    config: {
      sampleRate: 48000, bitDepth: 16, channels: 1,
      micEnabled: true, systemAudioEnabled: false, micDeviceId: null,
    },
  };
}

async function start(recordingId: string): Promise<DictationResult> {
  library().addRecording(recording(recordingId));
  const token = "token-" + recordingId;
  const finishDictation = vi.fn(async () => ({ success: true }));
  state().begin({
    beginDictation: async () => ({ token }),
    finishDictation,
    discardDictation: async () => ({ success: true }),
  });
  await state().waitForTarget();
  state().finish(recordingId);
  await Promise.resolve();
  expect(finishDictation).toHaveBeenCalledOnce();
  return { recordingId, token, status: "inserted", raw: "um " + recordingId, text: "Formatted " + recordingId };
}

describe("session dictation history", () => {
  beforeEach(() => {
    useDictationStore.setState({ ...useDictationStore.getInitialState(), enabled: true }, true);
  });
  afterEach(() => {
    state().cancel();
    library().reset();
  });

  it("requests parallel binding only with a known native macOS microphone", () => {
    const beginDictation = vi.fn(async () => ({ token: "bound" }));
    const transport = {
      beginDictation,
      finishDictation: async () => ({ success: true }),
      discardDictation: async () => ({ success: true }),
    };
    state().begin(transport);
    expect(beginDictation).toHaveBeenLastCalledWith({ nativeMic: false });
    state().cancel();
    library().setPlatform("darwin");
    library().setNativeMicAvailable(true);
    state().begin(transport);
    expect(beginDictation).toHaveBeenLastCalledWith({ nativeMic: true });
  });

  it("retains only delivered text across dismissal and later dictations", async () => {
    const first = await start("first");
    state().receive(first);
    state().dismiss();
    expect(state().result).toBeNull();
    const previous = history();
    const second = await start("second");
    state().receive({ ...second, status: "copy" });
    expect([...previous]).toEqual([["first", first.text]]);
    expect([...history()]).toEqual([["first", first.text], ["second", second.text]]);
  });

  it("rejects stale tokens, unrelated IDs, duplicate deliveries and cancelled jobs", async () => {
    const result = await start("first");
    state().receive({ ...result, token: "stale" });
    state().receive({ ...result, recordingId: "other" });
    expect(history().size).toBe(0);
    state().receive(result);
    state().receive({ ...result, text: "duplicate" });
    const cancelled = await start("second");
    state().cancel();
    state().receive(cancelled);
    expect([...history()]).toEqual([["first", result.text]]);
  });

  it("does not cache failures or blank text", async () => {
    state().receive({ ...await start("error"), status: "error" });
    state().receive({ ...await start("blank"), text: "   " });
    expect(history().size).toBe(0);
  });

  it.each(["before", "after"])("clears partial feedback when the retry finishes %s the dictation event", async (timing) => {
    library().setPlatform("darwin");
    const { recordingId, token } = await start("partial");
    const insert = vi.fn(() => true);
    state().bindPracticeField(insert);
    library().finishTranscription(recordingId, {
      status: "done", trackKind: "mic", incomplete: true, text: "Before [00:02–00:05 Unrecognized] after.",
    });
    const result = { recordingId, token, status: "error" as const, text: "", reason: "incomplete" };
    if (timing === "after") {
      state().receive(result);
      expect(state().result).toBe(result);
      const copyDictationText = vi.fn(async () => ({ success: true }));
      await state().copyResult(result, { copyDictationText });
      expect(copyDictationText).not.toHaveBeenCalled();
    }
    await library().transcribe(recordingId, "mic", async () => ({ status: "done", text: "Full transcript" }));
    if (timing === "before") state().receive(result);
    expect(state()).toMatchObject({ phase: "idle", result: null, manualCopy: null });
    expect(insert).not.toHaveBeenCalled();
    expect(history().size).toBe(0);
  });

  it.each([
    ["before", true], ["after", true], ["before", false], ["after", false],
  ] as const)("reconciles mic text saved %s a transcription timeout (partial=%s)", async (timing, partial) => {
    library().setPlatform("darwin");
    const { recordingId, token } = await start("late");
    const insert = vi.fn(() => true);
    state().bindPracticeField(insert);
    const timeout = { recordingId, token, status: "error" as const, reason: "timeout", text: "" };
    if (timing === "after") {
      state().receive(timeout);
      expect(state().result).toBe(timeout);
    }
    library().finishTranscription(recordingId, {
      status: "done", trackKind: "mic", incomplete: partial ? true : undefined,
      text: partial ? "Before [00:02–00:05 Unrecognized] after." : "Full transcript",
    });
    if (timing === "before") state().receive(timeout);
    if (partial) {
      expect(state().result).toEqual({ ...timeout, reason: "incomplete" });
      await library().transcribe(recordingId, "mic", async () => ({ status: "done", text: "Full transcript" }));
      expect(state().result).toBeNull();
    } else {
      const saved = state().result;
      expect(saved).toEqual({ recordingId, token, status: "library-saved", text: "" });
      if (!saved) throw new Error("Missing late dictation notice");
      const copyDictationText = vi.fn(async () => ({ success: true }));
      await state().copyResult(saved, { copyDictationText });
      expect(copyDictationText).not.toHaveBeenCalled();
      library().addRecording(recording("unrelated"));
      expect(state().result).toBe(saved);
    }
    expect(state()).toMatchObject({ phase: "idle", manualCopy: null });
    expect(history().size).toBe(0);
    expect(insert).not.toHaveBeenCalled();
  });

  it.each(["before", "after"])("完了とタイムアウトの順序によらず閉じた通知を再表示しない（完了 %s）", async timing => {
    const { recordingId, token } = await start("dismissed");
    const finish = () => library().finishTranscription(recordingId, { status: "done", text: "Saved transcript" });
    if (timing === "before") finish();
    state().receive({ recordingId, token, status: "error", reason: "timeout", text: "" });
    state().dismiss();
    if (timing === "after") finish();
    library().addRecording(recording("unrelated"));
    expect(state().result).toBeNull();
  });

  it.each([
    ["before", "done"], ["after", "done"], ["before", "error"], ["after", "error"],
  ] as const)("手動の再認識を遅れた自動認識として通知しない（再試行 %s、初回 %s）", async (timing, status) => {
    const { recordingId, token } = await start("retried");
    const timeout = { recordingId, token, status: "error" as const, reason: "timeout", text: "" };
    library().finishTranscription(recordingId, status === "done" ? { status, text: "Saved transcript" } : { status, error: "Offline" });
    if (timing === "after") state().receive(timeout);
    await library().transcribe(recordingId, "mic", async () => ({ status: "transcribing" }));
    if (timing === "before") state().receive(timeout);
    expect(state().result).toBeNull();
    library().finishTranscription(recordingId, { status: "done", text: "Manual retry" });
    expect(state().result).toBeNull();
  });

  it("keeps the current timeout separate from another recording and a possibly sent paste", async () => {
    const earlier = await start("earlier");
    const timeout = { ...earlier, status: "error" as const, reason: "timeout", text: "" };
    state().receive(timeout);
    library().addRecording({ ...recording("unrelated"), transcripts: { mic: "Other transcript" } });
    expect(state().result).toBe(timeout);
    const paste = { ...await start("current"), status: "copy" as const, reason: "timeout" };
    state().receive(paste);
    library().finishTranscription(earlier.recordingId, { status: "done", text: "Later transcript" });
    library().finishTranscription(paste.recordingId, { status: "done", text: paste.text });
    expect(state().result).toBe(paste);
    expect(history().get(paste.recordingId)).toBe(paste.text);
  });

  it("forgets removed recordings and ignores their late results even if IDs reappear", async () => {
    state().receive(await start("removed"));
    library().removeRecording("removed");
    expect(state().result).toBeNull();
    expect(history().size).toBe(0);
    const pending = await start("pending");
    library().setRecordings([]);
    library().setRecordings([recording("pending"), recording("removed")]);
    state().receive(pending);
    expect(history().size).toBe(0);
    expect(state()).toMatchObject({ phase: "idle", result: null });
  });

  it.each([
    "focus-busy", "focus-app-busy", "focus-window-busy", "focus-unavailable", "focus-access",
    "unsupported-focus", "unsupported-role", "unsupported-enabled", "unsupported-focused",
    "unsupported-write-access", "unsupported-caret", "permission", "bind-timeout",
  ])("recovers %s once for the matching Mac practice job", async (reason) => {
    library().setPlatform("darwin");
    const result = { ...await start("practice"), status: "copy" as const, reason, copiedToClipboard: false };
    const insert = vi.fn(() => true);
    state().bindPracticeField(insert);
    state().receive({ ...result, token: "stale" });
    state().receive({ ...result, recordingId: "other" });
    expect(insert).not.toHaveBeenCalled();
    state().receive(result);
    state().receive(result);
    expect(insert).toHaveBeenCalledExactlyOnceWith(result.text);
    expect(state().result).toEqual({ ...result, status: "inserted" });
    expect(history().get("practice")).toBe(result.text);
  });

  it.each([
    "pasteboard-changed", "pasteboard-unavailable", "failed", "timeout", "unsupported-write",
    "unsupported-protected", "protection-unknown", "unsafe-text",
    "focus-changed", "expired", "cancelled", "unsupported", "bind-failed", "unknown", undefined,
  ])("keeps manual recovery for %s", async (reason) => {
    library().setPlatform("darwin");
    const result = { ...await start("practice"), status: "copy" as const, reason };
    const insert = vi.fn(() => true);
    state().bindPracticeField(insert);
    state().receive(result);
    expect(insert).not.toHaveBeenCalled();
    expect(state().result).toBe(result);
  });

  it("ignores cancelled, deleted, already inserted and non-Mac jobs", async () => {
    const insert = vi.fn(() => true);
    for (const id of ["cancelled", "deleted", "inserted", "windows"]) {
      library().setPlatform(id === "windows" ? "win32" : "darwin");
      const result = await start(id);
      state().bindPracticeField(insert);
      if (id === "cancelled") state().cancel();
      if (id === "deleted") library().removeRecording(id);
      state().receive(id === "inserted" ? result : { ...result, status: "copy", reason: "focus-busy" });
    }
    expect(insert).not.toHaveBeenCalled();
  });

  it("keeps the formatted text in Library without repeating a sent paste in Practice", async () => {
    library().setPlatform("darwin");
    const result = { ...await start("practice"), status: "paste-sent" as const };
    const insert = vi.fn(() => true);
    state().bindPracticeField(insert);
    state().receive(result);
    expect(insert).not.toHaveBeenCalled();
    expect(state().result).toBe(result);
    expect(history().get("practice")).toBe(result.text);
  });

  it("retains the original copy result when the practice field changed", async () => {
    library().setPlatform("darwin");
    const result = { ...await start("practice"), status: "copy" as const, reason: "focus-busy" };
    state().bindPracticeField(() => false);
    state().receive(result);
    expect(state().result).toBe(result);
  });

  it("keeps uncertain insertion manual when the local edit throws", async () => {
    library().setPlatform("darwin");
    const result = { ...await start("practice"), status: "copy" as const, reason: "focus-busy" };
    state().bindPracticeField(() => { throw new DOMException("Invalid state"); });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      state().receive(result);
      expect(state()).toMatchObject({ phase: "idle", result: { ...result, reason: "failed" } });
    } finally {
      log.mockRestore();
    }
  });

  it("evicts the oldest result after 50 successful dictations", async () => {
    for (let index = 0; index <= 50; index++) state().receive(await start(String(index)));
    expect(history().size).toBe(50);
    expect(history().has("0")).toBe(false);
    expect(history().get("50")).toBe("Formatted 50");
  });
});
