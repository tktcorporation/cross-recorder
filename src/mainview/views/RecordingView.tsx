import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  MeetingMode,
  MeetingNotesEditor,
} from "../components/recording/MeetingControls.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { DictationFeedback } from "../components/recording/DictationFeedback.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { useRecordingStore } from "../stores/recordingStore.js";
import type { DesktopControls } from "../hooks/useDesktopControls.js";
import { Button } from "../components/ui/button.js";
import { ExpandIcon } from "../components/ui/icons.js";
import { useRecording } from "../hooks/useRecording.js";
import { useAudioLevel } from "../hooks/useAudioLevel.js";
import { RecordButton } from "../components/recording/RecordButton.js";
import { AudioSourceControls } from "../components/recording/AudioSourceControls.js";
import { RecordingWaveform } from "../components/recording/RecordingWaveform.js";
import { PostRecordingPlayer } from "../components/recording/PostRecordingPlayer.js";
import { cn } from "@/lib/utils.js";
import { formatShortcut, DEFAULT_RECORDING, DEFAULT_MEETING } from "@shared/shortcuts.js";
import { formatClock } from "@/lib/format.js";

type RecordingViewProps = {
  visible: boolean;
  onOpenMinutes: (id: string) => void;
  desktop: DesktopControls;
};

export function RecordingView({ visible, desktop, onOpenMinutes }: RecordingViewProps) {
  const { compact } = desktop;
  const armed = useMeetingStore((s) => s.armed);
  const hasMeeting = useMeetingStore((s) => s.meeting !== null);
  const dictationPhase = useDictationStore((s) => s.phase);
  const result = useDictationStore((s) => s.result);
  const cancel = useDictationStore((s) => s.cancel);
  const dictationEnabled = useDictationStore((s) => s.enabled);
  const platform = useRecordingStore((s) => s.platform);
  const transcribing = dictationPhase === "transcribing";
  const dictating = dictationPhase === "recording";
  const mac = platform === "darwin";
  const accelerator = formatShortcut(desktop.accelerator || DEFAULT_RECORDING, mac);
  const { recordingState, sessionState, startRecording, stopRecording } =
    useRecording();

  const clock = useRecordingStore((s) => formatClock(s.elapsedMs));
  const recordings = useRecordingStore((s) => s.recordings);
  const preview = useRecordingStore((s) => s.platform === "browser-preview");
  const micEnabled = useRecordingStore((s) => s.micEnabled);
  const systemAudioEnabled = useRecordingStore((s) => s.systemAudioEnabled);
  const recordingError = useRecordingStore((s) => s.recordingError);
  const nativeSystemReceiveState = useRecordingStore(
    (s) => s.nativeSystemReceiveState,
  );
  const recordingLimitTracks = useRecordingStore((s) => s.recordingLimitTracks);
  const micAnalyser = useRecordingStore((s) => s.micAnalyser);
  const systemAnalyser = useRecordingStore((s) => s.systemAnalyser);
  const nativeSystemLevel = useRecordingStore((s) => s.nativeSystemLevel);

  const micLevel = useAudioLevel(micAnalyser);
  const webSystemLevel = useAudioLevel(systemAnalyser);
  const systemLevel = systemAnalyser ? webSystemLevel : nativeSystemLevel;

  const isRecording =
    sessionState.type === "recording" || sessionState.type === "degraded";
  const isAcquiring = sessionState.type === "acquiring";
  const isIdle = recordingState === "idle";
  const isStopping = recordingState === "stopping";
  const meetingLive = hasMeeting && isRecording;
  const meetingReady = armed && isIdle && !transcribing;
  const noSourceSelected =
    !dictating && !hasMeeting && !micEnabled && !systemAudioEnabled;
  const meetingShortcut =
    desktop.meetingShortcutEnabled && dictating
      ? formatShortcut(desktop.meetingAccelerator || DEFAULT_MEETING, mac)
      : null;
  const showMode = (isIdle && !transcribing) || (isRecording && !meetingLive);

  // 同期的な停止・保存でも React の再描画順に依存せず、今回の録音だけを表示する。
  const [completedId, setCompletedId] = useState<string | null>(null);
  useEffect(
    () =>
      useRecordingStore.subscribe(
        ({ sessionState: next }, { sessionState: prev }) => {
          if (next === prev) return;
          if (next.type === "acquiring") setCompletedId(null);
          if (next.type === "idle" && prev.type === "stopping")
            setCompletedId(prev.sessionId);
        },
      ),
    [],
  );
  const lastRecording = completedId
    ? recordings.find((item) => item.id === completedId)
    : undefined;

  const currentResult =
    !meetingReady && result && result.recordingId === completedId;
  const savedMeeting = !meetingReady && lastRecording?.meeting;

  const handleRecordClick = () => {
    if (isIdle) startRecording();
    else if (isRecording || isAcquiring) stopRecording();
  };

  // キーボードショートカットがボタンより広い範囲で操作を受け付けないようにする。
  const recordButtonDisabled =
    transcribing || isStopping || (isIdle && noSourceSelected);

  // 最新のハンドラと disabled 状態を ref で保持し、録音中の頻繁な再レンダー
  // （タイマー更新）のたびに keydown リスナーを張り直さないようにする。
  const handleRecordClickRef = useRef(handleRecordClick);
  handleRecordClickRef.current = handleRecordClick;
  const recordButtonDisabledRef = useRef(recordButtonDisabled);
  recordButtonDisabledRef.current = recordButtonDisabled;

  // スペースキーで録音の開始/停止をトグルする（Voice Memos / QuickTime 等と同様）。
  // フォーカスが body 以外（他のボタン・スイッチ・波形シーク領域など）にある間は
  // そちらの操作を優先し、ショートカットは発火させない。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space") return;
      if (event.repeat || event.isComposing || event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
        return;
      if (!visible && !window.matchMedia("(min-width: 768px)").matches) return;
      if (document.activeElement !== document.body) return;
      if (recordButtonDisabledRef.current) return;

      event.preventDefault();
      handleRecordClickRef.current();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible]);

  const statusLabel = () => {
    if (transcribing) return "Transcribing dictation…";
    if (meetingLive) {
      const sources =
        sessionState.activeTracks.length === 2
          ? "Mic + system"
          : sessionState.activeTracks.includes("mic")
          ? "Mic only"
          : "System only";
      return compact
        ? `Meeting · ${sources}
No text insertion`
        : `Meeting · ${sources} · No text insertion`;
    }
    if (meetingReady && !noSourceSelected && !recordingError)
      return "Ready for meeting";
    if (dictating && isAcquiring) return "Connecting microphone…";
    if (dictating && isRecording) return "Dictating · Microphone";
    if (compact && isIdle && result && currentResult) {
      switch (result.status) {
        case "inserted":
          return "Text inserted";
        case "copy":
          return result.reason === "focus-changed"
            ? "Field changed · Copy text"
            : "Ready to paste";
        case "error":
          return "Dictation failed · Expand";
      }
    }
    switch (sessionState.type) {
      case "acquiring":
        return "Connecting to audio sources…";
      case "cancelling":
        return "Close the permission prompt to finish cancelling";
      case "stopping":
        return "Saving recording…";
      case "error":
        return sessionState.lastSessionId
          ? "Couldn’t save recording"
          : "Couldn’t start recording";
      case "degraded":
        return (
          "Recording with " +
          (sessionState.activeTracks.includes("mic")
            ? "microphone"
            : "system audio") +
          " only"
        );
      case "recording":
        return "Recording";
      case "idle":
        if (savedMeeting)
          return preview
            ? "Meeting saved for this session only"
            : "Meeting saved to library";
        if (currentResult) return "Dictation saved in library";
        if (noSourceSelected) return "Select an audio source";
        if (lastRecording)
          return preview ? "Saved for this session only" : "Saved to library";
        return "Ready to record";
    }
  };

  const duration =
    lastRecording && !meetingReady
      ? formatClock(lastRecording.durationMs)
      : clock;
  const waveform = (
    <div className="waveform-rail w-full">
      <RecordingWaveform
        micLevel={
          isRecording && sessionState.activeTracks.includes("mic")
            ? micLevel
            : 0
        }
        systemLevel={
          isRecording && sessionState.activeTracks.includes("system")
            ? systemLevel
            : 0
        }
        isRecording={isRecording}
      />
    </div>
  );
  const recordButton = transcribing ? (
    <Button
      variant="secondary"
      className={cn("rounded-full", compact ? "h-9 w-36 text-xs" : "h-12 px-6")}
      onClick={cancel}
    >
      <span
        aria-hidden
        className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent"
      />
      Cancel insertion
    </Button>
  ) : (
    <RecordButton
      compact={compact}
      meetingReady={meetingReady}
      phase={sessionState.type}
      disabled={recordButtonDisabled}
      onClick={handleRecordClick}
    />
  );

  const modeControl = showMode && (
    <MeetingMode compact={compact} live={isRecording} />
  );
  const warning =
    desktop.error ||
    recordingError ||
    (recordingLimitTracks.length ? "WAV size limit reached" : null) ||
    (nativeSystemReceiveState === "gap" ? "No system audio data" : null);
  const compactStatus =
    warning ||
    (noSourceSelected && !transcribing && !currentResult && !savedMeeting
      ? "Expand to select a source"
      : statusLabel());

  return (
    <div
      className={cn(
        "recorder-stage flex min-h-full flex-col items-center",
        compact ? "justify-center" : "px-5 py-6",
        !compact && (meetingLive || savedMeeting) && "meeting-stage",
        !compact && savedMeeting && "meeting-saved",
      )}
    >
      {compact ? (
        <div className="compact-recorder w-full max-w-[380px] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <p
              role="timer"
              aria-label="Duration"
              className="text-[28px] font-medium leading-none tabular-nums tracking-tight"
            >
              {duration}
            </p>
            <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
              {currentResult && result?.text && isIdle && !transcribing ? (
                <DictationFeedback compact />
              ) : (
                <div className="min-w-0 flex-1">{waveform}</div>
              )}
              {modeControl}
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Expand recorder"
              title="Expand recorder"
              disabled={desktop.pending}
              onClick={() => desktop.setCompactMode(false)}
              className="h-8 w-8 shrink-0 text-muted-foreground"
            >
              <ExpandIcon className="h-[18px] w-[18px]" />
            </Button>
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <p
              role={warning ? "alert" : "status"}
              title={compactStatus}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2 text-xs font-medium text-muted-foreground",
                isRecording && "text-recording",
                (warning || sessionState.type === "degraded") &&
                  "text-amber-300",
              )}
            >
              <span
                className={cn(
                  "h-2 w-2 shrink-0 rounded-full bg-current",
                  isIdle && !warning && !noSourceSelected && "bg-playback",
                )}
              />
              <span className="line-clamp-2 whitespace-pre-line wrap-break-word">
                {compactStatus}
              </span>
            </p>
            {recordButton}
          </div>
        </div>
      ) : (
        <div className="my-auto flex w-full max-w-md flex-col items-center gap-5 py-4">
          {isIdle && modeControl}
          <div className="flex flex-col items-center gap-2">
            <p
              role="status"
              className={cn(
                "flex items-center gap-2 text-center text-sm font-medium text-muted-foreground",
                isRecording && "text-recording",
                sessionState.type === "degraded" && "text-amber-300",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "h-2 w-2 rounded-full bg-current",
                  isIdle &&
                    !noSourceSelected &&
                    !recordingError &&
                    "bg-playback",
                )}
              />
              {statusLabel()}
            </p>
            <p
              role="timer"
              aria-label="Duration"
              className="text-[clamp(2.75rem,8vw,4.5rem)] font-light leading-none tabular-nums tracking-[-0.045em] text-foreground"
            >
              {duration}
            </p>
          </div>

          {result &&
            !transcribing &&
            isIdle &&
            !meetingReady &&
            !savedMeeting && <DictationFeedback />}
          {transcribing ? (
            <p className="text-center text-xs text-muted-foreground">
              Keep the original text field active until insertion finishes.
            </p>
          ) : savedMeeting && lastRecording ? (
            <div className="flex items-center justify-center gap-3">
              <span className="text-xs text-muted-foreground">
                {savedMeeting.notes.length}{" "}
                {savedMeeting.notes.length === 1 ? "note" : "notes"}
              </span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onOpenMinutes(lastRecording.id)}
              >
                Open minutes
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setCompletedId(null)}>
                Done
              </Button>
            </div>
          ) : lastRecording && !meetingReady && !currentResult ? (
            <div className="w-full">
              <PostRecordingPlayer
                key={lastRecording.id}
                recording={lastRecording}
                onDismiss={() => setCompletedId(null)}
              />
            </div>
          ) : !currentResult || !isIdle ? (
            waveform
          ) : null}

          {recordButton}
          {isRecording && !meetingLive && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              {modeControl}
              {meetingShortcut && (
                <kbd className="rounded bg-elevated px-1.5 py-0.5 font-sans text-xs text-foreground">
                  {meetingShortcut}
                </kbd>
              )}
            </div>
          )}
          {meetingLive && <MeetingNotesEditor />}
          {meetingReady && (
            <p className="max-w-sm text-center text-xs leading-relaxed text-muted-foreground">
              {desktop.shortcutEnabled && (
                <>
                  <kbd className="rounded bg-elevated px-1.5 py-0.5 font-sans text-foreground">
                    {accelerator}
                  </kbd>
                  {" starts the next meeting with the selected sources. "}
                </>
              )}
              Add notes as you record. No text will be inserted.
            </p>
          )}
          {!meetingReady &&
            desktop.shortcutEnabled &&
            (dictationEnabled || !noSourceSelected) &&
            isIdle &&
            !transcribing && (
              <p className="text-center text-xs leading-relaxed text-muted-foreground">
                <kbd className="rounded bg-elevated px-1.5 py-0.5 font-sans text-foreground">
                  {accelerator}
                </kbd>
                {dictationEnabled
                  ? " to dictate into the active field. Press again to finish."
                  : " to start or stop recording from any app."}
              </p>
            )}

          {/* エラー / 状態メッセージ */}
          <AnimatePresence>
            {recordingError && (
              <motion.p
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.2 }}
                className="w-full max-w-sm wrap-break-word rounded-md border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-center text-xs text-destructive"
                role="alert"
              >
                {recordingError}
              </motion.p>
            )}
          </AnimatePresence>

          {recordingLimitTracks.length > 0 && (
            <p
              className="max-w-sm rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-center text-xs text-amber-300"
              role="alert"
            >
              {recordingLimitTracks
                .map((track) =>
                  track === "mic" ? "Microphone" : "System audio",
                )
                .join(" + ")}
              {
                " reached the WAV size limit and stopped saving audio. Audio already recorded is preserved."
              }
              {sessionState.type === "degraded" &&
                ` ${sessionState.activeTracks
                  .map((track) =>
                    track === "mic" ? "Microphone" : "System audio",
                  )
                  .join(" + ")} keeps recording.`}
            </p>
          )}

          {nativeSystemReceiveState === "gap" &&
            (sessionState.type === "recording" ||
              sessionState.type === "degraded") &&
            sessionState.activeTracks.includes("system") && (
              <p
                className="max-w-sm rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-center text-xs text-amber-300"
                role="status"
              >
                No system audio data is arriving. This can happen during
                silence. Recording continues; check your audio source if sound
                is playing.
              </p>
            )}
        </div>
      )}

      <section
        aria-label="Audio sources"
        hidden={compact}
        className="mt-5 w-full max-w-md"
      >
        <h2 className="mb-2 px-1 text-xs font-medium text-muted-foreground">
          Audio sources
        </h2>
        <AudioSourceControls
          dictating={dictating}
          meetingLive={meetingLive}
          disabled={!isIdle || transcribing}
          micLevel={micLevel}
          systemLevel={systemLevel}
          activeTracks={isRecording ? sessionState.activeTracks : null}
        />
      </section>
    </div>
  );
}
