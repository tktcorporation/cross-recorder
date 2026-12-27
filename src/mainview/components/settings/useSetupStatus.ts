import { useEffect, useRef, useState } from "react";
import type { PermissionReport } from "@shared/permissions.js";
import type { DesktopControls } from "../../hooks/useDesktopControls.js";
import { useRpc } from "../../hooks/useRpc.js";
import { useWindowEvent } from "../../hooks/useWindowEvent.js";
import { useDictationStore } from "../../stores/dictationStore.js";
import { selectRecordingState, useRecordingStore } from "../../stores/recordingStore.js";
import { nextPermission, permissionAction, setupStatus, speechAction, speechConfig, usesWebViewMic } from "./setupStatus.js";
import { watchPermission } from "./watchPermission.js";

function useIdle() {
  const recorderIdle = useRecordingStore((s) => selectRecordingState(s.sessionState) === "idle");
  const dictationIdle = useDictationStore((s) => s.phase === "idle");
  return recorderIdle && dictationIdle;
}

// Only read status. A permission request always needs its own user gesture.
export function usePermissionReport(active: boolean) {
  const { request } = useRpc();
  const idle = useIdle();
  const [permissions, setPermissions] = useState<PermissionReport>();
  const [checking, setChecking] = useState(false);
  const [revision, setRevision] = useState(0);
  const afterRecording = useRef(false);
  useEffect(() => {
    if (!active) {
      afterRecording.current = false;
      setPermissions(undefined);
      return;
    }
    if (!idle) {
      afterRecording.current = true;
      return;
    }
    const resumed = afterRecording.current;
    afterRecording.current = false;
    return watchPermission(() => {
      setChecking(true);
      return request.getPermissionStatus().catch(() => ({}));
    }, (report) => {
      setPermissions(report);
      setChecking(false);
    }, resumed);
  }, [active, idle, request, revision]);
  function refresh() {
    setChecking(true);
    setRevision((value) => value + 1);
  }
  return { permissions, idle, checking, refresh };
}

// Some embedded webviews do not implement Permissions.query for audio.
// Unknown access is not a denial. Only explicit recording can request it.
export function useMicrophonePermission(active: boolean, source: "shortcut" | "recorder" = "shortcut") {
  const nativeMic = useRecordingStore((s) => s.platform === "darwin" && s.nativeMicAvailable);
  const webView = useRecordingStore((s) => usesWebViewMic(nativeMic, s.selectedMicId, source));
  const idle = useIdle();
  const [state, setState] = useState<PermissionState | null>(null);
  useEffect(() => {
    if (!active || !webView || !idle || !navigator.permissions?.query) return;
    let status: PermissionStatus | undefined;
    const update = () => setState(status?.state ?? null);
    const query = async () => navigator.permissions.query({ name: "microphone" as PermissionName });
    const stop = watchPermission(
      () => query().catch(() => undefined),
      (next) => {
        status?.removeEventListener("change", update);
        status = next;
        status?.addEventListener("change", update);
        update();
      },
    );
    return () => {
      stop();
      status?.removeEventListener("change", update);
    };
  }, [active, webView, idle]);
  // WebView site permissions don't apply to native AVFoundation capture.
  return { microphone: nativeMic ? null : state, nativeMic, recordingMicrophone: webView ? state : null };
}

export function useRecorderSetup(
  active: boolean,
  desktop: DesktopControls,
  enabled: boolean,
) {
  const { request } = useRpc();
  const mac = useRecordingStore((s) => s.platform === "darwin");
  const [speech, setSpeech] = useState<{ action: string | null; appleSpeech: boolean }>();
  const [speechRevision, setSpeechRevision] = useState(0);
  useWindowEvent("resident-language-changed", () => {
    if (mac && active) setSpeechRevision((value) => value + 1);
  }, [mac, active]);
  const { microphone, nativeMic } = useMicrophonePermission(active);
  useEffect(() => {
    if (!active) {
      setSpeech(undefined);
      return;
    }
    let current = true;
    // Keep only the selected backend and missing step, never the API key.
    request
      .getTranscriptionConfig({})
      .then(({ nativeAvailable, ...values }) => {
        if (!current) return;
        const config = speechConfig(values);
        setSpeech({
          action: speechAction(config, nativeAvailable),
          appleSpeech: nativeAvailable && config.useNative,
        });
      })
      .catch(() => {
        if (current) setSpeech({ action: "Check speech settings", appleSpeech: false });
      });
    return () => {
      current = false;
    };
  }, [active, request, speechRevision]);
  const status = active && !desktop.pending && speech
    ? setupStatus(speech.action, desktop, enabled, microphone)
    : null;
  const check = mac && status?.action === null;
  const { permissions } = usePermissionReport(check);
  if (!check || !status || !speech) return status;
  if (!permissions) return null;
  const next = nextPermission(permissions, { nativeMic, appleSpeech: speech.appleSpeech });
  return { ...status, action: permissionAction(next) };
}
