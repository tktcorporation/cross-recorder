import { useEffect, useRef, useState } from "react";
import { useFloatingRecorder } from "../hooks/useFloatingRecorder.js";
import { FloatingBar } from "../floating/FloatingBar.js";
import "../components/recording/recorder.css";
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
import { useRecording } from "../hooks/useRecording.js";
import { useAudioLevel } from "../hooks/useAudioLevel.js";
import { RecordButton } from "../components/recording/RecordButton.js";
import { AudioSourceControls } from "../components/recording/AudioSourceControls.js";
import { RecordingWaveform } from "../components/recording/RecordingWaveform.js";
import { PostRecordingPlayer } from "../components/recording/PostRecordingPlayer.js";
import { cn } from "@/lib/utils.js";
import {
  formatShortcut,
  DEFAULT_RECORDING,
  DEFAULT_MEETING,
} from "@shared/shortcuts.js";
import { formatClock } from "@/lib/format.js";

type RecordingViewProps = {
  visible: boolean;
  onSettings: () => void;
  onOpenMinutes: (id: string) => void;
  desktop: DesktopControls;
};

export function RecordingView({
  visible,
  onSettings,
  desktop,
  onOpenMinutes,
}: RecordingViewProps) {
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
  const accelerator = formatShortcut(
    desktop.accelerator || DEFAULT_RECORDING,
    mac,
  );
  const { recordingState, sessionState, startRecording, stopRecording } =
    useRecording();
  const { state, onAction } = useFloatingRecorder({
    desktop,
    startRecording,
    stopRecording,
    onOpenMinutes,
  });

  const clock = useRecordingStore((s) => formatClock(s.elapsedMs));
  const recordings = useRecordingStore((s) => s.recordings);
  const preview = platform === "browser-preview";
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

  const showMeters = visible && !desktop.compact;
  const micLevel = useAudioLevel(showMeters ? micAnalyser : null);
  const webSystemLevel = useAudioLevel(showMeters ? systemAnalyser : null);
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
      if (!visible || desktop.compact) return;
      if (document.activeElement !== document.body) return;
      if (recordButtonDisabledRef.current) return;

      event.preventDefault();
      handleRecordClickRef.current();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, desktop.compact]);

  if (desktop.compact && preview) {
    return <FloatingBar state={state} onAction={onAction} />;
  }

  const statusLabel = () => {
    if (transcribing) return "Transcribing…";
    if (meetingLive) {
      const sources =
        sessionState.activeTracks.length === 2
          ? "Mic + system"
          : sessionState.activeTracks.includes("mic")
          ? "Mic only"
          : "System only";
      return `Meeting · ${sources} · No text insertion`;
    }
    if (dictating && isAcquiring) return "Connecting microphone…";
    if (dictating && isRecording) return "Dictating · Microphone";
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
        if (meetingReady) return noSourceSelected ? "Choose a source" : "";
        if (savedMeeting)
          return preview
            ? "Meeting saved for this session only"
            : "Meeting saved to library";
        if (currentResult) return "Dictation saved in library";
        if (noSourceSelected) return "Select an audio source";
        if (lastRecording)
          return preview ? "Saved for this session only" : "Saved to library";
        return "";
    }
  };

  const duration =
    lastRecording && !meetingReady
      ? formatClock(lastRecording.durationMs)
      : clock;
  const hasResult = Boolean(lastRecording && !meetingReady && isIdle);
  const status = statusLabel();
  const globalToggle =
    desktop.shortcutEnabled &&
    (!dictationEnabled || meetingReady || isRecording);
  const shortcut = globalToggle ? accelerator : "Space";

  return (
    <div
      className="capture-stage"
      data-meeting={meetingReady || hasMeeting || Boolean(savedMeeting)}
      data-dense={meetingLive || hasResult}
    >
      <div className="capture-content">
        <div className="capture-mode-row">
          {showMode && (
            <MeetingMode live={isRecording} shortcut={meetingShortcut} />
          )}
        </div>

        <div className="capture-time">
          <p role="timer" aria-label="Duration">
            {duration.split(":").map((part, index) => (
              <span key={index}>
                {index > 0 && <span className="capture-colon">:</span>}
                {part}
              </span>
            ))}
          </p>
          <p
            role="status"
            className={cn(
              "capture-status",
              isRecording && "is-live",
              sessionState.type === "degraded" && "text-amber-300",
            )}
          >
            {status}
          </p>
        </div>

        {transcribing ? (
          <p className="text-sm text-muted-foreground">
            Keep the original text field active.
          </p>
        ) : savedMeeting && lastRecording ? (
          <div className="flex flex-wrap items-center justify-center gap-3">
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
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setCompletedId(null)}
            >
              Done
            </Button>
          </div>
        ) : currentResult ? (
          <div className="w-full max-w-lg">
            <DictationFeedback />
          </div>
        ) : lastRecording && !meetingReady && visible && !desktop.compact ? (
          <div className="w-full max-w-lg">
            <PostRecordingPlayer
              key={lastRecording.id}
              recording={lastRecording}
              onDismiss={() => setCompletedId(null)}
            />
          </div>
        ) : (
          <RecordingWaveform
            key={meetingReady ? "meeting" : "recorder"}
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
            isRecording={isRecording && showMeters}
          />
        )}

        <div className="capture-action">
          {transcribing ? (
            <Button
              variant="secondary"
              className="rounded-full px-6"
              onClick={cancel}
            >
              <span
                aria-hidden
                className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent"
              />
              Cancel insertion
            </Button>
          ) : (
            <>
              <RecordButton
                meetingReady={meetingReady}
                phase={sessionState.type}
                disabled={recordButtonDisabled}
                onClick={handleRecordClick}
              />
              {!recordButtonDisabled && (
                <p className="capture-shortcut">
                  {isAcquiring
                    ? "Cancel"
                    : isRecording
                    ? "Stop"
                    : meetingReady
                    ? "Start meeting"
                    : "Record"}
                  <kbd>{shortcut}</kbd>
                  {isIdle &&
                    dictationEnabled &&
                    desktop.shortcutEnabled &&
                    !meetingReady && (
                      <>
                        {" "}
                        <span aria-hidden>·</span> Dictate{" "}
                        <kbd>{accelerator}</kbd>
                      </>
                    )}
                </p>
              )}
            </>
          )}
        </div>

        {meetingLive && <MeetingNotesEditor />}
        {recordingError && (
          <p className="capture-alert text-destructive" role="alert">
            {recordingError}
            {/permission|denied|notallowed|not allowed/i.test(recordingError) && (
              <button className="ml-2 underline" onClick={onSettings}>Permissions</button>
            )}
          </p>
        )}
        {recordingLimitTracks.length > 0 && (
          <p className="capture-alert text-amber-300" role="alert">
            {recordingLimitTracks
              .map((track) => (track === "mic" ? "Microphone" : "System audio"))
              .join(" + ")}
            {" reached the WAV size limit. Earlier audio is preserved."}
          </p>
        )}
        {nativeSystemReceiveState === "gap" &&
          isRecording &&
          sessionState.activeTracks.includes("system") && (
            <p className="capture-alert text-amber-300" role="status">
              No system audio received. Check the source if sound is playing.
            </p>
          )}
      </div>
      <AudioSourceControls
        dictating={dictating}
        disabled={!isIdle || transcribing}
        micLevel={micLevel}
        systemLevel={systemLevel}
        activeTracks={isRecording ? sessionState.activeTracks : null}
      />
    </div>
  );
}
