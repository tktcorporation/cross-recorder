import { useCallback, useEffect, useRef, useState } from "react";
import { shortcutFromEvent } from "@shared/shortcuts.js";
import type { DesktopControls as Snapshot } from "@shared/types.js";
import { useRpc } from "./useRpc.js";

type Change =
  | { type: "load" }
  | { type: "key"; target: "recording" | "meeting"; accelerator: string }
  | { type: "compact" | "shortcut" | "meeting"; enabled: boolean };

function sendChange(request: ReturnType<typeof useRpc>["request"], change: Change) {
  switch (change.type) {
    case "load": return request.getDesktopControls();
    case "key": return request.setShortcutKey(change.target, change.accelerator);
    case "compact": return request.setCompactMode(change.enabled);
    case "meeting": return request.setMeetingShortcut(change.enabled);
    case "shortcut": return request.setGlobalShortcut(change.enabled);
  }
}

function getWarning(change: Change, snapshot: Snapshot): string | null {
  if (change.type === "compact" && snapshot.compact !== change.enabled) {
    return "Exit full screen or restore the window first.";
  }
  if (change.type === "meeting" && Boolean(snapshot.meetingShortcutEnabled) !== change.enabled) {
    if (!snapshot.shortcutEnabled) return "Enable the global shortcut first.";
    return change.enabled
      ? "Meeting shortcut unavailable. Check for conflicts and try again."
      : "Could not disable the meeting shortcut. Try again.";
  }
  if (change.type === "shortcut" && snapshot.shortcutEnabled !== change.enabled) {
    return change.enabled
      ? "Global shortcut unavailable. Check for conflicts and try again."
      : "Could not disable the global shortcut. Try again.";
  }
  return null;
}

export function useDesktopControls() {
  const { request } = useRpc();
  const [controls, setControls] = useState<Snapshot>({
    compact: false,
    shortcutEnabled: false,
    shortcutAvailable: false,
    accelerator: "",
  });
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<Promise<Snapshot> | null>(null);

  // Every response describes both controls. Serialize changes to prevent a
  // delayed reply from restoring a stale shortcut or window mode.
  const apply = useCallback((change: Change) => {
    if (inFlight.current) return;
    setPending(true);
    setError(null);
    const operation = sendChange(request, change);
    inFlight.current = operation;
    void operation.then((snapshot) => {
      if (inFlight.current !== operation) return;
      setControls(snapshot);
      setError(getWarning(change, snapshot));
    }, (cause) => {
      if (inFlight.current !== operation) return;
      console.error("Desktop controls request failed", cause);
      const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : null;
      setError(change.type === "key" && message ? message : "Could not reach desktop controls. Try again.");
    }).finally(() => {
      if (inFlight.current !== operation) return;
      inFlight.current = null;
      setPending(false);
    });
  }, [request]);

  useEffect(() => {
    apply({ type: "load" });
    return () => { inFlight.current = null; };
  }, [apply]);

  useEffect(() => {
    if (!controls.shortcutEnabled) return;
    // Only suppress webview actions for shortcuts actually owned by the OS.
    const mac = navigator.platform.startsWith("Mac");
    const preventReload = (event: KeyboardEvent) => {
      const chord = shortcutFromEvent(event, mac);
      if (chord && (chord === controls.accelerator ||
        (controls.meetingShortcutEnabled && chord === controls.meetingAccelerator))) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", preventReload, true);
    return () => window.removeEventListener("keydown", preventReload, true);
  }, [controls.shortcutEnabled, controls.accelerator, controls.meetingShortcutEnabled, controls.meetingAccelerator]);

  const setShortcutKey = useCallback((target: "recording" | "meeting", accelerator: string) => {
    apply({ type: "key", target, accelerator });
  }, [apply]);

  const setCompactMode = useCallback((enabled: boolean) => {
    apply({ type: "compact", enabled });
  }, [apply]);
  const setGlobalShortcut = useCallback((enabled: boolean) => {
    apply({ type: "shortcut", enabled });
  }, [apply]);

  const setMeetingShortcut = useCallback((enabled: boolean) => {
    apply({ type: "meeting", enabled });
  }, [apply]);

  return { ...controls, pending, error, setCompactMode, setGlobalShortcut, setMeetingShortcut, setShortcutKey };
}

export type DesktopControls = ReturnType<typeof useDesktopControls>;
