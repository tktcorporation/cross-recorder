import { useCallback, useEffect, useRef } from "react";
import {
  useRecordingStore,
  DICTATION_MIC_ERROR,
  MENU_MIC_ERROR,
  SHORTCUT_MIC_ERROR,
  NO_SOURCES_ERROR,
  PICKER_REQUIRED_ERROR,
  selectRecordingState,
} from "../stores/recordingStore.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { readPreferences } from "../lib/dictationPreferences.js";
import { useRpc } from "./useRpc.js";
import { useWindowEvent } from "./useWindowEvent.js";
import { RecordingSession } from "@audio/RecordingSession.js";
import { waitForStartup } from "@audio/waitForStartup.js";
import { AudioCaptureManager } from "@audio/AudioCaptureManager.js";
import type { SessionState } from "@audio/types.js";
import type { MeetingNotes, RecordingTrackLimit, TrackKind } from "@shared/types.js";

const shortcutGuardMs = 650;

// The picker must open in the focused owner while its user gesture is valid.
function needsPickerGesture() {
  const { nativeSystemAudioAvailable, platform } = useRecordingStore.getState();
  return !nativeSystemAudioAvailable && platform !== "browser-preview" &&
    (typeof document === "undefined" || !document.hasFocus() || !navigator.userActivation?.isActive);
}

type StopIntent =
  | { type: "automatic" }
  | { type: "stop-recording" }
  | { type: "insert-dictation"; holdReleased: boolean; stoppedAt: number }
  | { type: "save-dictation-only" };

type Finalization = {
  meeting?: MeetingNotes;
  incompleteAudio?: true;
  recoverInterruptedDictation?: true;
  holdReleased?: true;
  stoppedAt?: number;
};

function savedMeetingMatches(snapshot: MeetingNotes, saved: MeetingNotes | undefined) {
  return saved?.startedAtMs === snapshot.startedAtMs &&
    saved.notes?.length === snapshot.notes.length &&
    snapshot.notes.every(({ atMs, text }, index) =>
      saved.notes[index]?.atMs === atMs && saved.notes[index]?.text === text);
}

type NativeNotification =
  | { type: "error"; track: TrackKind; sessionId: string; reason: string }
  | { type: "receive"; track: TrackKind; sessionId: string; status: "gap" | "receiving" };

export function useRecording() {
  const { request } = useRpc();
  const sessionRef = useRef<RecordingSession | null>(null);
  const managerRef = useRef<AudioCaptureManager | null>(null);
  const acquisitionRef = useRef<AbortController | null>(null);
  const finalization = useRef<Finalization>({});
  const stopIntent = useRef<StopIntent>({ type: "automatic" });
  const captureStopped = useRef(false);
  const earlyFnRelease = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pendingNativeRef = useRef<NativeNotification[]>([]);
  const pendingTrackLimitsRef = useRef<RecordingTrackLimit[]>([]);

  const sessionState = useRecordingStore((s) => s.sessionState);
  const setSessionState = useRecordingStore((s) => s.setSessionState);
  const updateStatus = useRecordingStore((s) => s.updateStatus);
  const setCurrentSessionId = useRecordingStore((s) => s.setCurrentSessionId);
  const addRecording = useRecordingStore((s) => s.addRecording);
  const setMicAnalyser = useRecordingStore((s) => s.setMicAnalyser);
  const setSystemAnalyser = useRecordingStore((s) => s.setSystemAnalyser);
  const setRecordingError = useRecordingStore((s) => s.setRecordingError);
  const addRecordingLimitTrack = useRecordingStore((s) => s.addRecordingLimitTrack);
  const clearRecordingLimits = useRecordingStore((s) => s.clearRecordingLimits);
  const ensurePlatform = useRef<((signal: AbortSignal) => Promise<void>) | null>(null);
  const backgroundStart = useRef(false);
  const setNativeMicReceiveState = useRecordingStore((s) => s.setNativeMicReceiveState);
  const setNativeMicLevel = useRecordingStore((s) => s.setNativeMicLevel);
  const setNativeSystemAudioAvailable = useRecordingStore(
    (s) => s.setNativeSystemAudioAvailable,
  );
  const setNativeSystemLevel = useRecordingStore(
    (s) => s.setNativeSystemLevel,
  );
  const setNativeSystemReceiveState = useRecordingStore((s) => s.setNativeSystemReceiveState);
  const setPlatform = useRecordingStore((s) => s.setPlatform);

  // --- Platform detection ---

  useEffect(() => {
    let active = true;
    const detect = () => request.getPlatform({}).then((result) => {
      if (!active) return;
      setNativeSystemAudioAvailable(result.nativeSystemAudioAvailable);
      useRecordingStore.getState().setNativeMicAvailable(result.nativeMicAvailable === true);
      setPlatform(result.platform);
      return true;
    }, () => false);
    // Share the startup query. Only a rejected RPC warrants one retry per
    // acquisition; an explicit "unavailable" is still a successful response.
    let ready = detect();
    ensurePlatform.current = async (signal) => {
      if (await ready || !active || signal.aborted) return;
      ready = detect();
      await ready;
    };
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Helper functions (stable via refs) ---

  function stopStatusTimer() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }

  function startStatusTimer() {
    stopStatusTimer();
    timerRef.current = setInterval(() => {
      if (managerRef.current) {
        updateStatus(
          managerRef.current.getElapsedMs(),
          managerRef.current.getTotalBytes(),
        );
      }
    }, 100);
  }

  function cleanupResources() {
    earlyFnRelease.current = false;
    stopStatusTimer();
    useMeetingStore.getState().clearMeetingAndRestoreVoice();
    acquisitionRef.current?.abort();
    acquisitionRef.current = null;
    managerRef.current = null;
    pendingTrackLimitsRef.current = [];
    pendingNativeRef.current = [];
    setNativeSystemReceiveState(null);
    setCurrentSessionId(null);
    setMicAnalyser(null);
    setNativeMicReceiveState(null);
    setSystemAnalyser(null);
    setNativeSystemLevel(0);
    updateStatus(0, 0);
  }

  function handleNativeNotification(notification: NativeNotification) {
    const session = sessionRef.current;
    const manager = managerRef.current;
    if (!session || !manager || manager.getSessionId() !== notification.sessionId) return;
    const state = session.getState();
    const { track } = notification;
    if (state.type === "acquiring") {
      if (state.requestedTracks.includes(track)) pendingNativeRef.current.push(notification);
      return;
    }
    if (
      (state.type !== "recording" && state.type !== "degraded") ||
      state.sessionId !== notification.sessionId ||
      !state.activeTracks.includes(track)
    ) return;
    if (notification.type === "receive") {
      if (track === "mic") {
        setNativeMicReceiveState(notification.status);
      } else {
        setNativeSystemReceiveState(notification.status);
        if (notification.status === "gap") setNativeSystemLevel(0);
      }
      return;
    }
    if (track === "mic") {
      setRecordingError(`Microphone stopped. ${notification.reason}`);
      setNativeMicReceiveState(null);
      setMicAnalyser(null);
    } else {
      setRecordingError(`System audio stopped. ${notification.reason}`);
      setNativeSystemReceiveState(null);
      setNativeSystemLevel(0);
      setSystemAnalyser(null);
    }
    manager.stopTrack(track);
    session.dispatch({ type: "TRACK_LOST", track });
  }

  async function handleAcquiring(requestedTracks: TrackKind[]) {
    const session = sessionRef.current;
    if (!session) return;
    const controller = new AbortController();
    acquisitionRef.current = controller;
    let acquired = false;
    try {
      // Both mic paths await a dictation session token. WebView prompts wait
      // for any startup focus check to settle, even if it fails. macOS checks
      // the destination after transcription and can return the token early for a native mic.
      const dictation = useDictationStore.getState();
      // The saved AVFoundation input also needs native capture on a cold
      // foreground start, before the platform RPC has populated the store.
      // A menu selection may still be checking the device. A shortcut
      // must never open the previous microphone during that check.
      const { selectedMicId: savedMic, pendingMicChoice, audioMode, failedMicChoices } = useRecordingStore.getState();
      const choice = requestedTracks.includes("mic")
        ? pendingMicChoice ?? (failedMicChoices[audioMode] ? false : null) : null;
      const needsPlatform = backgroundStart.current || requestedTracks.includes("system") ||
        savedMic?.startsWith("avf:") || choice !== null;
      // Device acquisition has not started. A cancelled hold can release
      // this wait immediately. The dictation store discards late tokens.
      const [dictationToken, , confirmed] = await waitForStartup(Promise.all([
        dictation.phase === "recording" ? dictation.waitForTarget() : undefined,
        needsPlatform ? ensurePlatform.current?.(controller.signal) : undefined,
        choice,
      ]), controller.signal);
      if (sessionRef.current !== session) return;
      if (session.getState().type === "cancelling") {
        session.dispatch({ type: "CANCELLED" });
        return;
      }

      if (confirmed === false) {
        useRecordingStore.setState(s => ({ failedMicChoices: { ...s.failedMicChoices, [audioMode]: false } }));
        throw new Error(MENU_MIC_ERROR);
      }

      // The shortcut can arrive before the initial platform query resolves.
      // Never try a display picker from a hidden owner or consume a stale click.
      if (backgroundStart.current && requestedTracks.includes("system") && needsPickerGesture()) {
        session.dispatch({ type: "ERROR", reason: PICKER_REQUIRED_ERROR });
        return;
      }

      if (dictation.phase === "recording" && !dictationToken) {
        session.dispatch({ type: "ERROR", reason: "Could not prepare dictation. Try the shortcut again." });
        return;
      }

      // This manager owns its snapshot across asynchronous PCM flushing,
      // even if the view unmounts and the next recording starts meanwhile.
      const metadata: Finalization = {};
      finalization.current = metadata;
      const manager = new AudioCaptureManager({
        checkSystemAudioPermission: (p) =>
          request.checkSystemAudioPermission(p),
        startRecordingSession: (p) => request.startRecordingSession(dictationToken ? { ...p, dictationToken } : p),
        saveRecordingChunk: (p) => request.saveRecordingChunk(p),
        finalizeRecording: (p) => {
          // Only a duration can cross to Bun. The clocks have different origins.
          const { stoppedAt, ...fields } = metadata;
          const elapsed = stoppedAt === undefined ? undefined : performance.now() - stoppedAt;
          return request.finalizeRecording({
            ...p, ...fields,
            ...(elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 0 && !p.incompleteAudio &&
              { dictationDrainMs: elapsed }),
          });
        },
        cancelRecording: (p) => request.cancelRecording(p),
      });
      managerRef.current = manager;

      // One input can disconnect or fail to write while the other is
      // still awaiting permission. Replay those events after ACQUIRED.
      const earlyEvents: Array<() => void> = [];
      const whenReady = (notify: () => void) => {
        if (managerRef.current !== manager) return;
        if (session.getState().type === "acquiring") earlyEvents.push(notify);
        else notify();
      };
      manager.onTrackEnded((track) => whenReady(() => {
        const state = session.getState();
        if ((state.type !== "recording" && state.type !== "degraded") ||
            !state.activeTracks.includes(track)) return;
        manager.stopTrack(track);
        if (track === "mic") setMicAnalyser(null);
        else setSystemAnalyser(null);
        setRecordingError(track === "mic" ? "Microphone disconnected." : "System audio stopped.");
        session.dispatch({ type: "TRACK_LOST", track });
      }));
      manager.onError((reason) => whenReady(() => {
        const state = session.getState();
        if (state.type === "cancelling") return;
        useDictationStore.getState().cancel();
        setRecordingError(reason === "chunk_write_failed"
          ? "Could not save all audio. Check your disk space and recording folder permissions."
          : reason);
        // A write failure during flush must not interrupt finalization.
        if (state.type === "recording" || state.type === "degraded") {
          session.dispatch({ type: "ERROR", reason });
        }
      }));

      // WKWebView can defer getUserMedia and device enumeration until the
      // owning window is visible. Never replace an unknown device with default.
      const { selectedMicId, selectedMicLabel, nativeMicAvailable, nativeSystemAudioAvailable, platform } =
        useRecordingStore.getState();
      const micEnabled = requestedTracks.includes("mic");
      const systemAudioEnabled = requestedTracks.includes("system");
      const deviceId = selectedMicId?.startsWith("avf:") ? selectedMicId : undefined;
      const nativeMic = micEnabled && (backgroundStart.current || Boolean(deviceId)) &&
        platform === "darwin" && nativeMicAvailable;
      if (micEnabled && deviceId && !nativeMic) throw new Error("Choose a microphone in Recorder or reinstall the app.");
      if (micEnabled && backgroundStart.current && !nativeMic && (platform === "darwin" || !platform) &&
          typeof document !== "undefined" && document.hidden) {
        throw new Error("Background microphone unavailable. Open Recorder to start or reinstall the app.");
      }
      if (nativeMic && !deviceId && selectedMicId && !selectedMicLabel?.trim()) throw new Error(SHORTCUT_MIC_ERROR);
      const sessionId = await manager.start({
        ...(useMeetingStore.getState().meeting ? { meeting: true } : {}),
        signal: controller.signal,
        micEnabled,
        systemAudioEnabled,
        micDeviceId: micEnabled ? selectedMicId ?? undefined : undefined,
        nativeSystemAudio: nativeSystemAudioAvailable && systemAudioEnabled,
        nativeMic: deviceId && nativeMic ? { deviceId, label: null }
          : nativeMic ? { label: selectedMicId ? selectedMicLabel : null } : undefined,
      });
      acquired = true;
      // Capture releases late device grants. A session that finished opening
      // just before cancellation still needs to be closed here.
      if (sessionRef.current !== session || session.getState().type === "cancelling") {
        await manager.cancel();
        session.dispatch({ type: "CANCELLED" });
        return;
      }

      // Expose AnalyserNodes (system analyser is null when using native capture)
      setMicAnalyser(manager.getMicAnalyser());
      setSystemAnalyser(manager.getSystemAnalyser());

      // Notify state machine that acquisition succeeded
      session.dispatch({
        type: "ACQUIRED",
        sessionId,
        tracks: requestedTracks,
      });
      // Native capture can emit events before the start RPC resolves.
      // Keep only this manager's early notification, then apply the usual
      // session/active-track guards once ACQUIRED has established identity.
      const pending = pendingTrackLimitsRef.current;
      pendingTrackLimitsRef.current = [];
      for (const notification of pending) {
        session.dispatch({ type: "TRACK_LIMIT_REACHED", ...notification });
      }
      const nativePending = pendingNativeRef.current;
      pendingNativeRef.current = [];
      for (const notification of nativePending) handleNativeNotification(notification);
      for (const notify of earlyEvents) notify();
      // Only overlap loading with a confirmed dictation that survived early capture errors.
      if (dictationToken) {
        void Promise.resolve().then(() => {
          if (session.getState().type === "recording" && useDictationStore.getState().phase === "recording" &&
              readPreferences().fillerModel === "ollama") {
            return request.prepareOllamaFillers({ token: dictationToken, sessionId });
          }
        }).catch(() => {});
      }
    } catch (err) {
      // Dismissing the browser prompt can reject with NotAllowedError.
      // Keep real cleanup failures visible even after a cancellation.
      if (!acquired && controller.signal.aborted &&
          (err === controller.signal.reason ||
            (err instanceof Error && (err.name === "NotAllowedError" || err.name === "AbortError")))) {
        session.dispatch({ type: "CANCELLED" });
        return;
      }
      console.error("Failed to acquire devices:", err);
      const reason = err instanceof Error ? err.message : "Unknown error";
      session.dispatch({ type: "ERROR", reason });
    }
  }

  async function finalizeRecording(intent: StopIntent) {
    const session = sessionRef.current;
    if (!session) return;
    stopStatusTimer();
    const meeting = useMeetingStore.getState().snapshot();
    const payload = finalization.current;
    let savedDictationId: string | undefined;
    let notesSaved = false;
    try {
      if (managerRef.current) {
        if (meeting) payload.meeting = meeting;
        const { nativeMicInterrupted, nativeMicAvailable, platform } = useRecordingStore.getState();
        if (nativeMicInterrupted) payload.incompleteAudio = true;
        if (platform === "darwin" && intent.type === "insert-dictation") {
          if (intent.holdReleased) payload.holdReleased = true;
          if (!meeting && !nativeMicInterrupted) payload.stoppedAt = intent.stoppedAt;
        }
        // The host can detect a gap during the final drain, after live events stop.
        if (!meeting && intent.type === "insert-dictation" && useDictationStore.getState().phase === "recording" &&
            platform === "darwin" && nativeMicAvailable) payload.recoverInterruptedDictation = true;
        const saved = await managerRef.current.stop();
        const metadata = nativeMicInterrupted ? { ...saved, incompleteAudio: true as const } : saved;
        if (meeting) notesSaved = savedMeetingMatches(meeting, metadata.meeting);
        const dictation = useDictationStore.getState();
        addRecording(metadata);
        if (sessionRef.current === session && metadata.incompleteAudio) {
          dictation.cancel();
          if (!useRecordingStore.getState().recordingError) {
            setRecordingError("Only a partial recording was saved. Review the audio in Library.");
          }
        } else {
          switch (intent.type) {
            case "insert-dictation":
              if (sessionRef.current === session && dictation.phase === "recording") dictation.finish(metadata.id);
              break;
            case "save-dictation-only":
              savedDictationId = metadata.id;
              break;
            case "automatic":
            case "stop-recording":
              break;
          }
        }
      }
      session.dispatch({ type: "FINALIZED" });
    } catch (err) {
      console.error("Failed to finalize recording:", err);
      const reason = err instanceof Error ? err.message : "Finalize failed";
      session.dispatch({ type: "ERROR", reason });
    } finally {
      delete payload.meeting;
      if (meeting && !notesSaved) useMeetingStore.getState().keepUnsavedMeeting(meeting);
    }
    if (!savedDictationId || sessionRef.current !== session || session.getState().type !== "idle") return;
    window.dispatchEvent(new CustomEvent("dictation-audio-saved", { detail: { recordingId: savedDictationId } }));
  }

  // A release can only stop the session started by this key.
  const globeMode = useRef<"held" | "locked" | null>(null);

  // Handle side effects for state transitions
  function handleStateTransition(state: SessionState) {
    if (state.type !== "acquiring" && state.type !== "recording" && state.type !== "degraded") {
      globeMode.current = null;
    }
    setSessionState(state);

    switch (state.type) {
      case "acquiring":
        clearTimeout(retryTimer.current);
        captureStopped.current = false;
        useMeetingStore.getState().beginIfArmed();
        clearRecordingLimits();
        pendingTrackLimitsRef.current = [];
        pendingNativeRef.current = [];
        setNativeSystemReceiveState(null);
        setNativeMicReceiveState(null);
        handleAcquiring(state.requestedTracks);
        break;
      case "cancelling":
        useDictationStore.getState().cancel();
        useMeetingStore.getState().clearMeetingAndRestoreVoice();
        acquisitionRef.current?.abort();
        break;
      case "recording":
        acquisitionRef.current = null;
        setCurrentSessionId(state.sessionId);
        startStatusTimer();
        break;
      case "stopping": {
        captureStopped.current = true;
        // STOP enters here synchronously. Track loss, writer failures and WAV
        // limits can also enter stopping without a user request.
        const intent = stopIntent.current;
        stopIntent.current = { type: "automatic" };
        if (intent.type !== "insert-dictation") useDictationStore.getState().cancel();
        setNativeSystemReceiveState(null);
        setNativeSystemLevel(0);
        finalizeRecording(intent);
        break;
      }
      case "error":
        useDictationStore.getState().cancel();
        setRecordingError(state.message);
        cleanupResources();
        break;
      case "idle": {
        // A late mic grant can keep cancellation busy. Only invite another
        // hold once this session has released its devices.
        const retryFn = earlyFnRelease.current;
        cleanupResources();
        if (retryFn && sessionRef.current?.getState().type === "idle" &&
            useDictationStore.getState().phase === "idle" && !useRecordingStore.getState().recordingError) {
          window.dispatchEvent(new CustomEvent("shortcut-retry", { detail: { key: "Fn" } }));
        }
        break;
      }
    }
  }

  // Keep the handler in a ref so the session effect doesn't re-run
  // when dependencies change (which would cancel any active recording).
  const handleStateTransitionRef = useRef(handleStateTransition);
  handleStateTransitionRef.current = handleStateTransition;

  // Initialize RecordingSession — only once on mount
  useEffect(() => {
    const session = new RecordingSession();
    sessionRef.current = session;

    const unsub = session.on("stateChange", (state) => {
      handleStateTransitionRef.current(state);
    });
    const unsubLimits = session.on("trackLimitReached", (notification) => {
      managerRef.current?.stopTrack(notification.trackKind);
      if (notification.trackKind === "mic") {
        setNativeMicReceiveState(null);
        setMicAnalyser(null);
      } else {
        setSystemAnalyser(null);
        setNativeSystemReceiveState(null);
        setNativeSystemLevel(0);
      }
      addRecordingLimitTrack(notification.trackKind);
    });

    return () => {
      unsub();
      unsubLimits();
      clearTimeout(retryTimer.current);
      sessionRef.current = null;
      useDictationStore.getState().cancel();
      const manager = managerRef.current;
      const state = session.getState();
      cleanupResources();
      setSessionState({ type: "idle" });
      // Acquisition and finalization already have an owner awaiting them.
      if (state.type === "recording" || state.type === "degraded") {
        void manager?.cancel().catch((error) => {
          console.error("Failed to release recording devices:", error);
          setRecordingError("Could not release the previous recording session.");
        });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen for status updates from bun process
  useWindowEvent("recording-status", (detail) => {
    const state = sessionRef.current?.getState();
    if (state?.type === "recording" || state?.type === "degraded") {
      updateStatus(detail.elapsedMs, detail.fileSizeBytes);
    }
  }, [updateStatus]);

  useWindowEvent("native-mic-level", (detail) => {
    const state = sessionRef.current?.getState();
    if ((state?.type === "recording" || state?.type === "degraded") &&
        state.sessionId === detail.sessionId && state.activeTracks.includes("mic") &&
        useRecordingStore.getState().nativeMicReceiveState !== "gap") {
      setNativeMicLevel(detail.level);
    }
  }, [setNativeMicLevel]);

  useWindowEvent("native-mic-error", (detail) => {
    handleNativeNotification({ type: "error", track: "mic", ...detail });
  }, []);

  useWindowEvent("native-mic-receive-state", (detail) => {
    handleNativeNotification({ type: "receive", track: "mic", ...detail });
  }, []);

  // Listen for native system audio level updates from bun process
  useWindowEvent("native-system-audio-level", (detail) => {
    const state = sessionRef.current?.getState();
    if (
      (state?.type === "recording" || state?.type === "degraded") &&
      state.activeTracks.includes("system") &&
      state.sessionId === detail.sessionId &&
      useRecordingStore.getState().nativeSystemReceiveState !== "gap"
    ) {
      setNativeSystemLevel(detail.level);
    }
  }, [setNativeSystemLevel]);

  // Listen for native system audio errors (subprocess crash etc.)
  useWindowEvent("native-system-audio-error", (detail) => {
    handleNativeNotification({ type: "error", track: "system", ...detail });
  }, []);

  useWindowEvent("native-system-audio-receive-state", (detail) => {
    handleNativeNotification({ type: "receive", track: "system", ...detail });
  }, []);

  useWindowEvent("recording-track-limit-reached", (detail) => {
    const session = sessionRef.current;
    const manager = managerRef.current;
    if (!session || !manager || manager.getSessionId() !== detail.sessionId) return;
    if (session.getState().type === "acquiring") {
      pendingTrackLimitsRef.current.push(detail);
      return;
    }
    session.dispatch({ type: "TRACK_LIMIT_REACHED", ...detail });
  }, []);

  useWindowEvent("promote-meeting", () => {
    if (useDictationStore.getState().phase === "recording") {
      useMeetingStore.getState().continueRecordingAsMeeting();
    }
  }, []);

  useWindowEvent("dictation-result", (result) => {
    useDictationStore.getState().receive(result);
  }, []);

  const startWithSources = useCallback((context: "foreground" | "background") => {
    const background = context === "background";
    if (useDictationStore.getState().phase !== "idle") return;
    const state = sessionRef.current?.getState();
    if (state?.type !== "idle" && state?.type !== "error") return;
    const { micEnabled, systemAudioEnabled, platform, audioMode } = useRecordingStore.getState();
    const tracks: TrackKind[] = [];
    if (micEnabled) tracks.push("mic");
    if (systemAudioEnabled) tracks.push("system");
    setRecordingError(null);
    if (tracks.length === 0) {
      setRecordingError(audioMode === "voice" ? DICTATION_MIC_ERROR : NO_SOURCES_ERROR);
      return;
    }
    if (background && systemAudioEnabled && platform && needsPickerGesture()) {
      setRecordingError(PICKER_REQUIRED_ERROR);
      return;
    }
    backgroundStart.current = background;
    sessionRef.current?.dispatch({ type: "START", requestedTracks: tracks });
  }, [setRecordingError]);

  const startRecording = useCallback(() => {
    startWithSources("foreground");
  }, [startWithSources]);

  const stopWithIntent = useCallback((holdReleased: boolean) => {
    const session = sessionRef.current;
    const state = session?.getState();
    if (state?.type === "recording" || state?.type === "degraded") {
      stopIntent.current = state.type === "recording" && useDictationStore.getState().phase === "recording"
        ? { type: "insert-dictation", holdReleased, stoppedAt: performance.now() }
        : { type: "stop-recording" };
    }
    // While acquiring, STOP cancels startup without finalizing any audio.
    session?.dispatch({ type: "STOP" });
  }, []);

  const stopRecording = useCallback(() => stopWithIntent(false), [stopWithIntent]);

  const saveDictationAudioOnly = useCallback(() => {
    const session = sessionRef.current;
    if (session?.getState().type !== "recording" || useDictationStore.getState().phase !== "recording") return;
    stopIntent.current = { type: "save-dictation-only" };
    session.dispatch({ type: "STOP" });
  }, []);

  // Global shortcut callbacks have no key-up or repeat flag. Measure from
  // every notification so a held key cannot keep starting new recordings.
  const lastShortcut = useRef(-Infinity);
  useWindowEvent("toggle-recording", ({ globe, shortcutToken }) => {
    if (globe) {
      if (globe === "reset") earlyFnRelease.current = false;
      const { armed, meeting } = useMeetingStore.getState();
      if (armed || meeting) return;
      if (globeMode.current) {
        if (globe === "lock" || (globe === "toggle" && globeMode.current === "held")) globeMode.current = "locked";
        else if (globe === "reset") {
          // Losing the monitor is not consent to paste into the current app.
          if (sessionRef.current?.getState().type === "recording" &&
              useDictationStore.getState().phase === "recording") saveDictationAudioOnly();
          else stopRecording();
        } else if ((globe === "up" && globeMode.current === "held") ||
          ((globe === "down" || globe === "toggle") && globeMode.current === "locked")) {
          earlyFnRelease.current = globeMode.current === "held" && sessionRef.current?.getState().type === "acquiring";
          stopWithIntent(globe === "up");
        }
        return;
      }
      if (globe !== "down" && globe !== "toggle") return;
      const dictation = useDictationStore.getState();
      if (!dictation.enabled) return;
      const type = sessionRef.current?.getState().type;
      if (type !== "idle" && type !== "error") {
        // A global shortcut also starts hands-free dictation. Only a fresh
        // press can finish it, never a release or loss of the key monitor.
        if (dictation.phase === "recording" && (type === "acquiring" || type === "recording")) stopRecording();
        return;
      }
    }

    const now = performance.now();
    const repeated = !globe && now - lastShortcut.current < shortcutGuardMs;
    if (!globe) lastShortcut.current = now;
    clearTimeout(retryTimer.current);
    if (repeated) {
      // Only suggest another press once the guard has expired. Never queue audio.
      if (captureStopped.current && sessionRef.current?.getState().type === "idle") {
        retryTimer.current = setTimeout(() => {
          if (sessionRef.current?.getState().type === "idle" && useDictationStore.getState().phase === "idle") {
            window.dispatchEvent(new Event("shortcut-retry"));
          }
        }, shortcutGuardMs);
      }
      return;
    }

    switch (sessionRef.current?.getState().type) {
      case "idle":
      case "error": {
        const dictation = useDictationStore.getState();
        if (dictation.phase !== "idle") return;
        if (dictation.enabled && !useMeetingStore.getState().armed) {
          setRecordingError(null);
          if (!useRecordingStore.getState().micEnabled) {
            setRecordingError(DICTATION_MIC_ERROR);
            return;
          }
          globeMode.current = globe === "toggle" ? "locked" : globe ? "held" : null;
          backgroundStart.current = true;
          dictation.begin(request, shortcutToken);
          sessionRef.current?.dispatch({ type: "START", requestedTracks: ["mic"] });
        } else {
          startWithSources("background");
        }
        break;
      }
      case "acquiring":
      case "recording":
      case "degraded":
        // The additional hands-free shortcut locks a live hold just like
        // Fn+Space. Promoting to a meeting already revoked dictation.
        if (globeMode.current === "held" && useDictationStore.getState().phase === "recording") {
          globeMode.current = "locked";
        } else {
          stopRecording();
        }
        break;
      // The session owns its cleanup until cancellation or saving finishes.
    }
  }, [request, startWithSources, stopRecording, stopWithIntent, saveDictationAudioOnly, setRecordingError]);

  const recordingState = selectRecordingState(sessionState);

  return {
    recordingState, sessionState, startRecording, stopRecording,
    saveDictationAudioOnly,
  };
}
