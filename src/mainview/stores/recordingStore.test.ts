import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordingMetadata, TranscriptionResult } from "@shared/types.js";
import { useRecordingStore } from "./recordingStore.js";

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
