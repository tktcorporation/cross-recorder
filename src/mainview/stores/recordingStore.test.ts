import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordingMetadata, TranscriptionResult } from "@shared/types.js";
import { libraryEntry } from "../components/library/library.js";
import { fileTranscriptionBusy, hasPartialMic, useRecordingStore } from "./recordingStore.js";

const recording: RecordingMetadata = {
  id: "clip",
  fileName: "clip",
  filePath: "/clip",
  createdAt: "2026-01-01T00:00:00Z",
  durationMs: 1000,
  fileSizeBytes: 96044,
  tracks: [{
    trackKind: "mic", fileName: "mic.wav", filePath: "/clip/mic.wav",
    channels: 1, fileSizeBytes: 96044,
  }],
  config: {
    sampleRate: 48000, bitDepth: 16, channels: 1,
    micEnabled: true, systemAudioEnabled: false, micDeviceId: null,
  },
};

const state = useRecordingStore.getState;
const current = () => state().recordings[0]?.transcription;
const pending: TranscriptionResult = { status: "transcribing", trackKind: "mic" };
const done: TranscriptionResult = { status: "done", trackKind: "mic", text: "Hello" };

describe("file transcription", () => {
  afterEach(() => state().reset());

  it("keeps the latest status across delayed snapshots and dismissal without touching Library", () => {
    state().addRecording(recording);
    const { recordings, setFileTranscription } = state();
    setFileTranscription({ revision: 2, phase: "choosing" });
    expect(fileTranscriptionBusy(state().fileTranscription)).toBe(true);
    setFileTranscription({ revision: 3, phase: "working" });
    setFileTranscription({ revision: 0, phase: "idle" });
    expect(fileTranscriptionBusy(state().fileTranscription)).toBe(true);
    const result = { revision: 4, phase: "partial", outputName: "Rehearsal (partial).txt" } as const;
    setFileTranscription(result);
    setFileTranscription({ revision: 3, phase: "working" });
    expect(state().fileTranscription).toBe(result);
    expect(fileTranscriptionBusy(state().fileTranscription)).toBe(false);
    setFileTranscription({ revision: 5, phase: "idle" });
    setFileTranscription(result);
    expect(state().fileTranscription).toEqual({ revision: 5, phase: "idle" });
    expect(state().recordings).toBe(recordings);
  });
});

describe("library transcription", () => {
  beforeEach(() => state().addRecording(recording));
  afterEach(() => state().reset());

  it("prefers a new microphone transcript only after a successful retry", async () => {
    const retried = () => state().recordings[0]?.micRetranscribed;
    await state().transcribe("clip", "mic", async () => done);
    expect(retried()).toBeFalsy();
    await state().transcribe("clip", "mic", async () => pending);
    expect(retried()).toBeFalsy();
    state().finishTranscription("clip", { status: "error", error: "offline" });
    expect(retried()).toBeFalsy();
    await state().transcribe("clip", "mic", async () => ({ ...done, text: "Full transcript" }));
    expect(retried()).toBe(true);
    await state().transcribe("clip", "mic", async () => pending);
    expect(retried()).toBe(true);
    state().finishTranscription("clip", { status: "error", error: "offline" });
    expect(retried()).toBe(true);
    expect(state().recordings[0]?.transcripts?.mic).toBe("Full transcript");
  });

  it("keeps an acknowledged job active after reopening and ignores unrelated events", async () => {
    const request = vi.fn(async () => pending);
    await state().transcribe("clip", "mic", request);
    await state().transcribe("clip", "mic", request);
    expect(request).toHaveBeenCalledTimes(1);
    state().finishTranscription("another", done);
    state().finishTranscription("clip", { ...done, trackKind: "system" });
    expect(current()).toEqual(pending);
    state().finishTranscription("clip", done);
    expect(current()).toEqual(done);
  });

  it("keeps a saved partial transcript through retries until all gaps are filled", async () => {
    const text = "Before [00:02–00:05 Unrecognized] after.";
    const partial = { ...done, text, incomplete: true as const };
    state().setRecordings([{ ...recording, transcription: partial, transcripts: { mic: text } }]);
    const row = () => {
      const [item] = state().recordings;
      if (!item) throw new Error("Missing partial recording");
      return item;
    };
    expect(hasPartialMic(row())).toBe(true);
    await state().transcribe("clip", "mic", async () => pending);
    expect(hasPartialMic(row())).toBe(true);
    state().finishTranscription("clip", { status: "error", error: "offline" });
    expect(row().transcripts?.mic).toBe(text);
    expect(hasPartialMic(row())).toBe(true);
    await state().transcribe("clip", "mic", async () => ({ ...partial, text: "Before [00:02–00:03 Unrecognized] and after." }));
    expect(hasPartialMic(row())).toBe(true);
    expect(row().micRetranscribed).toBeFalsy();
    await state().transcribe("clip", "mic", async () => done);
    expect(hasPartialMic(row())).toBe(false);
    expect(row().micRetranscribed).toBe(true);
    expect(row().transcripts?.mic).toBe(done.text);
  });

  it.each(["event", "history"])("uses the latest mic gaps from %s through failed, partial and complete retries", async (origin) => {
    function result(end: number, after: string) {
      const mark = `[00:02–00:${end} Unrecognized]`;
      const text = `Before ${mark} ${after}`;
      const segments = [
        { atMs: 0, text: "Before" }, { atMs: 2000, text: mark }, { atMs: end * 1000, text: after },
      ];
      const micRepair = {
        language: "en", source: { dev: 1, ino: 2, size: 40044, mtimeMs: 1, ctimeMs: 1 },
        plan: { rate: 1000, channels: 1, frames: 20000, gaps: [
          { startFrame: 2000, endFrame: end * 1000, textOffset: 7, segmentIndex: 1 },
        ] },
      };
      return { ...done, text, incomplete: true as const, segments, micRepair };
    }
    const initial = result(14, "after.");
    if (origin === "history") {
      const { segments, micRepair, ...transcription } = initial;
      state().setRecordings([{
        ...recording, transcription, transcripts: { mic: initial.text },
        transcriptSegments: { mic: segments }, meetingRepairs: { mic: micRepair },
      }]);
    } else {
      await state().transcribe("clip", "mic", async () => pending);
      state().finishTranscription("clip", initial);
    }
    const entry = () => {
      const [item] = state().recordings;
      if (!item) throw new Error("Missing microphone recording");
      return libraryEntry(item);
    };
    expect(entry().copy?.()).toBe("Before\nafter.");
    expect(entry().unrecognized).toEqual(["00:02–00:14"]);
    await state().transcribe("clip", "mic", async () => pending);
    expect(entry().copy?.()).toBe("Before\nafter.");
    state().finishTranscription("clip", { status: "error", error: "offline" });
    expect(entry().unrecognized).toEqual(["00:02–00:14"]);
    expect(entry().recording.transcripts?.mic).toBe(initial.text);
    await state().transcribe("clip", "mic", async () => result(10, "and after."));
    expect(entry().copy?.()).toBe("Before\nand after.");
    expect(entry().unrecognized).toEqual(["00:02–00:10"]);
    expect(hasPartialMic(entry().recording)).toBe(true);
    await state().transcribe("clip", "mic", async () => done);
    expect(entry().copy?.()).toBe(done.text);
    expect(entry().unrecognized).toBeUndefined();
    expect(entry().recording.meetingRepairs?.mic).toBeUndefined();
    expect(entry().recording.transcriptSegments?.mic).toBeUndefined();
    expect(hasPartialMic(entry().recording)).toBe(false);
  });

  it("does not overwrite a completion event with a late acknowledgement", async () => {
    const job = state().transcribe("clip", "mic", async () => pending);
    state().finishTranscription("clip", done);
    await job;
    expect(current()).toEqual(done);
  });

  it("allows retry after a failure and ignores stale responses and deleted recordings", async () => {
    const job = state().transcribe("clip", "mic", async () => ({ status: "error", error: "stale" }));
    state().finishTranscription("clip", { status: "error", error: "network" });
    expect(current()?.error).toBe("network");
    await state().transcribe("clip", "mic", async () => pending);
    await job;
    expect(current()).toEqual(pending);
    state().removeRecording("clip");
    state().finishTranscription("clip", done);
    expect(state().recordings).toEqual([]);
  });

  it("surfaces request failures", async () => {
    await state().transcribe("clip", "mic", () => Promise.reject(new Error("offline")));
    expect(current()).toMatchObject({ status: "error", error: "Error: offline" });
  });

  it("retains a legacy mic transcript when transcribing system audio and after failed retries", async () => {
    state().setRecordings([{
      ...recording,
      config: { ...recording.config, systemAudioEnabled: true },
      tracks: [...recording.tracks, {
        trackKind: "system", fileName: "system.wav", filePath: "/clip/system.wav",
        channels: 2, fileSizeBytes: 192044,
      }],
      transcription: done,
    }]);
    const texts = () => state().recordings[0]?.transcripts;
    await state().transcribe("clip", "system", async () => ({ status: "transcribing" }));
    expect(texts()).toEqual({ mic: "Hello" });
    state().finishTranscription("clip", { status: "done", trackKind: "system", text: "Reply" });
    expect(state().recordings[0]?.micRetranscribed).toBeFalsy();
    expect(texts()).toEqual({ mic: "Hello", system: "Reply" });
    await state().transcribe("clip", "mic", async () => ({ status: "error", error: "offline" }));
    expect(texts()).toEqual({ mic: "Hello", system: "Reply" });
    await state().transcribe("clip", "mic", async () => ({ status: "done", text: "Updated" }));
    expect(texts()).toEqual({ mic: "Updated", system: "Reply" });
  });

  it("preserves empty completed transcripts as a no-speech result", async () => {
    await state().transcribe("clip", "mic", async () => ({ status: "done", text: "" }));
    expect(state().recordings[0]?.transcripts).toEqual({ mic: "" });
  });
});

it("runs both sources sequentially, surfaces an individual failure, and retries only the missing source", async (context) => {
  context.onTestFinished(() => state().reset());
  const id = "meeting";
  state().addRecording({
    ...recording, id,
    tracks: [...recording.tracks, {
      trackKind: "system", fileName: "system.wav", filePath: "/clip/system.wav",
      channels: 2, fileSizeBytes: 192044,
    }],
  });
  const request = vi.fn(async () => ({ status: "transcribing" as const }));
  await state().transcribe(id, "all", request);
  await state().transcribe(id, "all", request);
  expect(request.mock.calls).toHaveLength(1);
  expect(request).toHaveBeenNthCalledWith(1, { recordingId: id, trackKind: "mic" });
  state().finishTranscription(id, { status: "error", trackKind: "mic", error: "No speech" });
  expect(request).toHaveBeenNthCalledWith(2, { recordingId: id, trackKind: "system" });
  state().finishTranscription(id, { status: "done", trackKind: "system", text: "Remote speaker" });
  expect(state().recordings[0]?.transcriptionErrors?.mic).toBe("No speech");
  expect(state().recordings[0]?.transcripts).toEqual({ system: "Remote speaker" });

  await state().transcribe(id, "all", request);
  expect(request).toHaveBeenNthCalledWith(3, { recordingId: id, trackKind: "mic" });
  state().finishTranscription(id, done);
  expect(state().recordings[0]?.transcriptionErrors?.mic).toBeUndefined();
  expect(state().recordings[0]?.transcripts).toEqual({ mic: "Hello", system: "Remote speaker" });
  expect(request).toHaveBeenCalledTimes(3);
});

it("does not queue the system track when a meeting is deleted during microphone recognition", async (context) => {
  context.onTestFinished(() => state().reset());
  const id = "deleted-meeting";
  state().addRecording({
    ...recording, id,
    tracks: [...recording.tracks, {
      trackKind: "system", fileName: "system.wav", filePath: "/clip/system.wav",
      channels: 2, fileSizeBytes: 192044,
    }],
  });
  const request = vi.fn(async () => pending);
  await state().transcribe(id, "all", request);
  state().removeRecording(id);
  state().finishTranscription(id, done);
  expect(request).toHaveBeenCalledOnce();
});


it("accepts a storage completion before the capture reply or initial Library data", () => {
  const store = useRecordingStore;
  const row: RecordingMetadata = {
    id: "fast-encode", fileName: "fixture", filePath: "/fixture",
    durationMs: 1000, fileSizeBytes: 100, createdAt: "",
    config: { sampleRate: 48000, channels: 1, bitDepth: 16, micDeviceId: null, micEnabled: true, systemAudioEnabled: false },
    tracks: [],
  };
  for (const receive of ["addRecording", "setRecordings"] as const) {
    store.getState().reset();
    store.getState().updateRecordingStorage({ id: row.id, audioStorage: "compact", fileSizeBytes: 40, tracks: [] });
    if (receive === "addRecording") store.getState().addRecording(row);
    else store.getState().setRecordings([row]);
    expect(store.getState().recordings[0]).toMatchObject({ audioStorage: "compact", fileSizeBytes: 40 });
  }
});
