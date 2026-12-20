import { useCallback, useEffect, useRef, useState } from "react";
import type { FloatingAction, FloatingCommand, FloatingState } from "@shared/floating.js";
import { rpc } from "../rpc.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { DICTATION_MIC_ERROR, NO_SOURCES_ERROR, PICKER_REQUIRED_ERROR, useRecordingStore } from "../stores/recordingStore.js";
import type { DesktopControls } from "./useDesktopControls.js";

type Options = {
  desktop: DesktopControls;
  startRecording: (origin: "floating") => void;
  stopRecording: () => void;
  saveDictationAndSwitchToNewMeeting: (revealRecorder: () => void) => void;
  onOpenRecording: (id: string) => void;
};

type AudioIssue = FloatingState["audioIssue"];
type Notice = { audioIssue?: AudioIssue } & (
  | { phase: "saved"; id: string; durationMs: number; count: number }
  | { phase: "copy"; mode: "dictation"; copyStatus?: FloatingState["copyStatus"] }
  | { phase: "inserted" | "local-saved" | "retry" | "error"; mode: FloatingState["mode"] });

function snapshot(notice?: Notice, revision = 0): FloatingState {
  const {
    sessionState: session, micEnabled, systemAudioEnabled, elapsedMs, platform, nativeSystemAudioAvailable,
    nativeMicReceiveState, nativeMicInterrupted, nativeSystemReceiveState, recordingLimitTracks,
  } = useRecordingStore.getState();
  const { meeting, armed } = useMeetingStore.getState();
  const { phase: dictation, result } = useDictationStore.getState();
  const active = session.type === "recording" || session.type === "degraded";
  const tracks = active ? session.activeTracks : session.type === "acquiring" ? session.requestedTracks : null;
  // The bar uses "saving" to disable controls during both flush and acquisition cancellation.
  const phase = active ? "recording"
    : session.type === "acquiring" ? "starting"
    : session.type === "stopping" || session.type === "cancelling" ? "saving"
    : dictation === "transcribing" ? "transcribing"
    : notice?.phase ?? "idle";
  const saved = notice?.phase === "saved" ? notice : null;
  const limited = recordingLimitTracks[0];
  const issue: AudioIssue = recordingLimitTracks.length > 1 ? "both-limit"
    : limited ? `${limited}-limit`
    : session.type === "degraded" && session.lostTracks[0] ? `${session.lostTracks[0]}-stopped`
    : nativeMicReceiveState === "gap" && tracks?.includes("mic") ? "mic-gap"
    : nativeSystemReceiveState === "gap" && tracks?.includes("system") ? "system-gap"
    : nativeMicInterrupted && tracks?.includes("mic") ? "mic-resumed"
    : undefined;
  return {
    phase, revision,
    checkField: phase === "copy" && (result?.reason === "failed" || result?.reason === "timeout"),
    copyStatus: notice?.phase === "copy" ? notice.copyStatus : undefined,
    mode: notice ? (notice.phase === "saved" ? "meeting" : notice.mode)
      : meeting || armed ? "meeting" : dictation !== "idle" ? "dictation" : "recorder",
    elapsedMs: saved?.durationMs ?? (active || phase === "saving" ? Math.floor(elapsedMs) : 0),
    level: 0,
    canStart: phase === "idle" && dictation === "idle" && (micEnabled || systemAudioEnabled),
    needsPicker: phase === "idle" && systemAudioEnabled && !nativeSystemAudioAvailable && platform !== "browser-preview",
    audioIssue: active ? issue : notice?.audioIssue,
    noteCount: saved?.count ?? meeting?.notes.length ?? 0,
    mic: tracks ? tracks.includes("mic") : micEnabled,
    system: tracks ? tracks.includes("system") : systemAudioEnabled,
  };
}

// getByteTimeDomainData works even when the main window stops receiving rAF.
function createMeter() {
  const buffers = new WeakMap<AnalyserNode, Uint8Array<ArrayBuffer>>();
  return (node: AnalyserNode | null) => {
    if (!node) return 0;
    let data = buffers.get(node);
    if (data?.length !== node.fftSize) {
      data = new Uint8Array(node.fftSize);
      buffers.set(node, data);
    }
    node.getByteTimeDomainData(data);
    let sum = 0;
    for (const byte of data) sum += ((byte - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / data.length) * 2);
  };
}

export function useFloatingRecorder(options: Options) {
  const current = useRef(options);
  current.current = options;
  const [state, setState] = useState(() => snapshot());
  const dispatch = useRef<(action: FloatingAction) => void>(() => {});
  const onAction = useCallback((action: FloatingAction) => dispatch.current(action), []);

  useEffect(() => {
    const meter = createMeter();
    let tick: ReturnType<typeof setTimeout> | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let notice: Notice | undefined;
    let lastIssue: AudioIssue;
    let finalizedId: string | undefined;
    // Revisions change with control ownership, never with meter samples or notes.
    let revision = Date.now();

    function publish(meterOnly = false) {
      clearTimeout(tick);
      const next = snapshot(notice, revision);
      const recorder = useRecordingStore.getState();
      if (next.phase === "recording") {
        lastIssue = next.audioIssue === "mic-gap" || next.audioIssue === "mic-resumed"
          ? "interrupted" : next.audioIssue;
        const { micAnalyser, systemAnalyser, nativeMicLevel, nativeSystemLevel } = recorder;
        next.level = Math.max(
          next.mic ? (micAnalyser ? meter(micAnalyser) : nativeMicLevel) : 0,
          next.system ? (systemAnalyser ? meter(systemAnalyser) : nativeSystemLevel) : 0,
        );
        // Native mic updates arrive directly, even with throttled background timers.
        // Keep a slower fallback for steady levels/silence and the clock.
        const nativeMic = next.mic && !micAnalyser;
        tick = setTimeout(() => publish(true), nativeMic && !systemAnalyser ? 80 : 40);
      }
      // React state carries notices and the browser preview. Desktop meter ticks
      // go straight to the separate floating WebView over RPC.
      if (!meterOnly || recorder.platform === "browser-preview") setState(next);
      if (recorder.platform !== "browser-preview") rpc.send.floatingState(next);
    }

    function show(next?: Notice) {
      clearTimeout(expiry);
      notice = next;
      revision++;
      if (notice) {
        const brief = notice.phase === "inserted" || notice.phase === "local-saved" || notice.phase === "retry" || (notice.phase === "copy" && notice.copyStatus === "copied");
        expiry = setTimeout(() => show(), brief ? 1400 : 6000);
      }
      publish();
    }

    async function copyText() {
      const result = useDictationStore.getState().result;
      if (notice?.phase !== "copy" || result?.status !== "copy" || !result.text ||
          notice.copyStatus === "pending" || notice.copyStatus === "copied") return;
      const pending = { phase: "copy", mode: "dictation", copyStatus: "pending" } as const;
      show(pending);
      // Only the recording owner can resolve the text. The overlay never
      // receives a transcript and cannot supply arbitrary clipboard content.
      const success = await rpc.request.copyDictationText({ text: result.text })
        .then((response) => response.success, () => false);
      if (notice !== pending || useDictationStore.getState().result !== result) return;
      show({ ...pending, copyStatus: success ? "copied" : "failed" });
    }

    const unsubscribeRecording = useRecordingStore.subscribe((next, prev) => {
      const session = next.sessionState;
      if ((session.type === "idle" || session.type === "error") &&
          next.recordingError !== prev.recordingError && useDictationStore.getState().phase === "idle") {
        // Only send known setup cues to the bar. Keep error details in the owner.
        const audioIssue = next.recordingError === NO_SOURCES_ERROR ? "no-input"
          : next.recordingError === DICTATION_MIC_ERROR ? "mic-disabled"
          : next.recordingError === PICKER_REQUIRED_ERROR ? "share-required" : undefined;
        if (audioIssue) return show({ phase: "error", mode: snapshot().mode, audioIssue });
        if (notice?.audioIssue === "no-input" || notice?.audioIssue === "mic-disabled" ||
            notice?.audioIssue === "share-required") return show();
      }
      if (session !== prev.sessionState) {
        finalizedId = undefined;
        if (session.type === "acquiring") lastIssue = undefined;
        if (session.type === "error") return show({ phase: "error", mode: snapshot().mode });
        if (session.type === "idle" && prev.sessionState.type === "stopping") {
          const id = prev.sessionState.sessionId;
          const saved = next.recordings.find((item) => item.id === id);
          const audioIssue = lastIssue ?? (next.recordingError ? "interrupted" : undefined);
          if (saved?.meeting) return show({
            audioIssue,
            phase: "saved", id, durationMs: saved.durationMs, count: saved.meeting.notes.length,
          });
          if (audioIssue) return show({ phase: "error", mode: snapshot().mode, audioIssue });
          finalizedId = saved?.id;
        }
        show();
      } else if (next.platform !== prev.platform || next.micEnabled !== prev.micEnabled ||
                 next.systemAudioEnabled !== prev.systemAudioEnabled ||
                 next.nativeSystemAudioAvailable !== prev.nativeSystemAudioAvailable ||
                 next.nativeMicReceiveState !== prev.nativeMicReceiveState ||
                 next.nativeSystemReceiveState !== prev.nativeSystemReceiveState ||
                 next.recordingLimitTracks !== prev.recordingLimitTracks) publish();
      else if ((session.type === "recording" || session.type === "degraded") &&
               session.activeTracks.includes("mic") && !next.micAnalyser &&
               next.nativeMicLevel !== prev.nativeMicLevel) publish(true);
    });
    const unsubscribeMeeting = useMeetingStore.subscribe((next, prev) => {
      if (next.armed !== prev.armed) show();
      else if (next.meeting !== prev.meeting) publish();
    });
    const unsubscribeDictation = useDictationStore.subscribe((next, prev) => {
      if (next.result && next.result !== prev.result) {
        // A terminal notification from a prior job must not obscure a new
        // recording's controls or override its meeting mode.
        const session = useRecordingStore.getState().sessionState;
        if (session.type === "idle") {
          const { status, copiedToClipboard } = next.result;
          show(status === "copy"
            ? { phase: "copy", mode: "dictation",
                copyStatus: copiedToClipboard === undefined ? undefined : copiedToClipboard ? "copied" : "failed" }
            : { phase: status, mode: "dictation" });
        }
      } else if (next.phase !== prev.phase || next.result !== prev.result) {
        // The session publishes its error before revoking the dictation
        // target. Releasing the target must not dismiss that failure.
        if (notice?.phase === "error" && prev.phase === "recording" && next.phase === "idle") return;
        show();
      }
    });

    function revealRecorder() {
      const { desktop } = current.current;
      if (desktop.pending) return false;
      desktop.setCompactMode(false);
      window.dispatchEvent(new Event("show-recorder"));
      return true;
    }

    dispatch.current = (requested) => {
      const { startRecording, stopRecording, saveDictationAndSwitchToNewMeeting, onOpenRecording } = current.current;
      const { phase, mode, canStart, needsPicker } = snapshot(notice);
      // getDisplayMedia needs a direct click in the owning WebView. A click
      // relayed from a different window cannot transfer user activation.
      const action = requested === "start" && canStart && needsPicker ? "expand" : requested;
      const meeting = useMeetingStore.getState();
      switch (action) {
        case "start":
          if (canStart) startRecording("floating");
          break;
        case "stop":
          if (phase === "recording" || phase === "starting") stopRecording();
          break;
        case "meeting":
          if (phase === "idle") meeting.selectNextRecordingMode(meeting.armed ? "voice" : "meeting");
          else if (phase === "recording" && mode === "dictation") {
            // Dictation captures only the mic. The bar starts a separate recording
            // with the saved Meeting sources after a clean save, or opens Recorder
            // for a Start click if system audio needs a share picker.
            saveDictationAndSwitchToNewMeeting(revealRecorder);
          } else if (phase === "recording") meeting.continueRecordingAsMeeting();
          break;
        case "mark":
          meeting.mark();
          break;
        case "cancel":
          if (phase === "transcribing") useDictationStore.getState().cancel();
          break;
        case "copy":
          if (phase === "copy") void copyText();
          break;
        case "dismiss":
          if (notice) show();
          break;
        case "expand":
        case "minutes": {
          const id = notice?.phase === "saved" ? notice.id : null;
          if (action === "minutes" && !id) return;
          if (!revealRecorder()) return;
          if (action === "minutes" && id) onOpenRecording(id);
          if (notice) show();
          break;
        }
      }
    };
    const confirmLocalSave = (event: Event) => {
      const { sessionState, recordingError } = useRecordingStore.getState();
      const id = (event as CustomEvent<{ recordingId: string }>).detail?.recordingId;
      if (!id || id !== finalizedId || sessionState.type !== "idle" || recordingError ||
          notice || useDictationStore.getState().phase !== "idle") return;
      finalizedId = undefined;
      show({ phase: "local-saved", mode: "recorder" });
    };
    window.addEventListener("dictation-audio-saved", confirmLocalSave);
    const promptRetry = () => {
      const { phase, mode } = snapshot(notice);
      if ((phase === "idle" || phase === "inserted") && !useRecordingStore.getState().recordingError) {
        show({ phase: "retry", mode });
      }
    };
    window.addEventListener("shortcut-retry", promptRetry);
    const handleAction = (event: Event) => {
      const command = (event as CustomEvent<FloatingCommand>).detail;
      // The owner may have advanced again while Bun relayed this action.
      if (command.revision === revision || (command.action === "expand" && command.revision === undefined)) {
        onAction(command.action);
      }
    };
    window.addEventListener("floating-action", handleAction);
    publish();
    return () => {
      unsubscribeRecording();
      unsubscribeMeeting();
      unsubscribeDictation();
      dispatch.current = () => {};
      notice = undefined;
      window.removeEventListener("floating-action", handleAction);
      window.removeEventListener("shortcut-retry", promptRetry);
      window.removeEventListener("dictation-audio-saved", confirmLocalSave);
      clearTimeout(tick);
      clearTimeout(expiry);
    };
  }, [onAction]);

  return { state, onAction };
}
