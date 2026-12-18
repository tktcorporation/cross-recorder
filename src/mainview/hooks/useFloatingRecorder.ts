import { useCallback, useEffect, useRef, useState } from "react";
import type { FloatingAction, FloatingState } from "@shared/floating.js";
import { rpc } from "../rpc.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { useRecordingStore } from "../stores/recordingStore.js";
import type { DesktopControls } from "./useDesktopControls.js";

type Options = {
  desktop: DesktopControls;
  startRecording: () => void;
  stopRecording: () => void;
  onOpenMinutes: (id: string) => void;
};

type Notice =
  | { phase: "saved"; id: string; durationMs: number; count: number }
  | { phase: "copy" | "error"; mode: FloatingState["mode"] };

function snapshot(notice?: Notice): FloatingState {
  const {
    sessionState: session, micEnabled, systemAudioEnabled, elapsedMs, platform, nativeSystemAudioAvailable,
    nativeSystemReceiveState, recordingLimitTracks,
  } = useRecordingStore.getState();
  const { meeting, armed } = useMeetingStore.getState();
  const dictation = useDictationStore.getState().phase;
  const active = session.type === "recording" || session.type === "degraded";
  const tracks = active ? session.activeTracks : session.type === "acquiring" ? session.requestedTracks : null;
  const phase = active ? "recording"
    : session.type === "acquiring" ? "starting"
    : session.type === "stopping" || session.type === "cancelling" ? "saving"
    : dictation === "transcribing" ? "transcribing"
    : notice?.phase ?? "idle";
  const saved = notice?.phase === "saved" ? notice : null;
  return {
    phase,
    mode: notice ? (notice.phase === "saved" ? "meeting" : notice.mode)
      : meeting || armed ? "meeting" : dictation !== "idle" ? "dictation" : "recorder",
    elapsedMs: saved?.durationMs ?? (active || phase === "saving" ? Math.floor(elapsedMs) : 0),
    level: 0,
    canStart: phase === "idle" && dictation === "idle" && (micEnabled || systemAudioEnabled),
    needsPicker: phase === "idle" && systemAudioEnabled && !nativeSystemAudioAvailable && platform !== "browser-preview",
    warning: active && (session.type === "degraded" || nativeSystemReceiveState === "gap" || recordingLimitTracks.length > 0),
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
    let interval: ReturnType<typeof setInterval> | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let notice: Notice | undefined;

    function publish() {
      const next = snapshot(notice);
      const recorder = useRecordingStore.getState();
      if (next.phase === "recording") {
        const { micAnalyser, systemAnalyser, nativeSystemLevel } = recorder;
        next.level = Math.max(
          next.mic ? meter(micAnalyser) : 0,
          next.system ? (systemAnalyser ? meter(systemAnalyser) : nativeSystemLevel) : 0,
        );
        interval ??= setInterval(publish, 84);
      } else {
        clearInterval(interval);
        interval = undefined;
      }
      setState(next);
      if (recorder.platform && recorder.platform !== "browser-preview") rpc.send.floatingState(next);
    }

    function show(next?: Notice) {
      clearTimeout(expiry);
      notice = next;
      if (notice) expiry = setTimeout(() => show(), 6000);
      publish();
    }

    const unsubscribeRecording = useRecordingStore.subscribe((next, prev) => {
      const session = next.sessionState;
      if (session !== prev.sessionState) {
        if (session.type === "error") return show({ phase: "error", mode: snapshot().mode });
        if (session.type === "idle" && prev.sessionState.type === "stopping") {
          const id = prev.sessionState.sessionId;
          const saved = next.recordings.find((item) => item.id === id);
          if (saved?.meeting) return show({
            phase: "saved", id, durationMs: saved.durationMs, count: saved.meeting.notes.length,
          });
          if (next.recordingError) return show({ phase: "error", mode: snapshot().mode });
        }
        show();
      } else if (next.platform !== prev.platform || next.micEnabled !== prev.micEnabled ||
                 next.systemAudioEnabled !== prev.systemAudioEnabled ||
                 next.nativeSystemAudioAvailable !== prev.nativeSystemAudioAvailable ||
                 next.nativeSystemReceiveState !== prev.nativeSystemReceiveState ||
                 next.recordingLimitTracks !== prev.recordingLimitTracks) publish();
    });
    const unsubscribeMeeting = useMeetingStore.subscribe((next, prev) => {
      if (next.armed !== prev.armed) show();
      else if (next.meeting !== prev.meeting) publish();
    });
    const unsubscribeDictation = useDictationStore.subscribe((next, prev) => {
      if (next.result && next.result !== prev.result && next.result.status !== "inserted") {
        show({ phase: next.result.status, mode: "dictation" });
      } else if (next.phase !== prev.phase || next.result !== prev.result) {
        // The session publishes its error before revoking the dictation
        // target. Releasing the target must not dismiss that failure.
        if (notice?.phase === "error" && prev.phase === "recording" && next.phase === "idle") return;
        show();
      }
    });

    dispatch.current = (requested) => {
      const { desktop, startRecording, stopRecording, onOpenMinutes } = current.current;
      const { phase, canStart, needsPicker } = snapshot(notice);
      // getDisplayMedia needs a direct click in the owning WebView. A click
      // relayed from a different window cannot transfer user activation.
      const action = requested === "start" && canStart && needsPicker ? "expand" : requested;
      const meeting = useMeetingStore.getState();
      switch (action) {
        case "start":
          if (canStart) startRecording();
          break;
        case "stop":
          if (phase === "recording" || phase === "starting") stopRecording();
          break;
        case "meeting":
          if (phase === "idle") meeting.setArmed(!meeting.armed);
          else if (phase === "recording") meeting.promoteToMeeting();
          break;
        case "mark":
          meeting.mark();
          break;
        case "cancel":
          if (phase === "transcribing") useDictationStore.getState().cancel();
          break;
        case "dismiss":
          if (notice) show();
          break;
        case "expand":
        case "minutes": {
          if (desktop.pending) return;
          const id = notice?.phase === "saved" ? notice.id : null;
          if (action === "minutes" && !id) return;
          desktop.setCompactMode(false);
          window.dispatchEvent(new Event("show-recorder"));
          if (action === "minutes" && id) onOpenMinutes(id);
          if (notice) show();
          break;
        }
      }
    };
    const handleAction = (event: Event) => onAction((event as CustomEvent<{ action: FloatingAction }>).detail.action);
    window.addEventListener("floating-action", handleAction);
    publish();
    return () => {
      unsubscribeRecording();
      unsubscribeMeeting();
      unsubscribeDictation();
      dispatch.current = () => {};
      window.removeEventListener("floating-action", handleAction);
      clearInterval(interval);
      clearTimeout(expiry);
    };
  }, [onAction]);

  return { state, onAction };
}
