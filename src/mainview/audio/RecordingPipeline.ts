import type { TrackKind } from "@shared/types.js";

const FINISH_TIMEOUT_MS = 1000;

// Web Audio startup can stay pending in a hidden window. Stop waiting on
// cancellation so the manager can close the context and release the session.
async function waitForStartup(pending: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return pending;
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    await Promise.race([pending, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

type TrackState = {
  finish?: (saved: boolean) => void;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  worklet: AudioWorkletNode;
  silentGain: GainNode;
};

export class RecordingPipeline {
  private audioContext: AudioContext | null = null;
  private tracks = new Map<TrackKind, TrackState>();

  onWorkletError?: (trackKind: TrackKind) => void;

  async initialize(sampleRate: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    this.audioContext = new AudioContext({ sampleRate });
    // The AudioContext may be created in "suspended" state when the user
    // gesture chain is broken by an async gap (e.g. dynamic import).
    // Explicitly resume to ensure audio processing works.
    if (this.audioContext.state === "suspended") {
      try {
        await waitForStartup(this.audioContext.resume(), signal);
      } catch (e) {
        signal?.throwIfAborted();
        throw new Error(
          `AudioContext の起動に失敗しました: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    signal?.throwIfAborted();
    if (this.audioContext.state !== "running") {
      throw new Error(
        `AudioContext が running 状態になりませんでした: ${this.audioContext.state}`,
      );
    }
    const workletUrl = new URL(
      "./worklets/pcm-recorder.worklet.js",
      import.meta.url,
    ).href;
    await waitForStartup(this.audioContext.audioWorklet.addModule(workletUrl), signal);
  }

  addTrack(
    trackKind: TrackKind,
    stream: MediaStream,
    channels: number,
    onPcmData: (data: ArrayBuffer) => void,
  ): void {
    if (!this.audioContext) {
      throw new Error("RecordingPipeline not initialized");
    }

    const source = this.audioContext.createMediaStreamSource(stream);

    const analyser = this.audioContext.createAnalyser();
    analyser.fftSize = 2048;

    const worklet = new AudioWorkletNode(
      this.audioContext,
      "pcm-recorder",
      {
        channelCount: channels,
        channelCountMode: "explicit",
        processorOptions: { channelCount: channels },
      },
    );

    worklet.addEventListener("processorerror", (event) => {
      console.error(`[RecordingPipeline] Worklet error for ${trackKind}:`, event);
      this.onWorkletError?.(trackKind);
    });

    // Silent gain to keep the audio graph active without audible output
    const silentGain = this.audioContext.createGain();
    silentGain.gain.value = 0;

    // Chain: source → analyser → worklet → silentGain → destination
    source.connect(analyser);
    analyser.connect(worklet);
    worklet.connect(silentGain);
    silentGain.connect(this.audioContext.destination);

    const track: TrackState = { source, analyser, worklet, silentGain };
    worklet.port.onmessage = ({ data }: MessageEvent<ArrayBuffer | "finished">) => {
      if (data === "finished") track.finish?.(true);
      else onPcmData(data);
    };
    this.tracks.set(trackKind, track);
  }

  getAnalyserForTrack(trackKind: TrackKind): AnalyserNode | null {
    return this.tracks.get(trackKind)?.analyser ?? null;
  }

  // Ask all active processors to stop at once, before detaching their ports.
  // A suspended audio context must not prevent saving the other tracks.
  async finish(): Promise<TrackKind[]> {
    const results = await Promise.all(Array.from(this.tracks, ([kind, track]) =>
      new Promise<TrackKind | null>((resolve) => {
        const timer = setTimeout(() => track.finish?.(false), FINISH_TIMEOUT_MS);
        track.finish = (saved) => {
          clearTimeout(timer);
          delete track.finish;
          resolve(saved ? null : kind);
        };
        track.worklet.port.postMessage("finish");
      }),
    ));
    return results.filter((kind): kind is TrackKind => kind !== null);
  }

  stop(): void {
    for (const trackKind of this.tracks.keys()) this.stopTrack(trackKind);

    if (this.audioContext) {
      this.audioContext.close();
      this.audioContext = null;
    }
  }

  stopTrack(trackKind: TrackKind): void {
    const track = this.tracks.get(trackKind);
    if (!track) return;
    track.finish?.(false);
    track.worklet.port.onmessage = null;
    track.worklet.port.close();
    track.worklet.disconnect();
    track.analyser.disconnect();
    track.source.disconnect();
    track.silentGain.disconnect();
    this.tracks.delete(trackKind);
  }

  getSampleRate(): number {
    if (!this.audioContext) {
      throw new Error("RecordingPipeline not initialized");
    }
    return this.audioContext.sampleRate;
  }
}
