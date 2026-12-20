import { useCallback, useEffect, useRef, useState } from "react";
import { transcriptTexts } from "@shared/transcripts.js";
import { useRpc } from "../../hooks/useRpc.js";
import { useRecordingStore, type LibraryRecording } from "../../stores/recordingStore.js";
import {
  PLAYBACK_TRACK_HEIGHT,
  useTrackPlayback,
} from "../../hooks/useTrackPlayback.js";
import type { SearchDetails } from "./search.js";
import { CopyText } from "./CopyText.js";
import { SelectableText } from "../SelectableText.js";
import { MeetingMinutes } from "./MeetingMinutes.js";
import { WaveformTrack, SKIP_SECONDS } from "../WaveformTrack.js";
import { bytesToBase64, exportTracks } from "../../audio/AudioExporter.js";
import { Button } from "../ui/button.js";
import {
  PlayIcon,
  PauseIcon,
  SparkleIcon,
  DownloadIcon,
  FolderIcon,
  TrashIcon,
} from "../ui/icons.js";
import {
  channelsLabel,
  formatPlaybackTime,
  trackKindLabel,
} from "@/lib/format.js";
import type {
  ExportFormat,
  TrackKind,
} from "@shared/types.js";

function SkipButton({ forward = false, disabled, skip }: {
  forward?: boolean;
  disabled: boolean;
  skip: (seconds: number) => void;
}) {
  const label = `${forward ? "Forward" : "Back"} ${SKIP_SECONDS} seconds`;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-8 rounded-full text-foreground sm:size-9"
      disabled={disabled}
      onClick={() => skip(forward ? SKIP_SECONDS : -SKIP_SECONDS)}
      aria-label={label}
      title={label}
    >
      <svg aria-hidden viewBox="0 0 24 24" className="size-6">
        <path
          transform={forward ? "translate(24 0) scale(-1 1)" : undefined}
          d="M12 1.75 9 4.5l3 2.75M9.5 4.5H12a8.5 8.5 0 1 1-7.6 4.7"
          fill="none" stroke="currentColor" strokeWidth="1.6"
          strokeLinecap="round" strokeLinejoin="round"
        />
        <text x="12" y="17" textAnchor="middle" fontSize="10" fontWeight="600" fill="currentColor">{SKIP_SECONDS}</text>
      </svg>
    </Button>
  );
}

type Props = {
  formatted: string | undefined;
  retry: string | undefined;
  recording: LibraryRecording;
  search: SearchDetails;
  initialJump: boolean;
  onJumpHandled: () => void;
};

export function ExpandedPlayer({ recording, formatted, retry, search, initialJump, onJumpHandled }: Props) {
  const dictation = Boolean(formatted);
  const { request } = useRpc();
  const preview = useRecordingStore((s) => s.platform === "browser-preview");
  const removeRecording = useRecordingStore((s) => s.removeRecording);

  const {
    containerRef,
    isLoading,
    loadError,
    isPlaying,
    currentTime,
    duration,
    progress,
    tracks,
    audioBuffers,
    waveforms,
    playPause,
    seek,
    skip,
    rate,
    changeRate,
    dispose,
  } = useTrackPlayback(recording);

  const { transcription } = recording;
  const transcribe = useRecordingStore((s) => s.transcribe);
  const isTranscribing = transcription?.status === "transcribing";
  const sources = recording.tracks ?? [];
  const transcripts = transcriptTexts(recording);
  const [source, setSource] = useState<TrackKind | undefined>(() => {
    if (search.transcript) {
      if (search.transcript === transcripts.mic) return "mic";
      if (search.transcript === transcripts.system) return "system";
    }
    if (dictation) return "mic";
    return transcription?.trackKind ?? sources.find((t) => t.trackKind === "mic")?.trackKind ?? sources[0]?.trackKind;
  });
  const text = source ? transcripts[source] ??
    (dictation && transcription?.status === "done" ? transcription.text : undefined) : undefined;
  const hasTranscript = text !== undefined;
  const multipleMeetingSources = !dictation && sources.length > 1;
  const missingSources = sources.filter(({ trackKind }) => transcripts[trackKind] === undefined).length;
  const visibleSources = multipleMeetingSources ? sources.map(({ trackKind }) => trackKind) : source ? [source] : [];
  function sourceError(trackKind: TrackKind) {
    return recording.transcriptionErrors?.[trackKind] ?? (
      transcription?.status === "error" && transcription.trackKind === trackKind
        ? transcription.error || "Transcription failed. Try again."
        : undefined
    );
  }

  // エクスポート関連の状態。実行中はフォーマットを保持し、二重実行を防ぐ。
  const [exportingFormat, setExportingFormat] = useState<ExportFormat | null>(
    null,
  );
  const [exportResult, setExportResult] = useState<
    { ok: true; filePath: string } | { ok: false; error: string } | null
  >(null);

  // 削除の二段階確認。1 回目のクリックで確認待ちへ入り、一定時間内の
  // 2 回目のクリックで実際に削除する。時間切れで通常表示に戻す。
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const confirmTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  const clearConfirmTimeout = useCallback(() => {
    if (confirmTimeoutRef.current !== null) {
      clearTimeout(confirmTimeoutRef.current);
      confirmTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearConfirmTimeout();
  }, [clearConfirmTimeout]);

  const audioExpired = recording.audioStorage === "expiring" || recording.audioStorage === "expired";
  const handleExport = useCallback(
    async (format: ExportFormat) => {
      if (audioExpired || audioBuffers.length === 0 || exportingFormat !== null) return;

      setExportingFormat(format);
      setExportResult(null);
      try {
        const bytes = await exportTracks(audioBuffers, format);
        const { filePath } = await request.exportRecording({
          fileName: recording.fileName,
          format,
          data: bytesToBase64(bytes),
        });
        setExportResult({ ok: true, filePath });
      } catch (err) {
        setExportResult({ ok: false, error: String(err) });
      } finally {
        setExportingFormat(null);
      }
    },
    [audioBuffers, audioExpired, exportingFormat, recording.fileName, request],
  );

  const handleOpenFolder = async () => {
    await request.openFileLocation({ filePath: recording.filePath });
  };

  const resetDeleteConfirm = () => {
    clearConfirmTimeout();
    setConfirmingDelete(false);
  };

  const playbackDisabled = audioExpired || isLoading || Boolean(loadError) || !duration;
  const jump = (seconds: number) => {
    resetDeleteConfirm();
    skip(seconds);
  };

  const handleDeleteClick = () => {
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      setDeleteError(null);
      clearConfirmTimeout();
      confirmTimeoutRef.current = setTimeout(() => {
        setConfirmingDelete(false);
        confirmTimeoutRef.current = null;
      }, 3000);
      return;
    }

    clearConfirmTimeout();
    setConfirmingDelete(false);
    // 再生周りの破棄は削除 RPC が成功してから行う。先に破棄すると、RPC が
    // 失敗したときに録音がカードに残ったまま再生できない状態になる。
    request
      .deleteRecording({ recordingId: recording.id })
      .then(() => {
        dispose();
        removeRecording(recording.id);
      })
      .catch((err) => {
        setDeleteError(String(err));
      });
  };

  return (
    <div ref={containerRef} className="flex flex-col gap-3">
      {formatted && !retry && formatted !== text && (
        <div>
          <p className="mb-1 text-xs font-medium text-muted-foreground">
            Formatted text{recording.formattedDictation ? "" : " · This session only"}
          </p>
          <p tabIndex={0} className="max-h-40 select-text overflow-y-auto whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
            {formatted}
          </p>
        </div>
      )}
      {/* 波形表示 */}
      {audioExpired ? (
        <p className="text-xs text-muted-foreground" role="status">
          Audio retention ended. Transcripts and notes are still available.
        </p>
      ) : isLoading ? (
        <div className="flex items-center justify-center py-6">
          <span className="text-xs text-muted-foreground">Loading...</span>
        </div>
      ) : loadError ? (
        <div className="flex items-center justify-center py-6">
          <span className="text-xs text-destructive">
            Playback unavailable: {loadError}
          </span>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {waveforms.map((waveform, i) => (
            <WaveformTrack
              key={tracks[i]?.trackKind ?? i}
              label={
                tracks[i]
                  ? `${trackKindLabel(tracks[i].trackKind)} (${channelsLabel(tracks[i].channels)})`
                  : "Track"
              }
              bars={waveform.bars}
              progress={progress}
              height={PLAYBACK_TRACK_HEIGHT}
              duration={duration}
              onSkip={jump}
              onPlayPause={playPause}
              onSeek={seek}
            />
          ))}
        </div>
      )}

      {/* コントロール */}
      <div className="flex flex-col gap-2">
        <div role="group" hidden={audioExpired} aria-label="Playback" className={audioExpired ? undefined : "flex flex-wrap items-center gap-x-1 gap-y-2 sm:gap-x-2"}>
          <SkipButton disabled={playbackDisabled || currentTime <= 0} skip={jump} />
          <Button
            type="button"
            variant="default"
            size="icon"
            onClick={playPause}
            disabled={playbackDisabled}
            className="size-9 shrink-0 rounded-full bg-playback text-playback-foreground hover:bg-playback/90"
            aria-label={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? (
              <PauseIcon className="h-4 w-4" />
            ) : (
              <PlayIcon className="h-4 w-4 translate-x-px" />
            )}
          </Button>
          <SkipButton forward disabled={playbackDisabled || currentTime >= duration} skip={jump} />
          <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
            {formatPlaybackTime(currentTime)} / {formatPlaybackTime(duration)}
          </span>
          <select
            className="ml-auto h-8 w-12 cursor-pointer appearance-none rounded-lg bg-elevated text-center text-xs font-medium tabular-nums hover:text-playback focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
            title="Playback speed"
            aria-label="Playback speed"
            disabled={playbackDisabled}
            value={rate}
            onChange={(event) => changeRate(Number(event.target.value))}
          >
            {[1, 1.25, 1.5].map((speed) => (
              <option key={speed} value={speed}>{speed}×</option>
            ))}
          </select>
        </div>

        {recording.meeting && (
          <MeetingMinutes
            key={search.terms.join(" ")}
            search={search}
            initialJump={initialJump}
            onJumpHandled={onJumpHandled}
            recording={recording}
            duration={audioExpired || isLoading || loadError ? 0 : duration}
            seek={(position) => {
              resetDeleteConfirm();
              seek(position);
            }}
            preview={preview}
          />
        )}

        {/* アクションボタン — 折り返し可能にして幅が狭くても潰れないようにする */}
        <div className="flex flex-wrap gap-1 border-t border-border/60 pt-2">
          {!preview && (
            <>
              {multipleMeetingSources && (
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={audioExpired || isTranscribing}
                  onClick={() => {
                    resetDeleteConfirm();
                    void transcribe(recording.id, "all", request.transcribeRecording);
                  }}
                  className="w-full"
                >
                  <SparkleIcon className="h-3.5 w-3.5" />
                  <span aria-live="polite">
                    {isTranscribing ? `Transcribing ${transcription?.trackKind ? trackKindLabel(transcription.trackKind) : "audio"}…`
                      : missingSources === 0 ? "Re-transcribe both sources"
                      : missingSources === 1 ? "Transcribe missing source"
                      : "Transcribe both sources"}
                  </span>
                </Button>
              )}
              {source && sources.length > 0 && (
                <div className="flex w-full flex-wrap items-center justify-between gap-1">
                  {sources.length > 1 ? (
                    <select
                      aria-label="Transcription source"
                      className="h-8 rounded-md border border-border bg-card px-2 text-xs"
                      value={source}
                      disabled={audioExpired || isTranscribing}
                      onChange={(event) => {
                        resetDeleteConfirm();
                        const selected = sources.find((t) => t.trackKind === event.target.value);
                        if (selected) setSource(selected.trackKind);
                      }}
                    >
                      {sources.map(({ trackKind }) => (
                        <option key={trackKind} value={trackKind}>
                          {trackKind === "mic" ? "Microphone" : "System audio"}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      {source === "mic" ? "Microphone" : "System audio"}
                    </span>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={audioExpired || isTranscribing}
                    onClick={() => {
                      resetDeleteConfirm();
                      void transcribe(recording.id, source, request.transcribeRecording);
                    }}
                    className="px-2 text-xs"
                  >
                    <SparkleIcon className="h-3.5 w-3.5" />
                    <span aria-live="polite">
                      {isTranscribing ? "Transcribing…" :
                        `${hasTranscript ? "Re-transcribe" : "Transcribe"}${multipleMeetingSources ? ` ${trackKindLabel(source)} only` : ""}`}
                    </span>
                  </Button>
                </div>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  resetDeleteConfirm();
                  handleExport("wav");
                }}
                disabled={
                  audioExpired || isLoading || audioBuffers.length === 0 || exportingFormat !== null
                }
                className="px-2 text-xs"
              >
                <DownloadIcon className="h-3.5 w-3.5" />
                {exportingFormat === "wav" ? "Exporting..." : "WAV"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  resetDeleteConfirm();
                  handleExport("mp3");
                }}
                disabled={
                  audioExpired || isLoading || audioBuffers.length === 0 || exportingFormat !== null
                }
                className="px-2 text-xs"
              >
                <DownloadIcon className="h-3.5 w-3.5" />
                {exportingFormat === "mp3" ? "Exporting..." : "MP3"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  resetDeleteConfirm();
                  handleOpenFolder();
                }}
                className="px-2 text-xs"
              >
                <FolderIcon className="h-3.5 w-3.5" />
                Folder
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={handleDeleteClick}
            className={
              confirmingDelete
                ? "bg-destructive/10 px-2 text-xs text-destructive"
                : "px-2 text-xs hover:bg-destructive/10 hover:text-destructive"
            }
          >
            <TrashIcon className="h-3.5 w-3.5" />
            {confirmingDelete ? "Confirm delete?" : "Delete"}
          </Button>
        </div>
      </div>

      {/* エクスポート結果 */}
      {exportResult?.ok && (
        <p className="text-xs text-muted-foreground">
          Exported to {exportResult.filePath}
        </p>
      )}
      {exportResult && !exportResult.ok && (
        <p className="text-xs text-destructive">
          Export failed: {exportResult.error}
        </p>
      )}
      {deleteError && (
        <p className="text-xs text-destructive">
          Delete failed: {deleteError}
        </p>
      )}

      {/* 文字起こし結果 */}
      {visibleSources.map((trackKind) => {
        const transcript = trackKind === source ? text : transcripts[trackKind];
        const error = sourceError(trackKind);
        if (transcript === undefined && !error) return null;
        return (
          <div key={trackKind} className="space-y-2">
            {transcript !== undefined && (
              <Transcript source={trackKind} text={transcript} dictationText={retry ?? formatted} />
            )}
            {error && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                <p role="alert" className="wrap-break-word text-xs text-destructive">
                  {trackKindLabel(trackKind)} · {error}
                </p>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Transcript({ source, text, dictationText }: {
  source: TrackKind;
  text: string;
  dictationText: string | undefined;
}) {
  const dictation = Boolean(dictationText);
  return (
    <div className="rounded-lg border border-border bg-card/50 p-3">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
        <h4 role="status" className="text-xs font-semibold text-muted-foreground">
          {dictation ? "Latest transcript" : <>Transcript · {trackKindLabel(source)}</>}
        </h4>
        {text && text !== dictationText && <CopyText label={dictation ? "Copy latest transcript" : "Copy"} dictation={dictation} text={text} />}
      </div>
      {source === "mic" && text ? (
        <SelectableText key={text} text={text} label={dictation ? "Latest transcript" : "Microphone transcript"} library />
      ) : (
        <p className="max-h-60 select-text overflow-y-auto whitespace-pre-wrap wrap-break-word text-xs leading-relaxed text-card-foreground">
          {text || "No speech detected."}
        </p>
      )}
    </div>
  );
}
