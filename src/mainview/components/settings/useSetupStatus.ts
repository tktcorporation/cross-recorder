import { useEffect, useState } from "react";
import type { DesktopControls } from "../../hooks/useDesktopControls.js";
import { useRpc } from "../../hooks/useRpc.js";
import { setupStatus, speechAction, speechConfig } from "./setupStatus.js";

// Some embedded webviews do not implement Permissions.query for audio.
// Unknown access is not a denial. Only explicit recording can request it.
export function useMicrophonePermission(active: boolean) {
  const [state, setState] = useState<PermissionState | null>(null);
  useEffect(() => {
    if (!active || !navigator.permissions?.query) return;
    let status: PermissionStatus | undefined;
    let revision = 0;
    const update = () => setState(status?.state ?? null);
    async function check() {
      const current = ++revision;
      try {
        const next = await navigator.permissions.query({
          name: "microphone" as PermissionName,
        });
        if (current !== revision) return;
        status?.removeEventListener("change", update);
        status = next;
        status.addEventListener("change", update);
        update();
      } catch {
        // Unsupported permission name. The recording error UI remains available.
      }
    }
    void check();
    window.addEventListener("focus", check);
    return () => {
      revision++;
      status?.removeEventListener("change", update);
      window.removeEventListener("focus", check);
    };
  }, [active]);
  return state;
}

export function useRecorderSetup(
  active: boolean,
  desktop: DesktopControls,
  enabled: boolean,
) {
  const { request } = useRpc();
  const [speech, setSpeech] = useState<string | null>();
  const microphone = useMicrophonePermission(active);
  useEffect(() => {
    if (!active) return;
    let current = true;
    // Keep only the missing step in the recorder, never the API key.
    request
      .getTranscriptionConfig({})
      .then(({ nativeAvailable, ...values }) => {
        if (current)
          setSpeech(speechAction(speechConfig(values), nativeAvailable));
      })
      .catch(() => {
        if (current) setSpeech("Check speech settings");
      });
    return () => {
      current = false;
    };
  }, [active, request]);
  if (!active || desktop.pending || speech === undefined) return null;
  return setupStatus(speech, desktop, enabled, microphone);
}
