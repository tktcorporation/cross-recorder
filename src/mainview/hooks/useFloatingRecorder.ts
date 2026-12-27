import { useEffect, useState } from "react";
import type { DictationCue } from "@shared/dictationCue.js";
import { playDictationCue } from "../audio/DictationCue.js";
import { usesCaptureMeter, type FloatingState } from "@shared/floating.js";
import { rpc } from "../rpc.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { DICTATION_MIC_ERROR, NO_SOURCES_ERROR, PICKER_REQUIRED_ERROR, useRecordingStore } from "../stores/recordingStore.js";

type AudioIssue = FloatingState["audioIssue"];
type Notice = { audioIssue?: AudioIssue } & (
  | { phase: "saved"; durationMs: number }
  | { phase: "copy"; mode: "dictation"; copyStatus?: FloatingState["copyStatus"] }
  | { phase: "retry"; mode: FloatingState["mode"]; retryKey?: FloatingState["retryKey"] }
  | { phase: "inserted" | "paste-sent" | "local-saved" | "library-saved" | "error"; mode: FloatingState["mode"] });

function cueDictation(cue: DictationCue) {
  const { platform } = useRecordingStore.getState();
  if (platform === "win32" || platform === "linux") return playDictationCue(cue);
  if (platform !== "darwin") return;
  try {
    rpc.send.dictationCue({ cue });
  } catch {
    // A failed notification must never interrupt the recording transition.
    console.warn("Could not send dictation cue");
  }
}

function snapshot(notice?: Notice, revision = 0): FloatingState {
  const {
    sessionState: session, micEnabled, systemAudioEnabled, elapsedMs,
    nativeMicReceiveState, nativeMicInterrupted, nativeSystemReceiveState, recordingLimitTracks,
  } = useRecordingStore.getState();
  const { meeting, armed } = useMeetingStore.getState();
  const { phase: dictation, result } = useDictationStore.getState();
  const active = session.type === "recording" || session.type === "degraded";
  const tracks = active ? session.activeTracks : session.type === "acquiring" ? session.requestedTracks : null;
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
    retryKey: notice?.phase === "retry" ? notice.retryKey : undefined,
    checkField: phase === "copy" && (result?.reason === "failed" || result?.reason === "timeout"),
    copyStatus: notice?.phase === "copy" ? notice.copyStatus : undefined,
    mode: notice ? (notice.phase === "saved" ? "meeting" : notice.mode)
      : meeting || armed ? "meeting" : dictation !== "idle" ? "dictation" : "recorder",
    elapsedMs: saved?.durationMs ?? (active || phase === "saving" ? Math.floor(elapsedMs) : 0),
    level: 0,
    audioIssue: active ? issue : notice?.audioIssue,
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

export function useFloatingRecorder() {
  const [state, setState] = useState(() => snapshot());

  useEffect(() => {
    const meter = createMeter();
    let tick: ReturnType<typeof setTimeout> | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let notice: Notice | undefined;
    let lastIssue: AudioIssue;
    let cueSessionId: string | undefined;
    let finalizedId: string | undefined;
    // Meter samples share the revision of the current session or notice.
    let revision = Date.now();

    let meterSessionId: string | undefined;
    function publish(meterOnly = false) {
      clearTimeout(tick);
      const next = snapshot(notice, revision);
      const recorder = useRecordingStore.getState();
      const session = recorder.sessionState;
      // Bun receives both native RMS and WebAudio PCM even when the owner's
      // sampling timer is throttled. Keep lifecycle and warnings here.
      meterSessionId = usesCaptureMeter(next.mode) && (session.type === "recording" || session.type === "degraded")
        ? session.sessionId : undefined;
      if (next.phase === "recording") {
        lastIssue = next.audioIssue === "mic-gap" || next.audioIssue === "mic-resumed"
          ? "interrupted" : next.audioIssue;
        if (!meterSessionId && recorder.platform !== "browser-preview") {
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
      }
      // Only the desktop indicator needs meter samples.
      if (!meterOnly) setState(next);
      if (recorder.platform !== "browser-preview") rpc.send.floatingState(meterSessionId ? { ...next, meterSessionId } : next);
    }

    function show(next?: Notice) {
      clearTimeout(expiry);
      notice = next;
      revision++;
      if (notice) {
        const brief = notice.phase === "inserted" || notice.phase === "paste-sent" ||
          notice.phase === "local-saved" || notice.phase === "retry" ||
          (notice.phase === "copy" && notice.copyStatus === "copied");
        expiry = setTimeout(() => show(), brief ? 1400 : 6000);
      }
      publish();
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
        if (session.type === "recording" && prev.sessionState.type !== "recording" &&
            session.activeTracks.includes("mic") && !session.activeTracks.includes("system") &&
            useDictationStore.getState().phase === "recording" && snapshot().mode === "dictation") {
          cueSessionId = session.sessionId;
          cueDictation("start");
        }
        if (session.type === "error") return show({ phase: "error", mode: snapshot().mode });
        if (session.type === "idle" && prev.sessionState.type === "stopping") {
          const id = prev.sessionState.sessionId;
          const saved = next.recordings.find((item) => item.id === id);
          const audioIssue = lastIssue ?? (next.recordingError ? "interrupted" : undefined);
          if (saved?.meeting) return show({
            audioIssue,
            phase: "saved", durationMs: saved.durationMs,
          });
          if (audioIssue) return show({ phase: "error", mode: snapshot().mode, audioIssue });
          finalizedId = saved?.id;
        }
        show();
      } else if (next.platform !== prev.platform || next.micEnabled !== prev.micEnabled ||
                 next.systemAudioEnabled !== prev.systemAudioEnabled ||
                 next.nativeMicReceiveState !== prev.nativeMicReceiveState ||
                 next.nativeSystemReceiveState !== prev.nativeSystemReceiveState ||
                 next.recordingLimitTracks !== prev.recordingLimitTracks) publish();
      else if (!meterSessionId && (session.type === "recording" || session.type === "degraded") &&
               session.activeTracks.includes("mic") && !next.micAnalyser &&
               next.nativeMicLevel !== prev.nativeMicLevel) publish(true);
    });
    const unsubscribeMeeting = useMeetingStore.subscribe((next, prev) => {
      if (next.armed !== prev.armed) show();
      else if (Boolean(next.meeting) !== Boolean(prev.meeting)) publish();
    });
    const unsubscribeDictation = useDictationStore.subscribe((next, prev) => {
      const completing = prev.phase === "transcribing" && next.phase === "idle" &&
        cueSessionId !== undefined && cueSessionId === next.result?.recordingId;
      if (next.phase === "idle") cueSessionId = undefined;
      if (next.result && next.result !== prev.result) {
        // A terminal notification from a prior job must not obscure a new
        // recording or override its meeting mode.
        const session = useRecordingStore.getState().sessionState;
        if (session.type === "idle") {
          const { status, copiedToClipboard } = next.result;
          show(status === "copy"
            ? { phase: "copy", mode: "dictation",
                copyStatus: copiedToClipboard === undefined ? undefined : copiedToClipboard ? "copied" : "failed" }
            : { phase: status, mode: "dictation" });
          // The Mac helper already cued paste-sent at dispatch, before clipboard cleanup.
          if (completing && next.result.text.trim() && (status === "inserted" ||
              (status === "copy" && copiedToClipboard === true))) cueDictation("complete");
        }
      } else if (notice?.phase === "copy" && next.manualCopy && next.manualCopy !== prev.manualCopy) {
        // Keep active notices in sync without reopening an expired one.
        show({ ...notice, copyStatus: next.manualCopy });
      } else if (next.phase !== prev.phase || next.result !== prev.result) {
        // The session publishes its error before revoking the dictation
        // target. Releasing the target must not dismiss that failure.
        if (notice?.phase === "error" && prev.phase === "recording" && next.phase === "idle") return;
        // Promotion cancels dictation synchronously before setting the meeting.
        // Only switch back to owner sampling if capture stays in recorder mode.
        if (prev.phase === "recording" && next.phase === "idle" && meterSessionId) {
          const id = meterSessionId;
          queueMicrotask(() => {
            if (meterSessionId === id && snapshot().mode === "recorder") show();
          });
          return;
        }
        show();
      }
    });

    const confirmLocalSave = (event: Event) => {
      const { sessionState, recordingError } = useRecordingStore.getState();
      const id = (event as CustomEvent<{ recordingId: string }>).detail?.recordingId;
      if (!id || id !== finalizedId || sessionState.type !== "idle" || recordingError ||
          notice || useDictationStore.getState().phase !== "idle") return;
      finalizedId = undefined;
      show({ phase: "local-saved", mode: "recorder" });
    };
    window.addEventListener("dictation-audio-saved", confirmLocalSave);
    const promptRetry = (event: Event) => {
      const { phase, mode } = snapshot(notice);
      if ((phase === "idle" || phase === "inserted" || phase === "paste-sent") && !useRecordingStore.getState().recordingError) {
        const fn = event instanceof CustomEvent && event.detail?.key === "Fn";
        show({ phase: "retry", mode: fn ? "dictation" : mode, retryKey: fn ? "Fn" : undefined });
      }
    };
    window.addEventListener("shortcut-retry", promptRetry);
    publish();
    return () => {
      meterSessionId = undefined;
      unsubscribeRecording();
      unsubscribeMeeting();
      unsubscribeDictation();
      window.removeEventListener("shortcut-retry", promptRetry);
      window.removeEventListener("dictation-audio-saved", confirmLocalSave);
      clearTimeout(tick);
      clearTimeout(expiry);
    };
  }, []);

  return state;
}
