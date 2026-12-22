import type { AudioDevice } from "@shared/types.js";
import { DEFAULT_SAMPLE_RATE } from "@shared/constants.js";
import { MIC_UNAVAILABLE_ERROR } from "../lib/audioPreferences.js";
import { releaseLateStream, waitForStartup } from "./waitForStartup.js";
import { TrackEndedWatcher } from "./TrackEndedWatcher.js";

export class MicrophoneCapture {
  private stream: MediaStream | null = null;
  private readonly trackEndedWatcher = new TrackEndedWatcher();

  async start(deviceId?: string, signal?: AbortSignal): Promise<MediaStream> {
    signal?.throwIfAborted();
    const constraints: MediaStreamConstraints = {
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        sampleRate: DEFAULT_SAMPLE_RATE,
        channelCount: 1,
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    };

    const pending = navigator.mediaDevices.getUserMedia(constraints);
    try {
      const stream = await waitForStartup(pending, signal);
      signal?.throwIfAborted();
      this.stream = stream;
    } catch (error) {
      if (signal?.aborted) {
        releaseLateStream(pending);
        throw signal.reason;
      }
      if (deviceId && error instanceof Error &&
          (error.name === "OverconstrainedError" || error.name === "NotFoundError")) {
        throw new Error(MIC_UNAVAILABLE_ERROR, { cause: error });
      }
      throw error;
    }

    // Validate that an audio track was actually captured (the device may
    // have been disconnected in the window between permission grant and
    // track creation).
    if (this.stream.getAudioTracks().length === 0) {
      this.stop();
      throw new Error(
        "No audio tracks available. The selected microphone may have been disconnected.",
      );
    }

    // Some webviews ignore exact constraints. Reject a known mismatch before
    // any PCM reaches the recording pipeline. Default aliases follow the OS.
    const actual = this.stream.getAudioTracks()[0]?.getSettings?.().deviceId;
    if (deviceId && deviceId !== "default" && deviceId !== "communications" && actual && actual !== deviceId) {
      this.stop();
      throw new Error(MIC_UNAVAILABLE_ERROR);
    }

    // Listen for track ended events (e.g. device unplugged, OS revokes access)
    this.trackEndedWatcher.attach(this.stream.getAudioTracks());

    return this.stream;
  }

  onTrackEnded(callback: () => void): void {
    this.trackEndedWatcher.onEnded(callback);
  }

  stop(): void {
    if (this.stream) {
      this.trackEndedWatcher.detach(this.stream.getTracks());
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
  }

  static async enumerateDevices(requestAccess = false): Promise<AudioDevice[]> {
    // Some webviews expose physical inputs only while a stream is active.
    // Only the explicit permission action may open one. Never save samples.
    const probe = requestAccess ? await navigator.mediaDevices.getUserMedia({ audio: true }) : null;
    const release = () => probe?.getTracks().forEach((track) => track.stop());
    // Enumeration may suspend if the window is hidden during the prompt.
    const timeout = probe ? setTimeout(release, 3000) : undefined;
    let devices: MediaDeviceInfo[];
    try {
      devices = await navigator.mediaDevices.enumerateDevices();
    } finally {
      clearTimeout(timeout);
      release();
    }
    return devices
      .filter((d) => d.kind === "audioinput")
      .map((d) => ({
        deviceId: d.deviceId,
        label: d.label,
        kind: "audioinput" as const,
        isDefault: d.deviceId === "default",
      }));
  }
}
