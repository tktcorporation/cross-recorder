import { useEffect, useRef, useState } from "react";
import type { useRecorderSetup } from "../components/settings/useSetupStatus.js";
import { useFloatingRecorder } from "../hooks/useFloatingRecorder.js";
import { FloatingBar } from "../floating/FloatingBar.js";
import "../components/recording/recorder.css";
import {
  MeetingMode,
  MeetingNotesEditor,
  MeetingNotesRecovery,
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
import {
  IdleScale,
  RecordingWaveform,
} from "../components/recording/RecordingWaveform.js";
import { cn } from "@/lib/utils.js";
import {
  formatShortcut,
  DEFAULT_RECORDING,
  DEFAULT_MEETING,
} from "@shared/shortcuts.js";
import { formatClock } from "@/lib/format.js";

type RecordingViewProps = {
  visible: boolean;
  setup: ReturnType<typeof useRecorderSetup>;
  onSettings: () => void;
  onSetup: () => void;
  onOpenRecording: (id: string) => void;
  desktop: DesktopControls;
};

function Keycaps({ shortcut }: { shortcut: string }) {
  return (
    <span className="capture-keys">
      {shortcut.split("+").map((key, index) => (
        <span key={key}>
          {index > 0 && <span className="sr-only">+</span>}
          <kbd>{key}</kbd>
        </span>
      ))}
    </span>
  );
}

export function RecordingView({
  visible,
  setup,
  onSettings,
  onSetup,
  desktop,
  onOpenRecording,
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
  const {
    recordingState, sessionState, startRecording, stopRecording,
    saveDictationAudioOnly, saveDictationAndSwitchToNewMeeting,
  } = useRecording();
  const { state, onAction } = useFloatingRecorder({
    desktop,
    startRecording,
    stopRecording,
    saveDictationAndSwitchToNewMeeting,
    onOpenRecording,
  });

  const clock = useRecordingStore((s) => formatClock(s.elapsedMs));
  const recordings = useRecordingStore((s) => s.recordings);
  const preview = platform === "browser-preview";
  const micEnabled = useRecordingStore((s) => s.micEnabled);
  const systemAudioEnabled = useRecordingStore((s) => s.systemAudioEnabled);
  const recordingError = useRecordingStore((s) => s.recordingError);
  const nativeMicReceiveState = useRecordingStore((s) => s.nativeMicReceiveState);
  const nativeMicInterrupted = useRecordingStore((s) => s.nativeMicInterrupted);
  const nativeSystemReceiveState = useRecordingStore(
    (s) => s.nativeSystemReceiveState,
  );
  const recordingLimitTracks = useRecordingStore((s) => s.recordingLimitTracks);
  const micAnalyser = useRecordingStore((s) => s.micAnalyser);
  const systemAnalyser = useRecordingStore((s) => s.systemAnalyser);
  const nativeSystemLevel = useRecordingStore((s) => s.nativeSystemLevel);

  const showMeters = visible && !desktop.compact;
  const nativeMicLevel = useRecordingStore((s) => showMeters ? s.nativeMicLevel : 0);
  const webMicLevel = useAudioLevel(showMeters ? micAnalyser : null);
  const micLevel = micAnalyser ? webMicLevel : nativeMicLevel;
  const webSystemLevel = useAudioLevel(showMeters ? systemAnalyser : null);
  const systemLevel = systemAnalyser ? webSystemLevel : nativeSystemLevel;

  const isRecording =
    sessionState.type === "recording" || sessionState.type === "degraded";
  const isAcquiring = sessionState.type === "acquiring";
  const isIdle = recordingState === "idle";
  const isStopping = recordingState === "stopping";
  const micInterrupted =
    isRecording && nativeMicInterrupted && sessionState.activeTracks.includes("mic");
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

  const showSystemHint = meetingReady && micEnabled && !systemAudioEnabled;
  const statusLabel = () => {
    if (transcribing) return "Transcribing…";
    if (meetingLive) {
      if (sessionState.type === "degraded")
        return sessionState.activeTracks.includes("mic")
          ? "Meeting · Mic only · No text insertion"
          : "Meeting · System only · No text insertion";
      return "Meeting · No text insertion";
    }
    if (dictating && isAcquiring) return "Connecting microphone…";
    if (dictating && micInterrupted)
      return nativeMicReceiveState === "gap"
        ? "No mic audio · No insertion"
        : "Mic resumed · No insertion";
    if (dictating && isRecording) return "Dictating";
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
        if (recordingError) return "";
        if (meetingReady) return noSourceSelected ? "Choose a source" : "";
        if (savedMeeting)
          return preview
            ? "Meeting saved for this session only"
            : "Meeting saved to library";
        if (state.phase === "local-saved") return "Audio saved to library · No text inserted";
        if (currentResult) return "";
        if (noSourceSelected) return "Select an audio source";
        if (lastRecording)
          return preview ? "Saved for this session only" : "Saved to library";
        return "";
    }
  };

  const duration = (
    lastRecording && !meetingReady
      ? formatClock(lastRecording.durationMs)
      : clock
  ).replace(/^00:/, "");
  const hasResult = Boolean(lastRecording && !meetingReady && isIdle);
  const status = statusLabel();
  const globalToggle =
    desktop.shortcutEnabled &&
    (!dictationEnabled || meetingReady || isRecording);
  const routineSave =
    sessionState.type === "idle" && hasResult && !noSourceSelected && !preview && !recordingError && !transcribing &&
    state.phase !== "local-saved" && !currentResult;
  const localRecording = dictationEnabled && !preview && !meetingReady && sessionState.type === "idle";
  const dictationHint = mac
    ? "Text goes into the field that’s active when transcription finishes."
    : "Focus a text field in another app first";
  const showDictation =
    platform &&
    !preview &&
    sessionState.type === "idle" &&
    !transcribing &&
    !meetingReady &&
    !hasResult &&
    !recordingError;

  return (
    <section aria-label="Recording controls"
      className="capture-stage"
      data-meeting={meetingReady || hasMeeting}
      data-live={isRecording}
    >
      <div className="capture-mode-row">
        {showMode && (
          <MeetingMode
            tracks={isRecording ? sessionState.activeTracks : null}
            shortcut={meetingShortcut}
          />
        )}
      </div>

      <div className={routineSave ? "sr-only" : "capture-time"}>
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
            sessionState.type === "recording" && !dictating && !meetingLive && "sr-only",
            isRecording && "is-live",
            (sessionState.type === "degraded" || micInterrupted) && "text-amber-300",
          )}
        >
          {status}
        </p>
      </div>

      {transcribing ? (
        <p className="text-sm text-muted-foreground">
          {mac
            ? "Focus the destination field."
            : "Keep the original text field active."}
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
            onClick={() => onOpenRecording(lastRecording.id)}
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
          <DictationFeedback
            onSettings={onSettings}
            onOpenRecording={
              lastRecording
                ? () => onOpenRecording(lastRecording.id)
                : undefined
            }
          />
        </div>
      ) : lastRecording && !meetingReady ? (
        <div className="flex items-center justify-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => onOpenRecording(lastRecording.id)}>
            Open recording
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setCompletedId(null)}>Done</Button>
        </div>
      ) : null}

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
            <div className="capture-control">
              {isIdle && !hasResult && !recordButtonDisabled && <IdleScale />}
              {isRecording && showMeters && (
                <RecordingWaveform
                  micLevel={
                    sessionState.activeTracks.includes("mic") ? micLevel : 0
                  }
                  systemLevel={
                    sessionState.activeTracks.includes("system")
                      ? systemLevel
                      : 0
                  }
                />
              )}
              <RecordButton
                meetingReady={meetingReady}
                localRecording={localRecording}
                phase={sessionState.type}
                disabled={recordButtonDisabled}
                onClick={handleRecordClick}
              />
            </div>
            <div className="capture-hints">
              {!recordButtonDisabled && globalToggle && (
                <p className="capture-shortcut">
                  {dictating && !micInterrupted && isRecording && "Stop & transcribe"}
                  <Keycaps shortcut={accelerator} />
                </p>
              )}
              {dictating && !micInterrupted && sessionState.type === "recording" && (
                <button
                  type="button"
                  className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-foreground/20 px-3 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  title="Save to the library without transcribing or inserting text"
                  onClick={saveDictationAudioOnly}
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="M12 3v11m-4.5-4.5L12 14l4.5-4.5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
                  </svg>
                  Save audio only
                </button>
              )}
              {showDictation &&
                setup &&
                (!setup.action ? (
                  <p className="capture-shortcut">
                    <span title={dictationHint}>
                      {micEnabled ? "Dictate" : "Enable mic to dictate"}
                      <span className="sr-only">
                        {micEnabled && " in other apps"}{mac ? `. ${dictationHint}` : " in a focused text field"}
                      </span>
                    </span>
                    {micEnabled && <Keycaps shortcut={accelerator} />}
                  </p>
                ) : (
                  <button
                    type="button"
                    className="capture-setup"
                    onClick={onSetup}
                  >
                    {setup.action}
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 16 16"
                      aria-hidden
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M2 8h11M9 4l4 4-4 4" />
                    </svg>
                  </button>
                ))}
            </div>
          </>
        )}
      </div>

      {meetingLive && <MeetingNotesEditor />}
      <MeetingNotesRecovery />
      {recordingError && (
        <p className="capture-alert text-destructive" role="alert">
          {recordingError}
          {/permission|denied|notallowed|not allowed/i.test(
            recordingError,
          ) && (
            <button
              className="ml-2 underline"
              onClick={setup?.blocked ? onSetup : onSettings}
            >
              Permissions
            </button>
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
      {micInterrupted && (
        <p className="capture-alert text-amber-300" role="alert">
          {dictating
            ? nativeMicReceiveState === "gap"
              ? "Check your microphone connection."
              : "Stop and try again to dictate."
            : nativeMicReceiveState === "gap"
            ? "No mic audio. Check your microphone connection."
            : "Mic resumed. Part of the recording may be missing."}
        </p>
      )}
      {nativeSystemReceiveState === "gap" &&
        isRecording &&
        sessionState.activeTracks.includes("system") && (
          <p className="capture-alert text-amber-300" role="status">
            No system audio received. Check the source if sound is playing.
          </p>
        )}
      <div className="capture-inputs">
        {showSystemHint && (
          <p
            id="meeting-source-hint"
            role="status"
            className="text-center text-xs text-muted-foreground"
          >
            Turn on{" "}
            <span className="text-foreground">system audio</span> for calls
          </p>
        )}
        <AudioSourceControls
          systemDescription={showSystemHint ? "meeting-source-hint" : undefined}
          dictating={dictating}
          disabled={!isIdle || transcribing}
          micLevel={micLevel}
          systemLevel={systemLevel}
          activeTracks={isRecording ? sessionState.activeTracks : null}
        />
      </div>
    </section>
  );
}
