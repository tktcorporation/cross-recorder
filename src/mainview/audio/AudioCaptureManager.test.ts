import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("nanoid", () => ({
  nanoid: () => "test-session-id",
}));

const { mockPipeline, mockMicCapture, mockSystemCapture, mockChunkWriter } =
  vi.hoisted(() => ({
    mockPipeline: {
      initialize: vi.fn().mockResolvedValue(undefined),
      addTrack: vi.fn(),
      finish: vi.fn().mockResolvedValue([]),
      stop: vi.fn(),
      stopTrack: vi.fn(),
      getAnalyserForTrack: vi.fn().mockReturnValue(null),
      getSampleRate: vi.fn().mockReturnValue(48000),
    },
    mockMicCapture: {
      start: vi.fn().mockResolvedValue({ getTracks: () => [] }),
      stop: vi.fn(),
      onTrackEnded: vi.fn(),
    },
    mockSystemCapture: {
      start: vi.fn().mockResolvedValue({ getTracks: () => [] }),
      stop: vi.fn(),
      onTrackEnded: vi.fn(),
    },
    mockChunkWriter: {
      onError: (_reason: string) => {},
      enqueue: vi.fn().mockResolvedValue(undefined),
      flush: vi.fn().mockResolvedValue(undefined),
      getTotalBytes: vi.fn().mockReturnValue(0),
      getChunkCounts: vi.fn().mockReturnValue({}),
      reset: vi.fn(),
      discard: vi.fn().mockResolvedValue(undefined),
    },
  }));

vi.mock("./RecordingPipeline.js", () => {
  return {
    RecordingPipeline: class {
      initialize = mockPipeline.initialize;
      addTrack = mockPipeline.addTrack;
      finish = mockPipeline.finish;
      stop = mockPipeline.stop;
      stopTrack = mockPipeline.stopTrack;
      getAnalyserForTrack = mockPipeline.getAnalyserForTrack;
      getSampleRate = mockPipeline.getSampleRate;
    },
  };
});

vi.mock("./MicrophoneCapture.js", () => {
  return {
    MicrophoneCapture: class {
      start = mockMicCapture.start;
      stop = mockMicCapture.stop;
      onTrackEnded = mockMicCapture.onTrackEnded;
    },
  };
});

vi.mock("./SystemAudioCapture.js", () => {
  return {
    SystemAudioCapture: class {
      start = mockSystemCapture.start;
      stop = mockSystemCapture.stop;
      onTrackEnded = mockSystemCapture.onTrackEnded;
    },
  };
});

vi.mock("./ChunkWriter.js", () => {
  return {
    ChunkWriter: class {
      constructor({ onError }: { onError: (reason: string) => void }) {
        mockChunkWriter.onError = onError;
      }
      enqueue = mockChunkWriter.enqueue;
      flush = mockChunkWriter.flush;
      getTotalBytes = mockChunkWriter.getTotalBytes;
      getChunkCounts = mockChunkWriter.getChunkCounts;
      reset = mockChunkWriter.reset;
      discard = mockChunkWriter.discard;
    },
  };
});

vi.stubGlobal("performance", { now: vi.fn(() => 1000) });

import { AudioCaptureManager } from "./AudioCaptureManager.js";

function createMockRpc() {
  return {
    checkSystemAudioPermission: vi
      .fn()
      .mockResolvedValue({ ok: true }),
    startRecordingSession: vi
      .fn()
      .mockResolvedValue({ success: true, filePath: "/tmp/test" }),
    saveRecordingChunk: vi
      .fn()
      .mockResolvedValue({ success: true, bytesWritten: 0 }),
    finalizeRecording: vi.fn().mockResolvedValue({
      id: "test-session-id",
      fileName: "test",
      filePath: "/tmp/test",
      tracks: [],
      createdAt: new Date().toISOString(),
      durationMs: 0,
      fileSizeBytes: 0,
      config: {
        sampleRate: 48000,
        channels: 2,
        bitDepth: 16,
        micEnabled: true,
        systemAudioEnabled: false,
        micDeviceId: null,
      },
    }),
    cancelRecording: vi.fn().mockResolvedValue({ success: true }),
  };
}

describe("AudioCaptureManager", () => {
  let rpc: ReturnType<typeof createMockRpc>;

  beforeEach(() => {
    rpc = createMockRpc();
    vi.mocked(performance.now).mockReturnValue(1000);
    mockMicCapture.start.mockClear();
    mockMicCapture.start.mockResolvedValue({ getTracks: () => [] });
    mockMicCapture.stop.mockClear();
    mockMicCapture.onTrackEnded.mockClear();
    mockSystemCapture.start.mockClear();
    mockSystemCapture.start.mockResolvedValue({ getTracks: () => [] });
    mockSystemCapture.stop.mockClear();
    mockSystemCapture.onTrackEnded.mockClear();
    mockPipeline.initialize.mockClear();
    mockPipeline.initialize.mockResolvedValue(undefined);
    mockPipeline.addTrack.mockClear();
    mockPipeline.stop.mockClear();
    mockPipeline.stopTrack.mockClear();
    mockPipeline.getAnalyserForTrack.mockReturnValue(null);
    mockChunkWriter.enqueue.mockClear();
    mockChunkWriter.flush.mockClear();
    mockChunkWriter.getTotalBytes.mockReturnValue(0);
    mockChunkWriter.getChunkCounts.mockReturnValue({});
    mockChunkWriter.reset.mockClear();
    mockChunkWriter.discard.mockReset().mockResolvedValue(undefined);
  });

  it("forwards cancellation during Web Audio startup and releases the pipeline once", async () => {
    const manager = new AudioCaptureManager(rpc);
    const controller = new AbortController();
    const options = { micEnabled: true, systemAudioEnabled: false };
    mockPipeline.initialize.mockImplementationOnce((_rate, signal: AbortSignal) =>
      new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
    const start = manager.start({ ...options, signal: controller.signal });
    controller.abort();
    await expect(start).rejects.toBe(controller.signal.reason);
    expect(mockPipeline.stop).toHaveBeenCalledOnce();
    expect(mockMicCapture.start).not.toHaveBeenCalled();
    expect(rpc.startRecordingSession).not.toHaveBeenCalled();
    await manager.start(options);
    expect(mockMicCapture.start).toHaveBeenCalledOnce();
    expect(rpc.startRecordingSession).toHaveBeenCalledOnce();
    await manager.cancel();
  });

  it("releases devices before opening files when system audio capture fails", async () => {
    mockSystemCapture.start.mockRejectedValue(
      new DOMException("Permission denied", "NotAllowedError"),
    );

    const manager = new AudioCaptureManager(rpc);

    await expect(
      manager.start({
        micEnabled: true,
        systemAudioEnabled: true,
      }),
    ).rejects.toThrow();

    expect(rpc.startRecordingSession).not.toHaveBeenCalled();
    expect(rpc.cancelRecording).not.toHaveBeenCalled();
    expect(mockMicCapture.stop).toHaveBeenCalled();
    expect(mockSystemCapture.stop).toHaveBeenCalled();
    expect(mockPipeline.stop).toHaveBeenCalled();
    expect(manager.getSessionId()).toBeNull();
  });

  it("releases devices before opening files when mic capture fails", async () => {
    mockMicCapture.start.mockRejectedValue(
      new DOMException("Permission denied", "NotAllowedError"),
    );

    const manager = new AudioCaptureManager(rpc);

    await expect(
      manager.start({
        micEnabled: true,
        systemAudioEnabled: false,
      }),
    ).rejects.toThrow();

    expect(rpc.startRecordingSession).not.toHaveBeenCalled();
    expect(rpc.cancelRecording).not.toHaveBeenCalled();
    expect(mockPipeline.stop).toHaveBeenCalled();
    expect(manager.getSessionId()).toBeNull();
  });

  it("waits for mic writes before canceling when the second pipeline connection fails", async () => {
    let discarded!: () => void;
    mockChunkWriter.discard.mockImplementationOnce(() => new Promise<void>((resolve) => { discarded = resolve; }));
    mockPipeline.addTrack.mockImplementationOnce(() => {}).mockImplementationOnce(() => {
      throw new Error("System capture failed");
    });
    const manager = new AudioCaptureManager(rpc);
    const start = manager.start({ micEnabled: true, systemAudioEnabled: true });
    // Attach the rejection handler immediately, before driving the cleanup.
    const rejection = expect(start).rejects.toThrow("System capture failed");
    await vi.waitFor(() => expect(mockChunkWriter.discard).toHaveBeenCalledOnce());
    expect(rpc.cancelRecording).not.toHaveBeenCalled();
    discarded();
    await rejection;
    expect(rpc.cancelRecording).toHaveBeenCalledOnce();
  });

  it("keeps the first 256 ms while files open and the final partial block on immediate stop", async () => {
    const manager = new AudioCaptureManager(rpc);
    mockMicCapture.start.mockImplementationOnce(async () => {
      expect(mockPipeline.addTrack).not.toHaveBeenCalled();
      expect(rpc.startRecordingSession).not.toHaveBeenCalled();
      vi.mocked(performance.now).mockReturnValue(2000);
      return { getTracks: () => [] };
    });
    const emit = (marker: number, frames: number) => {
      const samples = new Int16Array(frames).fill(marker);
      mockPipeline.addTrack.mock.calls[0]?.[3]?.(samples.buffer);
    };
    rpc.startRecordingSession.mockImplementationOnce(async () => {
      // Three 4096-frame worklet messages at 48 kHz during file setup.
      for (const marker of [1, 2, 3]) emit(marker, 4096);
      vi.mocked(performance.now).mockReturnValue(2256);
      expect(mockChunkWriter.enqueue).not.toHaveBeenCalled();
      return { success: true };
    });
    mockPipeline.finish.mockImplementationOnce(async () => {
      emit(4, 128);
      return [];
    });

    await manager.start({ micEnabled: true, systemAudioEnabled: false });
    const elapsed = manager.getElapsedMs();
    await manager.stop();
    expect(mockChunkWriter.enqueue.mock.calls.map(([, , pcm]) => new Int16Array(pcm)[0]))
      .toEqual([1, 2, 3, 4]);
    expect(elapsed).toBe(256);
  });

  it("immediately releases a pending mic on abort and rolls back a late successful open", async () => {
    const manager = new AudioCaptureManager(rpc);
    const controller = new AbortController();
    rpc.startRecordingSession.mockImplementationOnce(async () => {
      const emit = mockPipeline.addTrack.mock.calls[0]?.[3];
      emit(new ArrayBuffer(8192));
      controller.abort();
      expect(mockMicCapture.stop).toHaveBeenCalledOnce();
      expect(mockPipeline.stop).toHaveBeenCalledOnce();
      expect(rpc.cancelRecording).not.toHaveBeenCalled();
      emit(new ArrayBuffer(8192));
      return { success: true };
    });
    await expect(manager.start({
      micEnabled: true, systemAudioEnabled: false, signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(mockChunkWriter.enqueue).not.toHaveBeenCalled();
    expect(mockMicCapture.stop).toHaveBeenCalledOnce();
    expect(rpc.cancelRecording).toHaveBeenCalledOnce();
    expect(manager.getElapsedMs()).toBe(0);
  });

  it("fails visibly instead of dropping initial speech when file setup exceeds the buffer", async () => {
    const manager = new AudioCaptureManager(rpc);
    rpc.startRecordingSession.mockImplementationOnce(async () => {
      const emit = mockPipeline.addTrack.mock.calls[0]?.[3];
      for (let i = 0; i < 118; i++) emit(new ArrayBuffer(8192)); // >10 s at 48 kHz
      expect(mockMicCapture.stop).toHaveBeenCalledOnce();
      return { success: true };
    });
    await expect(manager.start({ micEnabled: true, systemAudioEnabled: false }))
      .rejects.toThrow("Opening recording files took too long");
    expect(mockChunkWriter.enqueue).not.toHaveBeenCalled();
    expect(rpc.cancelRecording).toHaveBeenCalledOnce();
    expect(manager.getSessionId()).toBeNull();
  });

  it("discards pending speech if storage rejects the session", async () => {
    const manager = new AudioCaptureManager(rpc);
    rpc.startRecordingSession.mockImplementationOnce(async () => {
      mockPipeline.addTrack.mock.calls[0]?.[3](new ArrayBuffer(8192));
      return { success: false };
    });
    await expect(manager.start({ micEnabled: true, systemAudioEnabled: false }))
      .rejects.toThrow("Could not create the recording files");
    expect(mockChunkWriter.enqueue).not.toHaveBeenCalled();
    expect(mockMicCapture.stop).toHaveBeenCalledOnce();
    expect(rpc.cancelRecording).not.toHaveBeenCalled();
  });

  it("starts successfully with mic only", async () => {
    const manager = new AudioCaptureManager(rpc);

    const sessionId = await manager.start({
      micEnabled: true,
      systemAudioEnabled: false,
    });

    expect(sessionId).toBe("test-session-id");
    expect(rpc.startRecordingSession).toHaveBeenCalledOnce();
    expect(rpc.cancelRecording).not.toHaveBeenCalled();
  });

  it("starts successfully with system audio only", async () => {
    const manager = new AudioCaptureManager(rpc);

    const sessionId = await manager.start({
      micEnabled: false,
      systemAudioEnabled: true,
    });

    expect(sessionId).toBe("test-session-id");
    expect(rpc.cancelRecording).not.toHaveBeenCalled();
  });

  it("starts both tracks together after display and storage are ready", async () => {
    const manager = new AudioCaptureManager(rpc);
    rpc.startRecordingSession.mockImplementationOnce(async () => {
      expect(mockSystemCapture.start).toHaveBeenCalledOnce();
      expect(mockPipeline.addTrack).not.toHaveBeenCalled();
      vi.mocked(performance.now).mockReturnValue(2000);
      return { success: true };
    });

    const sessionId = await manager.start({
      micEnabled: true,
      systemAudioEnabled: true,
    });

    expect(sessionId).toBe("test-session-id");
    expect(mockPipeline.addTrack).toHaveBeenCalledTimes(2);
    expect(manager.getElapsedMs()).toBe(0);
    expect(rpc.startRecordingSession).toHaveBeenCalledWith(
      expect.objectContaining({
        tracks: [
          { trackKind: "mic", channels: 1 },
          { trackKind: "system", channels: 2 },
        ],
      }),
    );
  });

  it("stop() finalizes the recording and resets state", async () => {
    const manager = new AudioCaptureManager(rpc);

    await manager.start({
      micEnabled: true,
      systemAudioEnabled: false,
    });

    const metadata = await manager.stop();

    expect(mockChunkWriter.flush).toHaveBeenCalledOnce();
    expect(rpc.finalizeRecording).toHaveBeenCalledOnce();
    expect(metadata).toBeDefined();
    expect(manager.getSessionId()).toBeNull();
  });

  it("aborting a pending microphone prompt skips display capture and file creation", async () => {
    const controller = new AbortController();
    mockMicCapture.start.mockImplementationOnce(async () => {
      controller.abort(new Error("cancelled"));
      return { getTracks: () => [] };
    });
    const manager = new AudioCaptureManager(rpc);
    await expect(manager.start({
      micEnabled: true, systemAudioEnabled: true, signal: controller.signal,
    })).rejects.toThrow("cancelled");
    expect(mockMicCapture.start).toHaveBeenCalledWith(undefined, controller.signal);
    expect(mockSystemCapture.start).not.toHaveBeenCalled();
    expect(rpc.startRecordingSession).not.toHaveBeenCalled();
    expect(mockMicCapture.stop).toHaveBeenCalledOnce();
  });

  it("forwards the startup signal to display capture and releases the open mic on cancellation", async () => {
    const controller = new AbortController();
    mockSystemCapture.start.mockImplementationOnce(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    const manager = new AudioCaptureManager(rpc);
    await expect(manager.start({
      micEnabled: true, systemAudioEnabled: true, signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(mockSystemCapture.start).toHaveBeenCalledWith(controller.signal);
    expect(mockMicCapture.stop).toHaveBeenCalledOnce();
    expect(rpc.startRecordingSession).not.toHaveBeenCalled();
  });

  it("accepts the last PCM until the worklet confirms finish, then drains writes", async () => {
    const manager = new AudioCaptureManager(rpc);
    await manager.start({ micEnabled: true, systemAudioEnabled: false });
    const pcm = mockPipeline.addTrack.mock.calls[0]?.[3];
    if (!pcm) throw new Error("Missing PCM handler");
    let finish!: () => void;
    mockPipeline.finish.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve([]);
    }));
    const pending = manager.stop();
    expect(mockPipeline.stop).not.toHaveBeenCalled();
    expect(mockChunkWriter.flush).not.toHaveBeenCalled();
    const tail = new ArrayBuffer(256);
    pcm(tail);
    expect(mockChunkWriter.enqueue).toHaveBeenCalledWith("test-session-id", "mic", tail);
    finish();
    await pending;
    pcm(tail);
    expect(mockChunkWriter.enqueue).toHaveBeenCalledOnce();
    expect(mockPipeline.stop).toHaveBeenCalledOnce();
    expect(mockChunkWriter.flush).toHaveBeenCalledOnce();
    expect(rpc.finalizeRecording).toHaveBeenCalledOnce();
  });

  it("joins repeated stop requests without cancelling a save in progress", async () => {
    const manager = new AudioCaptureManager(rpc);
    await manager.start({ micEnabled: true, systemAudioEnabled: false });
    const [first, second] = await Promise.all([manager.stop(), manager.stop(), manager.cancel()]);
    expect(first).toBe(second);
    expect(mockPipeline.stop).toHaveBeenCalledOnce();
    expect(rpc.finalizeRecording).toHaveBeenCalledOnce();
    expect(rpc.cancelRecording).not.toHaveBeenCalled();
  });

  it("reports a missing tail but saves the available audio", async () => {
    const manager = new AudioCaptureManager(rpc);
    const warning = vi.fn();
    manager.onError(warning);
    await manager.start({ micEnabled: true, systemAudioEnabled: false });
    mockPipeline.finish.mockResolvedValueOnce(["mic"]);
    await manager.stop();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("end of the recording"));
    expect(rpc.finalizeRecording).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ incompleteAudio: true }));
    expect(mockPipeline.stop).toHaveBeenCalledOnce();
  });

  it.each(["initialize", "preflight", "start"] as const)("releases resources after %s failure", async (step) => {
    const manager = new AudioCaptureManager(rpc);
    const failure = new Error("failed");
    if (step === "initialize") mockPipeline.initialize.mockRejectedValueOnce(failure);
    if (step === "preflight") rpc.checkSystemAudioPermission.mockRejectedValueOnce(failure);
    if (step === "start") rpc.startRecordingSession.mockRejectedValueOnce(failure);
    await expect(manager.start({
      micEnabled: true, systemAudioEnabled: true, nativeSystemAudio: true,
    })).rejects.toBe(failure);
    expect(manager.getSessionId()).toBeNull();
    expect(mockPipeline.stop).toHaveBeenCalledOnce();
    expect(mockMicCapture.stop).toHaveBeenCalledOnce();
    expect(rpc.cancelRecording).not.toHaveBeenCalled();
  });

  it("stop waits for the writer to drain before finalizing the files", async () => {
    let drained!: () => void;
    mockChunkWriter.flush.mockImplementationOnce(() => new Promise<void>((resolve) => { drained = resolve; }));
    const manager = new AudioCaptureManager(rpc);
    await manager.start({ micEnabled: true, systemAudioEnabled: true });
    const stop = manager.stop();
    expect(rpc.finalizeRecording).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mockChunkWriter.flush).toHaveBeenCalledOnce());
    drained();
    await stop;
    expect(rpc.finalizeRecording).toHaveBeenCalledOnce();
  });

  it("cancel waits for discard before deleting files and ignores late PCM callbacks", async () => {
    let discarded!: () => void;
    mockChunkWriter.discard.mockImplementationOnce(() => new Promise<void>((resolve) => { discarded = resolve; }));
    const manager = new AudioCaptureManager(rpc);
    await manager.start({ micEnabled: true, systemAudioEnabled: true });
    const [trackCall] = mockPipeline.addTrack.mock.calls;
    if (!trackCall) throw new Error("Track was not started");
    const pcmCallback = trackCall[3] as (pcm: ArrayBuffer) => void;
    const cancel = manager.cancel();
    expect(mockChunkWriter.discard).toHaveBeenCalledOnce();
    expect(rpc.cancelRecording).not.toHaveBeenCalled();
    pcmCallback(new ArrayBuffer(4));
    expect(mockChunkWriter.enqueue).not.toHaveBeenCalled();
    discarded();
    await cancel;
    expect(rpc.cancelRecording).toHaveBeenCalledOnce();
    pcmCallback(new ArrayBuffer(4));
    expect(mockChunkWriter.enqueue).not.toHaveBeenCalled();
  });

  it("stop() throws when no active session", async () => {
    const manager = new AudioCaptureManager(rpc);
    await expect(manager.stop()).rejects.toThrow("No active recording session");
  });

  it.each(["mic", "system"] as const)("上限トラック %s だけを止め、他トラックの PCM と保存を継続する", async (capped) => {
    const manager = new AudioCaptureManager(rpc);
    await manager.start({ micEnabled: true, systemAudioEnabled: true });
    const callbacks = new Map(mockPipeline.addTrack.mock.calls.map(([kind, , , callback]) => [kind, callback as (pcm: ArrayBuffer) => void]));
    manager.stopTrack(capped);
    manager.stopTrack(capped);
    expect(mockPipeline.stopTrack).toHaveBeenCalledExactlyOnceWith(capped);
    expect(mockMicCapture.stop).toHaveBeenCalledTimes(capped === "mic" ? 1 : 0);
    expect(mockSystemCapture.stop).toHaveBeenCalledTimes(capped === "system" ? 1 : 0);
    const cappedCallback = callbacks.get(capped);
    const remaining = capped === "mic" ? "system" : "mic";
    const remainingCallback = callbacks.get(remaining);
    if (!cappedCallback || !remainingCallback) throw new Error("Both producers must be started");
    cappedCallback(new ArrayBuffer(4));
    remainingCallback(new ArrayBuffer(4));
    expect(mockChunkWriter.enqueue).toHaveBeenCalledExactlyOnceWith("test-session-id", remaining, expect.any(ArrayBuffer));
    expect(rpc.finalizeRecording).not.toHaveBeenCalled();
    mockChunkWriter.getChunkCounts.mockReturnValue({ mic: 3, system: 4 });
    await manager.stop();
    expect(rpc.finalizeRecording).toHaveBeenCalledWith(expect.objectContaining({ totalChunks: { mic: 3, system: 4 } }));
  });

  it("cancel() is safe to call when no active session", async () => {
    const manager = new AudioCaptureManager(rpc);
    await expect(manager.cancel()).resolves.not.toThrow();
    expect(rpc.cancelRecording).not.toHaveBeenCalled();
  });

  it("cancel() stops recording and cleans up", async () => {
    const manager = new AudioCaptureManager(rpc);

    await manager.start({
      micEnabled: true,
      systemAudioEnabled: true,
    });

    await manager.cancel();

    expect(rpc.cancelRecording).toHaveBeenCalledWith({
      sessionId: "test-session-id",
    });
    expect(mockPipeline.stop).toHaveBeenCalled();
    expect(mockMicCapture.stop).toHaveBeenCalled();
    expect(mockSystemCapture.stop).toHaveBeenCalled();
    expect(manager.getSessionId()).toBeNull();
  });

  it("registers onTrackEnded BEFORE calling systemCapture.start()", async () => {
    const callOrder: string[] = [];
    mockSystemCapture.onTrackEnded.mockImplementation(() => {
      callOrder.push("onTrackEnded");
    });
    mockSystemCapture.start.mockImplementation(async () => {
      callOrder.push("start");
      return { getTracks: () => [] };
    });

    const manager = new AudioCaptureManager(rpc);
    await manager.start({
      micEnabled: false,
      systemAudioEnabled: true,
    });

    expect(callOrder).toEqual(["onTrackEnded", "start"]);
  });

  it("onTrackEnded callback reports which track ended", async () => {
    const manager = new AudioCaptureManager(rpc);
    const trackEndedSpy = vi.fn();
    manager.onTrackEnded(trackEndedSpy);

    // Capture the callback that AudioCaptureManager passes to systemCapture.onTrackEnded
    let capturedCallback: (() => void) | undefined;
    mockSystemCapture.onTrackEnded.mockImplementation(
      (cb: () => void) => {
        capturedCallback = cb;
      },
    );

    await manager.start({
      micEnabled: false,
      systemAudioEnabled: true,
    });

    // Simulate track ended
    capturedCallback?.();

    expect(trackEndedSpy).toHaveBeenCalledWith("system");
  });

  it("registers onTrackEnded BEFORE calling micCapture.start()", async () => {
    const callOrder: string[] = [];
    mockMicCapture.onTrackEnded.mockImplementation(() => {
      callOrder.push("onTrackEnded");
    });
    mockMicCapture.start.mockImplementation(async () => {
      callOrder.push("start");
      return { getTracks: () => [] };
    });

    const manager = new AudioCaptureManager(rpc);
    await manager.start({
      micEnabled: true,
      systemAudioEnabled: false,
    });

    expect(callOrder).toEqual(["onTrackEnded", "start"]);
  });

  it("mic onTrackEnded callback reports the mic track ended", async () => {
    const manager = new AudioCaptureManager(rpc);
    const trackEndedSpy = vi.fn();
    manager.onTrackEnded(trackEndedSpy);

    // Capture the callback that AudioCaptureManager passes to micCapture.onTrackEnded
    let capturedCallback: (() => void) | undefined;
    mockMicCapture.onTrackEnded.mockImplementation((cb: () => void) => {
      capturedCallback = cb;
    });

    await manager.start({
      micEnabled: true,
      systemAudioEnabled: false,
    });

    // Simulate the mic device being unplugged mid-recording
    capturedCallback?.();

    expect(trackEndedSpy).toHaveBeenCalledWith("mic");
  });

  it.each(["live", "flush"])("marks a %s chunk failure only on the affected recording", async (when) => {
    const manager = new AudioCaptureManager(rpc);
    const warning = vi.fn();
    manager.onError(warning);
    const options = { micEnabled: true, systemAudioEnabled: false };
    await manager.start(options);
    const fail = () => mockChunkWriter.onError("chunk_write_failed");
    if (when === "live") fail();
    else mockChunkWriter.flush.mockImplementationOnce(async () => fail());
    await manager.stop();
    expect(warning).toHaveBeenCalledExactlyOnceWith("chunk_write_failed");
    expect(rpc.finalizeRecording).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ incompleteAudio: true }));

    await manager.start(options);
    await manager.stop();
    expect(rpc.finalizeRecording.mock.calls[1]?.[0]).not.toHaveProperty("incompleteAudio");
  });

  it("getTotalBytes delegates to ChunkWriter", async () => {
    mockChunkWriter.getTotalBytes.mockReturnValue(4096);

    const manager = new AudioCaptureManager(rpc);
    await manager.start({
      micEnabled: true,
      systemAudioEnabled: false,
    });

    expect(manager.getTotalBytes()).toBe(4096);
  });

  it("getTotalBytes returns 0 when no chunkWriter exists", () => {
    const manager = new AudioCaptureManager(rpc);
    expect(manager.getTotalBytes()).toBe(0);
  });

  it("stop() passes chunk counts from ChunkWriter to finalizeRecording", async () => {
    mockChunkWriter.getChunkCounts.mockReturnValue({ mic: 5 });

    const manager = new AudioCaptureManager(rpc);
    await manager.start({
      micEnabled: true,
      systemAudioEnabled: false,
    });

    await manager.stop();

    expect(rpc.finalizeRecording).toHaveBeenCalledWith(
      expect.objectContaining({
        totalChunks: { mic: 5, system: 0 },
      }),
    );
  });

  it.each(["mic", "mixed", "system"])("opens native %s without a visible WebView or AudioContext", async (mode) => {
    const manager = new AudioCaptureManager(rpc);
    const nativeMic = mode === "system" ? undefined : { label: "Studio" };
    await manager.start({
      micEnabled: Boolean(nativeMic), systemAudioEnabled: mode !== "mic",
      nativeMic, nativeSystemAudio: mode !== "mic",
    });
    expect(mockPipeline.initialize).not.toHaveBeenCalled();
    expect(mockPipeline.addTrack).not.toHaveBeenCalled();
    expect(mockMicCapture.start).not.toHaveBeenCalled();
    expect(mockSystemCapture.start).not.toHaveBeenCalled();
    expect(rpc.startRecordingSession).toHaveBeenCalledWith(expect.objectContaining({
      nativeMic, nativeSystemAudio: mode !== "mic",
      config: expect.objectContaining({ sampleRate: 48000 }),
    }));
    await manager.stop();
    expect(rpc.finalizeRecording).toHaveBeenCalledOnce();
    expect(rpc.saveRecordingChunk).not.toHaveBeenCalled();
  });

  it.each([true, false])("revokes a pending native session before startup settles (late success=%s)", async (late) => {
    const controller = new AbortController();
    const manager = new AudioCaptureManager(rpc);
    rpc.startRecordingSession.mockImplementationOnce(async () => {
      controller.abort();
      expect(rpc.cancelRecording).toHaveBeenCalledExactlyOnceWith({ sessionId: "test-session-id" });
      if (!late) throw new Error("Native start cancelled");
      return { success: true, filePath: "/tmp/test" };
    });
    await expect(manager.start({
      signal: controller.signal, micEnabled: true, systemAudioEnabled: false, nativeMic: { label: null },
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(rpc.cancelRecording).toHaveBeenCalledTimes(late ? 2 : 1);
    expect(rpc.finalizeRecording).not.toHaveBeenCalled();
    expect(manager.getSessionId()).toBeNull();
  });

  it.each(["granted", "denied", "rejected"])(
    "releases a pending system audio check before retrying (late reply: %s)",
    async (reply) => {
      const manager = new AudioCaptureManager(rpc);
      const controller = new AbortController();
      const options = { micEnabled: true, systemAudioEnabled: true, nativeSystemAudio: true };
      const pending = Promise.withResolvers<{ ok: boolean }>();
      rpc.checkSystemAudioPermission.mockReturnValueOnce(pending.promise);
      const start = manager.start({ ...options, signal: controller.signal });
      await vi.waitFor(() => expect(rpc.checkSystemAudioPermission).toHaveBeenCalledOnce());
      controller.abort();
      await expect(start).rejects.toBe(controller.signal.reason);
      expect(manager.getSessionId()).toBeNull();
      expect(mockPipeline.stop).toHaveBeenCalledOnce();
      expect(mockChunkWriter.discard).toHaveBeenCalledOnce();
      expect(mockMicCapture.start).not.toHaveBeenCalled();
      expect(rpc.startRecordingSession).not.toHaveBeenCalled();
      expect(rpc.cancelRecording).not.toHaveBeenCalled();

      const retry = await manager.start(options);
      if (reply === "rejected") pending.reject(new Error("Old permission check failed"));
      else pending.resolve({ ok: reply === "granted" });
      await vi.dynamicImportSettled();
      expect(manager.getSessionId()).toBe(retry);
      expect(rpc.checkSystemAudioPermission).toHaveBeenCalledTimes(2);
      expect(mockMicCapture.start).toHaveBeenCalledOnce();
      expect(rpc.startRecordingSession).toHaveBeenCalledOnce();
      expect(mockPipeline.stop).toHaveBeenCalledOnce();
      expect(rpc.cancelRecording).not.toHaveBeenCalled();
      await manager.cancel();
    },
  );

  it("runs permission check before starting native system audio", async () => {
    const manager = new AudioCaptureManager(rpc);

    await manager.start({
      micEnabled: false,
      systemAudioEnabled: true,
      nativeSystemAudio: true,
    });

    expect(rpc.checkSystemAudioPermission).toHaveBeenCalledOnce();
    expect(rpc.startRecordingSession).toHaveBeenCalledWith(
      expect.objectContaining({ nativeSystemAudio: true }),
    );
    // System audio via getDisplayMedia should NOT be started for native capture
    expect(mockSystemCapture.start).not.toHaveBeenCalled();
  });

  it("throws when native system audio permission check fails", async () => {
    rpc.checkSystemAudioPermission.mockResolvedValue({
      ok: false,
      reason: "Screen Recording permission required",
    });

    const manager = new AudioCaptureManager(rpc);

    await expect(
      manager.start({
        micEnabled: false,
        systemAudioEnabled: true,
        nativeSystemAudio: true,
      }),
    ).rejects.toThrow("System audio capture permission denied");

    expect(rpc.startRecordingSession).not.toHaveBeenCalled();
  });

  it("skips permission check when not using native system audio", async () => {
    const manager = new AudioCaptureManager(rpc);

    await manager.start({
      micEnabled: false,
      systemAudioEnabled: true,
      nativeSystemAudio: false,
    });

    expect(rpc.checkSystemAudioPermission).not.toHaveBeenCalled();
    expect(mockSystemCapture.start).toHaveBeenCalled();
  });
});
