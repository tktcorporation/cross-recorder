import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRpc } from "./useRpc.js";
import { useWaveformData } from "./useWaveformData.js";
import { PlaybackController } from "../audio/PlaybackController.js";
import { StreamingPlayer } from "../audio/StreamingPlayer.js";
import type { RecordingMetadata, TrackInfo, TrackKind } from "@shared/types.js";

/** 波形バーの描画パラメータ。 */
export const PLAYBACK_TRACK_HEIGHT = 40;
const BAR_WIDTH = 2;
const BAR_GAP = 1;

/**
 * RPC 経由で音声ファイルの base64 データを取得し AudioBuffer にデコードする。
 */
async function fetchTrackBuffer(
  request: {
    getPlaybackData: (p: {
      filePath: string;
    }) => Promise<{ data: string; mimeType: string }>;
  },
  track: TrackInfo,
  audioContext: AudioContext,
): Promise<AudioBuffer> {
  const res = await request.getPlaybackData({ filePath: track.filePath });
  const binary = atob(res.data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const copy = bytes.buffer.slice(0);
  return audioContext.decodeAudioData(copy);
}

// Store peaks at a fixed resolution, independent of recording length and window size.
const PEAK_COUNT = 2048;
type Track = Pick<TrackInfo, "trackKind" | "channels">;

function addPeaks(peaks: number[], start: number, duration: number, block: AudioBuffer) {
  const scale = PEAK_COUNT / (duration * block.sampleRate);
  for (let channel = 0; channel < block.numberOfChannels; channel++) {
    const samples = block.getChannelData(channel);
    let frame = start;
    for (const sample of samples) {
      const index = Math.floor(frame++ * scale);
      peaks[index] = Math.max(peaks[index] ?? 0, Math.abs(sample));
    }
  }
}

/**
 * 録音の波形再生に必要な状態と操作をまとめて提供するフック。
 */
export function useTrackPlayback(recording: RecordingMetadata, preview: boolean) {
  const { request } = useRpc();
  const audioExpired = recording.audioStorage === "expiring" || recording.audioStorage === "expired";

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [rate, setRate] = useState(1);
  const [duration, setDuration] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [audioBuffers, setAudioBuffers] = useState<AudioBuffer[]>([]);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [failed, setFailed] = useState<TrackKind[]>([]);
  const [peaks, setPeaks] = useState<number[][]>([]);
  const [containerWidth, setContainerWidth] = useState(0);

  const audioContextRef = useRef<AudioContext | null>(null);
  const controllerRef = useRef<PlaybackController | StreamingPlayer | null>(null);
  const rafRef = useRef(0);
  const containerRef = useRef<HTMLDivElement>(null);

  // コンテナ幅の監視（波形バー数の計算に使用）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const barCount = Math.max(
    1,
    Math.floor(containerWidth / (BAR_WIDTH + BAR_GAP)),
  );
  const previewWaveforms = useWaveformData(audioBuffers, barCount);
  const waveforms = useMemo(() => preview ? previewWaveforms : peaks.map((values) => ({
    bars: Array.from({ length: barCount }, (_, i) => {
      const from = Math.floor(i * PEAK_COUNT / barCount);
      const to = Math.ceil((i + 1) * PEAK_COUNT / barCount);
      return Math.max(...values.slice(from, to));
    }),
  })), [preview, previewWaveforms, peaks, barCount]);

  const startTimeUpdates = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    const update = () => {
      const ctrl = controllerRef.current;
      if (ctrl) {
        setCurrentTime(ctrl.currentTime);
      }
      rafRef.current = requestAnimationFrame(update);
    };
    rafRef.current = requestAnimationFrame(update);
  }, []);

  const stopTimeUpdates = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
  }, []);

  const disposePlayback = useCallback(() => {
    stopTimeUpdates();
    controllerRef.current?.dispose();
    controllerRef.current = null;
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
  }, [stopTimeUpdates]);

  // Keep the file available until the card is closed (or an abandoned lease expires).
  useEffect(() => {
    if (audioExpired || preview) return;
    const renew = () => {
      void Promise.resolve().then(() => request.keepRecordingAudioAvailable(recording.id)).catch(() => {});
    };
    renew();
    const timer = setInterval(renew, 30_000);
    return () => clearInterval(timer);
  }, [recording.id, preview, request, audioExpired]);

  // 音声データの読み込み（マウント時・recording 切り替え時に自動実行）
  useEffect(() => {
    let cancelled = false;
    let session: { id: string } | undefined;
    let renewal: ReturnType<typeof setInterval> | undefined;
    const closeSession = () => {
      clearInterval(renewal);
      if (!session) return;
      void request.closePlayback(session).catch(() => console.warn("Could not close playback session."));
      session = undefined;
    };
    const release = () => {
      cancelled = true;
      closeSession();
      disposePlayback();
    };
    const fail = () => {
      if (cancelled) return;
      release();
      setIsPlaying(false);
      setIsLoading(false);
      setLoadError("Could not read audio. Reopen the recording to retry.");
    };

    const prepare = async () => {
      const opened = await request.openPlayback({ recordingId: recording.id });
      if (cancelled) {
        await request.closePlayback(opened);
        return;
      }
      session = opened;
      while (!cancelled) {
        const info = await request.playbackStatus(opened);
        if (cancelled) return;
        if (!info) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          continue;
        }

        const timer = setInterval(() => {
          // Background windows can miss a renewal. Recover on the next read.
          void request.playbackStatus(opened).catch(() => clearInterval(timer));
        }, 30_000);
        renewal = timer;
        return { id: opened.id, info };
      }
    };

    const stream = async (ctx: AudioContext) => {
      let ready = prepare();
      const initial = await ready;
      if (cancelled || !initial) return;
      const { info } = initial;
      const values = info.tracks.map(({ peaks = [] }) =>
        Array.from({ length: PEAK_COUNT }, (_, i) => peaks[Math.floor(i * peaks.length / PEAK_COUNT)] ?? 0),
      );
      const read = async (trackKind: TrackKind, startFrame: number) => {
        const original = ready;
        const current = await original;
        if (cancelled || !current) return "";
        const params = { trackKind, startFrame };
        const result = await request.readPlayback({ id: current.id, ...params }).catch(async (error) => {
          if (cancelled) throw error;
          // Both tracks may observe the same expired session. Share one reopen
          // and retry each exact frame range once, preserving the player clock.
          if (ready === original) {
            closeSession();
            ready = prepare();
          }
          const replacement = await ready;
          if (cancelled || !replacement) throw error;
          return request.readPlayback({ id: replacement.id, ...params });
        });
        return result.data;
      };
      const player = new StreamingPlayer(ctx, info, read, fail, (kind, start, block) => {
        const index = info.tracks.findIndex((track) => track.trackKind === kind);
        const next = values[index]?.slice();
        if (!next) return;
        addPeaks(next, start, player.duration, block);
        values[index] = next;
        setPeaks(values.slice());
      });
      setTracks(info.tracks);
      setFailed(info.failed);
      setPeaks(values.slice());
      return player;
    };

    const decodePreview = async (ctx: AudioContext) => {
      // トラック情報がなければフォールバック（レガシー録音対応）
      const trackInfos =
        recording.tracks && recording.tracks.length > 0
          ? recording.tracks
          : [
              {
                trackKind: "mic" as const,
                fileName: recording.fileName,
                filePath: recording.filePath,
                channels: 2,
                fileSizeBytes: recording.fileSizeBytes,
              },
            ];

      const buffers = await Promise.all(
        trackInfos.map((track) => fetchTrackBuffer(request, track, ctx)),
      );

      // The cleanup already closed this context while decoding was in flight.
      if (cancelled) return;

      setTracks(trackInfos);
      setAudioBuffers(buffers);

      return new PlaybackController(ctx, buffers);
    };

    const load = async () => {
      setIsLoading(true);
      setLoadError(null);
      disposePlayback();
      setIsPlaying(false);
      setCurrentTime(0);
      setDuration(0);
      setRate(1);
      setTracks([]);
      setFailed([]);
      setPeaks([]);
      setAudioBuffers([]);
      if (audioExpired) {
        setIsLoading(false);
        return;
      }

      const ctx = new AudioContext();
      audioContextRef.current = ctx;

      const controller = await (preview ? decodePreview(ctx) : stream(ctx));
      if (cancelled || !controller) return;
      if (!controller.duration) return fail();
      controllerRef.current = controller;
      setDuration(controller.duration);
      setIsLoading(false);

      controller.onEnded = () => {
        stopTimeUpdates();
        setIsPlaying(false);
        setCurrentTime(controller.duration);
      };
    };

    void load().catch(fail);

    return release;
    // Metadata updates (such as transcription) must not restart playback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording.id, audioExpired, preview, request, disposePlayback, stopTimeUpdates]);

  const playFrom = useCallback((seconds: number) => {
    const ctrl = controllerRef.current;
    if (!ctrl || !Number.isFinite(seconds) || seconds < 0 || seconds >= ctrl.duration) return;
    ctrl.play(seconds);
    setCurrentTime(seconds);
    setIsPlaying(true);
    startTimeUpdates();
  }, [startTimeUpdates]);

  const playPause = useCallback(() => {
    const ctrl = controllerRef.current;
    if (!ctrl?.duration) return;

    if (isPlaying) {
      ctrl.pause();
      stopTimeUpdates();
      setIsPlaying(false);
      setCurrentTime(ctrl.currentTime);
    } else {
      // 末尾に達していたら最初から再生
      playFrom(ctrl.currentTime >= ctrl.duration ? 0 : ctrl.currentTime);
    }
  }, [isPlaying, playFrom, stopTimeUpdates]);

  const seek = useCallback((progress: number) => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    ctrl.seek(progress * ctrl.duration);
    setCurrentTime(ctrl.currentTime);
  }, []);

  const skip = useCallback((seconds: number) => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    ctrl.skip(seconds);
    setCurrentTime(ctrl.currentTime);
  }, []);

  const changeRate = useCallback((value: number) => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    ctrl.setRate(value);
    setRate(ctrl.rate);
  }, []);

  const progress = duration > 0 ? currentTime / duration : 0;

  return {
    containerRef,
    isLoading,
    loadError,
    isPlaying,
    currentTime,
    duration,
    progress,
    tracks,
    failed,
    waveforms,
    playPause,
    playFrom,
    seek,
    skip,
    rate,
    changeRate,
    dispose: disposePlayback,
  };
}
