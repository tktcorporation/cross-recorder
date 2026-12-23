import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatMeetingMinutes, meetingTranscript } from "@shared/meetingMinutes.js";
import { transcriptTexts } from "@shared/transcripts.js";
import { useRpc } from "../../hooks/useRpc.js";
import { useRecordingStore, type LibraryRecording } from "../../stores/recordingStore.js";
import { PLAYBACK_TRACK_HEIGHT, useTrackPlayback } from "../../hooks/useTrackPlayback.js";
import { highlight, type SearchDetails } from "./search.js";
import { Highlights } from "./Highlights.js";
import { CopyText } from "./CopyText.js";
import { SelectableText } from "../SelectableText.js";
import { MeetingMinutes } from "./MeetingMinutes.js";
import { WaveformTrack, SKIP_SECONDS } from "../WaveformTrack.js";
import { Button } from "../ui/button.js";
import { PlayIcon, PauseIcon, DownloadIcon, FolderIcon, TrashIcon } from "../ui/icons.js";
import { channelsLabel, formatFileSize, formatPlaybackTime, trackKindLabel } from "@/lib/format.js";
import type { TrackKind } from "@shared/types.js";

function SkipButton({
  forward = false,
  disabled,
  skip,
}: {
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
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <text x="12" y="17" textAnchor="middle" fontSize="10" fontWeight="600" fill="currentColor">
          {SKIP_SECONDS}
        </text>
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
    failed,
    waveforms,
    playPause,
    playFrom,
    seek,
    skip,
    rate,
    changeRate,
    dispose,
  } = useTrackPlayback(recording, preview);

  const { transcription } = recording;
  const transcribe = useRecordingStore((s) => s.transcribe);
  const isTranscribing = transcription?.status === "transcribing";
  const sources = recording.tracks ?? [];
  const transcripts = transcriptTexts(recording);
  if (transcripts.mic === undefined && transcripts.system === undefined && transcription?.status === "done") {
    transcripts.mic = transcription.text;
  }
  const primary = retry ?? formatted;
  const minutes = useMemo(() => formatMeetingMinutes(recording), [recording]);
  const timeline = useMemo(() => recording.meeting ? meetingTranscript(recording) : null, [recording]);
  const [savingMinutes, setSavingMinutes] = useState(false);
  const actionsId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const multipleSources = !dictation && sources.length > 1;
  const [selection, setSelection] = useState<TrackKind | "all" | undefined>(() => {
    if (multipleSources) return "all";
    if (search.transcript) {
      if (search.transcript === transcripts.mic) return "mic";
      if (search.transcript === transcripts.system) return "system";
    }
    if (dictation) return "mic";
    return (
      transcription?.trackKind ??
      sources.find((t) => t.trackKind === "mic")?.trackKind ??
      sources[0]?.trackKind
    );
  });
  const missing = sources.filter(({ trackKind }) => transcripts[trackKind] === undefined);
  // The store's "all" action runs only missing tracks when any are unfinished.
  const source = selection === "all" && missing.length === 1 ? missing[0]?.trackKind : selection;
  const hasTranscript =
    source === "all"
      ? missing.length === 0
      : source && (transcripts[source] !== undefined || (source === "mic" && dictation));
  const kinds = ["mic", "system"] as const;
  function sourceError(trackKind: TrackKind) {
    return (
      recording.transcriptionErrors?.[trackKind] ??
      (transcription?.status === "error" && transcription.trackKind === trackKind
        ? transcription.error || "Transcription failed. Try again."
        : undefined)
    );
  }

  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<
    { ok: true; filePath: string } | { ok: false; error: string } | null
  >(null);

  // 削除の二段階確認。1 回目のクリックで確認待ちへ入り、一定時間内の
  // 2 回目のクリックで実際に削除する。時間切れで通常表示に戻す。
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const confirmTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearConfirmTimeout = useCallback(() => {
    if (confirmTimeoutRef.current !== null) {
      clearTimeout(confirmTimeoutRef.current);
      confirmTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearConfirmTimeout();
  }, [clearConfirmTimeout]);

  const closeActions = useCallback((restoreFocus = true) => {
    clearConfirmTimeout();
    setConfirmingDelete(false);
    setActionsOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }, [clearConfirmTimeout]);

  useLayoutEffect(() => {
    const button = trigger.current;
    const panel = actions.current;
    if (!actionsOpen || !button || !panel) return;

    // Keep the disclosure next to its trigger when the library scrolls.
    const position = () => {
      const rect = button.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const above = rect.top > below;
      panel.style.right = Math.max(4, window.innerWidth - rect.right) + "px";
      panel.style.top = above ? "auto" : rect.bottom + "px";
      panel.style.bottom = above ? window.innerHeight - rect.top + "px" : "auto";
      panel.style.maxHeight = Math.max(0, (above ? rect.top : below) - 4) + "px";
    };
    const dismissOutside = ({ target }: Event) => {
      if (target instanceof Node && !button.contains(target) && !panel.contains(target)) {
        closeActions(false);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      closeActions();
    };
    position();
    button.focus({ preventScroll: true });
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    document.addEventListener("keydown", escape);
    document.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
      document.removeEventListener("keydown", escape);
      document.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [actionsOpen, closeActions]);

  const audioExpired = recording.audioStorage === "expiring" || recording.audioStorage === "expired";
  useEffect(() => {
    if (!exporting) return;
    let cancelled = false;

    const download = async () => {
      const job = await request.startMp3({ recordingId: recording.id });
      while (!cancelled) {
        const result = await request.mp3Status(job);
        if (cancelled) return;
        if (result) {
          setExportResult({ ok: true, filePath: result.filePath });
          setExporting(false);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    };

    void download().catch(() => {
      if (cancelled) return;
      setExportResult({ ok: false, error: "Could not save the MP3. Try again." });
      setExporting(false);
    });
    return () => { cancelled = true; };
  }, [exporting, recording.id, request]);

  function handleExport() {
    if (audioExpired || preview || exporting) return;
    closeActions();
    setExportResult(null);
    setExporting(true);
  }

  async function saveMinutes() {
    resetDeleteConfirm();
    setSavingMinutes(true);
    setExportResult(null);
    try {
      const result = await request.saveMeetingMinutes({ id: recording.id });
      if (!result.success) throw new Error("Not saved");
      setExportResult({ ok: true, filePath: result.filePath });
    } catch {
      setExportResult({ ok: false, error: "Could not save the minutes. Try again." });
    } finally {
      setSavingMinutes(false);
    }
  }

  const handleOpenFolder = async () => {
    closeActions();
    await request.openFileLocation({ filePath: recording.filePath });
  };

  const resetDeleteConfirm = useCallback(() => {
    clearConfirmTimeout();
    setConfirmingDelete(false);
  }, [clearConfirmTimeout]);

  const playbackDisabled = audioExpired || isLoading || Boolean(loadError) || !duration;
  // Keep long transcripts out of playback's frequent position updates.
  const conversation = useMemo(() => {
    if (!timeline?.turns.length) return null;
    return (
      <ol aria-label="Meeting transcript" className="grid grid-cols-[max-content_minmax(0,1fr)] gap-3 select-text">
        {timeline.turns.map(({ atMs, text, source }, index) => {
          const seconds = atMs / 1000;
          const time = formatPlaybackTime(seconds);
          const label = trackKindLabel(source);
          return (
            <li key={index} className="col-span-full grid grid-cols-subgrid items-start">
              <button
                type="button"
                className="flex min-w-12 items-center justify-between gap-0.5 text-xs tabular-nums text-playback hover:underline disabled:text-muted-foreground disabled:no-underline"
                disabled={playbackDisabled || seconds >= duration}
                aria-label={`Play ${label} from ${time}`}
                onClick={() => {
                  resetDeleteConfirm();
                  playFrom(seconds);
                }}
              >
                <PlayIcon className="size-3" />
                {time}
              </button>
              <div className="min-w-0">
                <div className="text-xs font-medium text-muted-foreground">{label}</div>
                <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
                  {search.terms.length ? <Highlights parts={highlight(text, search.terms)} /> : text}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    );
  }, [timeline, duration, playbackDisabled, playFrom, resetDeleteConfirm, search.terms]);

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

    closeActions();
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

  const play = (
    <Button
      type="button"
      variant="default"
      size="icon"
      onClick={playPause}
      disabled={playbackDisabled}
      className="size-8 shrink-0 rounded-full bg-elevated text-foreground hover:bg-playback/20"
      title={isPlaying ? "Pause" : "Play"}
      aria-label={isPlaying ? "Pause" : "Play"}
    >
      {isPlaying ? <PauseIcon className="h-4 w-4" /> : <PlayIcon className="h-4 w-4 translate-x-px" />}
    </Button>
  );
  const speed = (
    <select
      className="ml-auto h-8 w-12 cursor-pointer appearance-none rounded-lg bg-elevated text-center text-xs font-medium tabular-nums hover:text-playback focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
      title="Playback speed"
      aria-label="Playback speed"
      disabled={playbackDisabled}
      value={rate}
      onChange={(event) => changeRate(Number(event.target.value))}
    >
      {[1, 1.25, 1.5].map((speed) => (
        <option key={speed} value={speed}>
          {speed}×
        </option>
      ))}
    </select>
  );

  return (
    <div ref={containerRef} className="flex flex-col gap-2">
      {primary && (
        <>
          {primary === transcripts.mic ? (
            <SelectableText key={primary} text={primary} label="Latest transcript" library />
          ) : (
            <p
              tabIndex={0}
              className="max-h-60 select-text overflow-y-auto whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed"
            >
              {primary}
            </p>
          )}
          {!recording.formattedDictation && !retry && (
            <p className="text-xs text-muted-foreground">This session only</p>
          )}
        </>
      )}
      {!dictation && (
        <div
          className="max-h-[34vh] space-y-2 overflow-y-auto empty:hidden [&_textarea]:max-h-none [&_p]:max-h-none"
          data-reading-area
        >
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

          {conversation}
          {kinds.map((kind) => {
            const text = (timeline?.untimed ?? transcripts)[kind];
            return text === undefined ? null : <Transcript key={kind} source={kind} text={text} />;
          })}
        </div>
      )}
      {!audioExpired && !dictation && !loadError && (
        <div role="group" aria-label="Playback" className="flex flex-col gap-1">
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
              height={PLAYBACK_TRACK_HEIGHT / 2}
              duration={duration}
              onSkip={jump}
              onPlayPause={playPause}
              onSeek={seek}
            />
          ))}
          <div className="flex flex-wrap items-center gap-1">
            <SkipButton disabled={playbackDisabled || currentTime <= 0} skip={jump} />
            {play}
            <SkipButton forward disabled={playbackDisabled || currentTime >= duration} skip={jump} />
            <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
              {formatPlaybackTime(currentTime)} / {formatPlaybackTime(duration)}
            </span>
            {speed}
          </div>
        </div>
      )}

      <div role="group" aria-label="Recording actions" className="flex flex-wrap items-center gap-1">
        {primary && <CopyText primary dictation label="Copy" text={primary} />}
        {minutes && <CopyText primary label="Copy minutes" text={minutes} />}
        {minutes && !preview && (
          <Button
            size="sm"
            variant="ghost"
            className="px-2"
            disabled={savingMinutes || exporting || isTranscribing}
            onClick={saveMinutes}
            title="Save minutes as text"
          >
            <DownloadIcon className="size-4" /> {savingMinutes ? "Saving…" : "Export minutes"}
          </Button>
        )}
        {!preview && source && sources.length > 0 && !audioExpired && (
          <div className="flex flex-wrap items-center gap-1">
            {sources.length > 1 && (
              <select
                aria-label="Transcription source"
                className="h-8 max-w-full rounded-md border border-border bg-card px-2 text-xs"
                value={source}
                disabled={isTranscribing}
                onChange={(event) => {
                  resetDeleteConfirm();
                  const value = event.target.value;
                  if (value === "all" || value === "mic" || value === "system") setSelection(value);
                }}
              >
                {multipleSources && missing.length !== 1 && <option value="all">Both sources</option>}
                {sources.map(({ trackKind }) => (
                  <option key={trackKind} value={trackKind}>
                    {trackKind === "mic" ? "Microphone" : "System audio"}
                  </option>
                ))}
              </select>
            )}
            <Button
              className="px-2"
              variant="secondary"
              size="sm"
              disabled={isTranscribing}
              onClick={() => {
                resetDeleteConfirm();
                void transcribe(recording.id, source, request.transcribeRecording);
              }}
            >
              <span aria-live="polite">
                {isTranscribing
                  ? `Transcribing${
                      transcription?.trackKind ? " " + trackKindLabel(transcription.trackKind) : ""
                    }…`
                  : hasTranscript
                  ? "Transcribe again"
                  : "Transcribe"}
              </span>
            </Button>
          </div>
        )}
        <div className="ml-auto flex items-center gap-1">
          {dictation && !audioExpired && play}
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            aria-label="More actions"
            title="More actions"
            ref={trigger}
            aria-controls={actionsId}
            aria-expanded={actionsOpen}
            onClick={() => actionsOpen ? closeActions() : setActionsOpen(true)}
          >
            <svg aria-hidden viewBox="0 0 24 24" fill="currentColor" className="size-5">
              <circle cx="5" cy="12" r="2" />
              <circle cx="12" cy="12" r="2" />
              <circle cx="19" cy="12" r="2" />
            </svg>
          </Button>
          <div
            ref={actions}
            id={actionsId}
            hidden={!actionsOpen}
            role="group"
            aria-label="More recording actions"
            className="fixed z-50 m-0 w-52 max-w-[95vw] overflow-y-auto rounded-lg border border-border bg-card p-1 text-foreground shadow-xl"
          >
            {!preview && !audioExpired && (
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start text-foreground"
                onClick={handleExport}
                disabled={exporting || savingMinutes}
              >
                <DownloadIcon className="size-4" /> Download MP3
              </Button>
            )}
            {!preview && (
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start text-foreground"
                title={`Open recording folder · ${recording.fileName}${
                  audioExpired ? "" : " · " + formatFileSize(recording.fileSizeBytes)
                }`}
                onClick={handleOpenFolder}
              >
                <FolderIcon className="size-4" /> Open recording folder
              </Button>
            )}
            {dictation && !audioExpired && (
              <label className="flex items-center px-3 text-xs">Playback speed{speed}</label>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={exporting || savingMinutes}
              onClick={handleDeleteClick}
            >
              <TrashIcon className="size-4" />
              {confirmingDelete ? "Confirm delete?" : "Delete recording"}
            </Button>
          </div>
        </div>
      </div>

      {audioExpired ? (
        <p className="text-xs text-muted-foreground" role="status">
          Audio expired. Transcripts and notes are still available.
        </p>
      ) : loadError ? (
        <p role="alert" className="wrap-anywhere text-xs text-destructive">
          Playback unavailable: {loadError}
        </p>
      ) : isLoading ? (
        <span role="status" className="text-xs text-muted-foreground">Loading audio…</span>
      ) : failed.length > 0 && (
        <p role="status" className="text-xs text-muted-foreground">
          {failed.map(trackKindLabel).join(", ")} audio unavailable.
        </p>
      )}
      {transcription?.status === "error" && !transcription.trackKind && (
        <p role="alert" className="wrap-anywhere text-xs text-destructive">
          {transcription.error || "Transcription failed. Try again."}
        </p>
      )}
      {kinds.map((kind) => {
        const error = sourceError(kind);
        return (
          error && (
            <p key={kind} role="alert" className="wrap-anywhere text-xs text-destructive">
              {trackKindLabel(kind)} · {error}
            </p>
          )
        );
      })}
      {exporting && (
        <p role="status" className="text-xs text-muted-foreground">
          Exporting MP3…
        </p>
      )}
      {/* エクスポート結果 */}
      {exportResult?.ok && (
        <p role="status" className="wrap-anywhere text-xs text-muted-foreground">
          Exported to {exportResult.filePath}
        </p>
      )}
      {exportResult && !exportResult.ok && (
        <p role="alert" className="wrap-anywhere text-xs text-destructive">
          Export failed: {exportResult.error}
        </p>
      )}
      {deleteError && (
        <p role="alert" className="wrap-anywhere text-xs text-destructive">
          Delete failed: {deleteError}
        </p>
      )}

      {retry && formatted && formatted !== retry && (
        <details open={Boolean(search.formatted)}>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Earlier formatted text{recording.formattedDictation ? "" : " · This session only"}
          </summary>
          <p
            tabIndex={0}
            className="mt-2 max-h-40 select-text overflow-y-auto whitespace-pre-wrap wrap-anywhere text-sm"
          >
            {formatted}
          </p>
          <CopyText dictation label="Copy formatted" text={formatted} />
        </details>
      )}
      {dictation &&
        kinds.map((kind) => {
          const text = transcripts[kind];
          if (text === undefined || (kind === "mic" && text === primary)) return null;
          return (
            <details
              key={kind}
              open={search.transcript === text || (kind === "mic" && recording.micRetranscribed && !text)}
            >
              <summary className="cursor-pointer text-xs text-muted-foreground">
                {kind === "mic" ? "Latest transcript" : "System audio transcript"}
              </summary>
              <Transcript source={kind} text={text} dictation />
            </details>
          );
        })}
    </div>
  );
}

function Transcript({ source, text, dictation }: { source: TrackKind; text: string; dictation?: boolean }) {
  const label = source === "mic" ? "Microphone" : "System audio";
  return (
    <div>
      {!dictation && (
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
          {text && (
            <CopyText compact label={`Copy ${trackKindLabel(source).toLowerCase()} transcript`} text={text} />
          )}
        </div>
      )}
      {source === "mic" && text ? (
        <SelectableText key={text} text={text} label="Microphone transcript" library />
      ) : (
        <p tabIndex={0} className="max-h-60 select-text overflow-y-auto whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
          {text || "No speech detected."}
        </p>
      )}
      {dictation && text && (
        <CopyText
          dictation
          label={source === "mic" ? "Copy latest transcript" : "Copy system transcript"}
          text={text}
        />
      )}
    </div>
  );
}
