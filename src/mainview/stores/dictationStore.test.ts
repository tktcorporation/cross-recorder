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

  it("evicts the oldest result after 50 successful dictations", async () => {
    for (let index = 0; index <= 50; index++) state().receive(await start(String(index)));
    expect(history().size).toBe(50);
    expect(history().has("0")).toBe(false);
    expect(history().get("50")).toBe("Formatted 50");
  });
});
