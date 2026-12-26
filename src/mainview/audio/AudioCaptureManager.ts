import { nanoid } from "nanoid";
import type { NativeMicrophone, RecordingConfig, RecordingMetadata, TrackKind } from "@shared/types.js";
import { DEFAULT_SAMPLE_RATE, DEFAULT_BIT_DEPTH } from "@shared/constants.js";
import { MicrophoneCapture } from "./MicrophoneCapture.js";
import { SystemAudioCapture } from "./SystemAudioCapture.js";
import { RecordingPipeline } from "./RecordingPipeline.js";
import { waitForStartup } from "./waitForStartup.js";
import { ChunkWriter } from "./ChunkWriter.js";
import type { rpc } from "../rpc.js";

// Retain up to 10 seconds of mono PCM, with a hard cap for high-rate devices.
const MAX_STARTUP_SECONDS = 10;
const MAX_STARTUP_BYTES = 4 * 1024 * 1024;

type RpcRequest = Pick<
  typeof rpc.request,
  | "checkSystemAudioPermission"
  | "startRecordingSession"
  | "saveRecordingChunk"
  | "finalizeRecording"
  | "cancelRecording"
>;

interface CaptureOptions {
  meeting?: boolean;
  signal?: AbortSignal;
  micDeviceId?: string;
  micEnabled: boolean;
  systemAudioEnabled: boolean;
  nativeSystemAudio?: boolean;
  nativeMic?: NativeMicrophone;
}

export class AudioCaptureManager {
  private pipeline: RecordingPipeline;
  private micCapture: MicrophoneCapture;
  private systemCapture: SystemAudioCapture;
  private sessionId: string | null = null;
  private chunkWriter: ChunkWriter | null = null;
  private finalizing: Promise<RecordingMetadata> | null = null;
  private startTime: number | null = null;
  private currentConfig: RecordingConfig | null = null;
  private activeTracks: Array<{ trackKind: TrackKind; channels: number }> = [];
  private onTrackEndedCallback: ((trackKind: TrackKind) => void) | null = null;
  private onErrorCallback: ((reason: string) => void) | null = null;
  private usingNativeSystemAudio = false;
  private acceptingChunks = false;
  private incompleteAudio = false;
  private stoppedTracks = new Set<TrackKind>();

  constructor(private rpcRequest: RpcRequest) {
    this.pipeline = new RecordingPipeline();
    this.micCapture = new MicrophoneCapture();
    // systemCapture は start() 時に実際のサンプルレートで初期化する
    this.systemCapture = new SystemAudioCapture(DEFAULT_SAMPLE_RATE, 2);
  }

  onTrackEnded(callback: (trackKind: TrackKind) => void): void {
    this.onTrackEndedCallback = callback;
  }

  onError(callback: (reason: string) => void): void {
    this.onErrorCallback = callback;
  }

  async start(config: CaptureOptions): Promise<string> {
    if (this.sessionId) throw new Error("Recording session already active");
    this.sessionId = nanoid();
    this.startTime = null;
    this.activeTracks = [];
    this.usingNativeSystemAudio = config.nativeSystemAudio ?? false;
    this.acceptingChunks = true;
    this.incompleteAudio = false;
    this.stoppedTracks.clear();
    const sessionId = this.sessionId;

    this.chunkWriter = new ChunkWriter({
      saveChunk: (data) => this.rpcRequest.saveRecordingChunk(data),
      onError: (reason) => {
        if (this.sessionId !== sessionId) return;
        this.incompleteAudio = true;
        this.onErrorCallback?.(reason);
      },
    });

    let started = false;
    let pendingCancellation: Promise<boolean> | undefined;
    const abortNative = () => {
      // Native acquisition can be waiting on an OS prompt. Revoke the
      // opening session immediately, then settle it before allowing a retry.
      pendingCancellation = this.rpcRequest.cancelRecording({ sessionId })
        .then(({ success }) => success, () => false);
    };
    const pendingMic: ArrayBuffer[] = [];
    let released = false;
    const abortStartup = () => {
      if (released) return;
      released = true;
      pendingMic.length = 0;
      this.releaseCapture();
    };
    try {
      const recordingConfig = await this.prepare(config);
      config.signal?.throwIfAborted();

      // Never open files or start native capture while a device prompt is pending.
      const streams = new Map<TrackKind, MediaStream>();
      if (config.micEnabled && !config.nativeMic) {
        this.micCapture.onTrackEnded(() => this.onTrackEndedCallback?.("mic"));
        streams.set("mic", await this.micCapture.start(config.micDeviceId, config.signal));
        config.signal?.throwIfAborted();
      }
      if (config.systemAudioEnabled && !this.usingNativeSystemAudio) {
        this.systemCapture.onTrackEnded(() => this.onTrackEndedCallback?.("system"));
        streams.set("system", await this.systemCapture.start(config.signal));
        config.signal?.throwIfAborted();
      }

      this.pipeline.onWorkletError = (kind) => {
        if (this.sessionId !== sessionId || this.stoppedTracks.has(kind)) return;
        this.stopTrack(kind);
        this.onTrackEndedCallback?.(kind);
      };

      // Start a lone mic as soon as access is granted. For mixed recordings
      // keep both inputs on the same timeline after native capture is ready.
      const micOnly = config.micEnabled && !config.nativeMic && !config.systemAudioEnabled;
      const limit = Math.min(
        MAX_STARTUP_BYTES,
        recordingConfig.sampleRate * Int16Array.BYTES_PER_ELEMENT * MAX_STARTUP_SECONDS,
      );
      let bufferedBytes = 0;
      const connectTracks = () => {
        this.startTime = performance.now();
        for (const { trackKind, channels } of this.activeTracks) {
          const stream = streams.get(trackKind);
          if (!stream) continue; // Native system audio is recorded by Bun.
          this.pipeline.addTrack(trackKind, stream, channels, (data) => {
            if (!this.acceptingChunks || this.sessionId !== sessionId || this.stoppedTracks.has(trackKind)) return;
            if (started) {
              void this.chunkWriter?.enqueue(sessionId, trackKind, data);
            } else if (data.byteLength > 0) {
              bufferedBytes += data.byteLength;
              if (bufferedBytes > limit) abortStartup();
              else pendingMic.push(data);
            }
          });
        }
      };
      if (micOnly) connectTracks();
      config.signal?.addEventListener("abort", abortStartup, { once: true });
      if (config.nativeMic) config.signal?.addEventListener("abort", abortNative, { once: true });
      const result = await this.rpcRequest.startRecordingSession({
        sessionId,
        ...(config.meeting ? { meeting: true } : {}),
        config: recordingConfig,
        tracks: this.activeTracks,
        nativeSystemAudio: this.usingNativeSystemAudio,
        nativeMic: config.nativeMic,
      });
      if (!result.success) throw new Error("Could not create the recording files.");
      started = true;
      config.signal?.throwIfAborted();
      if (bufferedBytes > limit) {
        throw new Error("Opening recording files took too long. Check your recording folder and try again.");
      }
      if (micOnly) {
        for (const data of pendingMic) void this.chunkWriter.enqueue(sessionId, "mic", data);
        pendingMic.length = 0;
      } else {
        connectTracks();
      }
      return sessionId;
    } catch (err) {
      abortStartup();
      await this.chunkWriter.discard();
      this.chunkWriter = null;
      this.sessionId = null;
      const cancelled = await pendingCancellation;
      // The opening RPC may have succeeded after a cancellation overtook it.
      if (started || cancelled === false) {
        const result = await this.rpcRequest.cancelRecording({ sessionId });
        if (!result.success) throw new Error("Could not cancel the recording session.");
      }
      if (pendingCancellation) config.signal?.throwIfAborted();
      throw err;
    } finally {
      config.signal?.removeEventListener("abort", abortStartup);
      config.signal?.removeEventListener("abort", abortNative);
    }
  }

  private async prepare(config: CaptureOptions): Promise<RecordingConfig> {
    // A hidden WKWebView can suspend AudioContext.resume indefinitely.
    // Native tracks already produce PCM at the requested sample rate.
    const webAudio = (config.micEnabled && !config.nativeMic) ||
      (config.systemAudioEnabled && !this.usingNativeSystemAudio);
    if (webAudio) await this.pipeline.initialize(DEFAULT_SAMPLE_RATE, config.signal);
    config.signal?.throwIfAborted();

    // AudioContext が要求通りのサンプルレートで動作しない場合がある
    // （特に Windows の WebView2 環境）。WAV ヘッダには実際のレートを使う。
    const actualSampleRate = webAudio ? this.pipeline.getSampleRate() : DEFAULT_SAMPLE_RATE;
    if (actualSampleRate !== DEFAULT_SAMPLE_RATE) {
      console.warn(
        `[AudioCaptureManager] AudioContext のサンプルレートが要求値と異なります: ` +
          `要求=${DEFAULT_SAMPLE_RATE}, 実際=${actualSampleRate}`,
      );
    }

    // システムオーディオキャプチャを実際のサンプルレートで再作成し、
    // getDisplayMedia の audio constraints と AudioContext のレートを一致させる
    this.systemCapture = new SystemAudioCapture(actualSampleRate, 2);

    // Build tracks list
    const tracks: Array<{ trackKind: TrackKind; channels: number }> = [];
    if (config.micEnabled) {
      tracks.push({ trackKind: "mic", channels: 1 });
    }
    if (config.systemAudioEnabled) {
      tracks.push({ trackKind: "system", channels: 2 });
    }
    this.activeTracks = tracks;

    const recordingConfig: RecordingConfig = {
      sampleRate: actualSampleRate,
      channels: 2,
      bitDepth: DEFAULT_BIT_DEPTH,
      micEnabled: config.micEnabled,
      systemAudioEnabled: config.systemAudioEnabled,
      micDeviceId: config.micDeviceId ?? null,
    };
    this.currentConfig = recordingConfig;

    // プリフライトチェック: ネイティブキャプチャの権限・環境を確認。
    // エラーメッセージはバックエンドがプラットフォーム適切な hint を返す。
    if (this.usingNativeSystemAudio) {
      const permCheck = await waitForStartup(this.rpcRequest.checkSystemAudioPermission({}), config.signal);
      if (!permCheck.ok) {
        const reason = permCheck.reason ?? "Unknown reason";
        const hint = permCheck.hint ? ` ${permCheck.hint}` : "";
        throw new Error(
          `System audio capture permission denied: ${reason}.${hint}`,
        );
      }
    }

    return recordingConfig;
  }

  async stop(): Promise<RecordingMetadata> {
    if (!this.sessionId) {
      throw new Error("No active recording session");
    }

    this.finalizing ??= this.finalize().finally(() => {
      this.finalizing = null;
    });
    return this.finalizing;
  }

  async cancel(): Promise<void> {
    if (!this.sessionId) return;
    // Never discard a recording while an earlier stop is saving it.
    if (this.finalizing) {
      await this.finalizing;
      return;
    }
    this.releaseCapture();
    await this.chunkWriter?.discard();
    await this.rpcRequest.cancelRecording({ sessionId: this.sessionId });
    this.chunkWriter = null;
    this.sessionId = null;
  }

  stopTrack(trackKind: TrackKind): void {
    if (!this.acceptingChunks || !this.sessionId || this.stoppedTracks.has(trackKind)) return;
    this.stoppedTracks.add(trackKind);
    this.pipeline.stopTrack(trackKind);
    if (trackKind === "mic") this.micCapture.stop();
    else this.systemCapture.stop();
    // Keep activeTracks for finalization: this track's already saved chunks
    // still belong to the recording, even though its producer has stopped.
  }

  private releaseCapture(): void {
    this.startTime = null;
    this.acceptingChunks = false;
    this.pipeline.stop();
    this.micCapture.stop();
    this.systemCapture.stop();
  }

  private async finalize(): Promise<RecordingMetadata> {
    const { sessionId, currentConfig, chunkWriter } = this;
    if (!sessionId || !currentConfig || !chunkWriter) {
      throw new Error("No active recording session");
    }
    try {
      const incomplete = await this.pipeline.finish();
      if (incomplete.length > 0) {
        this.incompleteAudio = true;
        this.onErrorCallback?.(
          "Audio processing stopped responding. The end of the recording may be missing.",
        );
      }
    } finally {
      this.releaseCapture();
    }

    await chunkWriter.flush();
    const counts = chunkWriter.getChunkCounts();
    const totalChunks: Record<TrackKind, number> = { mic: 0, system: 0 };
    for (const track of this.activeTracks) {
      totalChunks[track.trackKind] = counts[track.trackKind] ?? 0;
    }
    const metadata = await this.rpcRequest.finalizeRecording({
      sessionId,
      config: currentConfig,
      totalChunks,
      // The final queued write can still fail while flush() is pending.
      ...(this.incompleteAudio && { incompleteAudio: true }),
    });
    this.chunkWriter = null;
    this.sessionId = null;
    return metadata;
  }

  getMicAnalyser(): AnalyserNode | null {
    return this.pipeline.getAnalyserForTrack("mic");
  }

  getSystemAnalyser(): AnalyserNode | null {
    return this.pipeline.getAnalyserForTrack("system");
  }

  isUsingNativeSystemAudio(): boolean {
    return this.usingNativeSystemAudio;
  }

  getElapsedMs(): number {
    if (this.startTime === null) return 0;
    return performance.now() - this.startTime;
  }

  getTotalBytes(): number {
    return this.chunkWriter?.getTotalBytes() ?? 0;
  }

  getSessionId(): string | null {
    return this.sessionId;
  }
}
