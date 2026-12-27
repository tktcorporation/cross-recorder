import { useCallback, useEffect, useRef, useState } from "react";
import { shortcutFromEvent, type ShortcutTarget } from "@shared/shortcuts.js";
import type { DesktopControls as Snapshot } from "@shared/types.js";
import { useWindowEvent } from "./useWindowEvent.js";
import { useRpc } from "./useRpc.js";

type DictationKeys = Pick<Snapshot, "holdAccelerator" | "handsFreeAccelerator">;

type Change =
  | { type: "load" }
  | { type: "key"; target: ShortcutTarget; accelerator: string }
  | { type: "globe"; enabled: boolean; keys?: DictationKeys }
  | { type: "shortcut" | "meeting" | "pasteLast"; enabled: boolean };

function sendChange(request: ReturnType<typeof useRpc>["request"], change: Change) {
  switch (change.type) {
    case "load": return request.getDesktopControls();
    case "key": return request.setShortcutKey(change.target, change.accelerator);
    case "meeting": return request.setMeetingShortcut(change.enabled);
    case "pasteLast": return request.setPasteLastShortcut(change.enabled);
    case "globe": return request.setGlobeShortcut({ enabled: change.enabled, ...change.keys });
    case "shortcut": return request.setGlobalShortcut(change.enabled);
  }
}

function getWarning(change: Change, snapshot: Snapshot): string | null {
  if (change.type === "meeting" || change.type === "pasteLast") {
    const meeting = change.type === "meeting";
    const enabled = meeting ? snapshot.meetingShortcutEnabled : snapshot.pasteLastShortcutEnabled;
    if (Boolean(enabled) === change.enabled) return null;
    const name = meeting ? "Meeting" : "Paste last dictation";
    if (!snapshot.shortcutEnabled) return "Enable the global shortcut first.";
    return change.enabled
      ? `${name} shortcut unavailable. Check for conflicts and try again.`
      : `Could not disable the ${name.toLowerCase()} shortcut. Try again.`;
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
    shortcutEnabled: false,
    shortcutAvailable: false,
    accelerator: "",
  });
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<Promise<Snapshot> | null>(null);

  const refreshAfterChange = useRef(false);

  // Every response describes all controls. Serialize changes to prevent a
  // delayed reply from restoring stale shortcut settings.
  const apply = useCallback(function applyChange(change: Change) {
    if (inFlight.current) return;
    setPending(true);
    if (change.type !== "load") setError(null);
    const operation = sendChange(request, change);
    inFlight.current = operation;
    void operation.then((snapshot) => {
      if (inFlight.current !== operation) return;
      setControls(snapshot);
      if (change.type !== "load") setError(getWarning(change, snapshot));
    }, (cause) => {
      if (inFlight.current !== operation) return;
      console.error("Desktop controls request failed", cause);
      const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : null;
      setError((change.type === "key" || change.type === "globe") && message ? message : "Could not reach desktop controls. Try again.");
    }).finally(() => {
      if (inFlight.current !== operation) return;
      inFlight.current = null;
      if (refreshAfterChange.current) {
        refreshAfterChange.current = false;
        applyChange({ type: "load" });
      } else setPending(false);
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
        (controls.meetingShortcutEnabled && chord === controls.meetingAccelerator) ||
        (controls.pasteLastShortcutEnabled && chord === controls.pasteLastAccelerator))) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", preventReload, true);
    return () => window.removeEventListener("keydown", preventReload, true);
  }, [controls]);

  useWindowEvent("toggle-recording", ({ globe }) => {
    if (globe !== "reset") return;
    if (inFlight.current) refreshAfterChange.current = true;
    else apply({ type: "load" });
  }, [apply]);

  const setShortcutKey = useCallback((target: ShortcutTarget, accelerator: string) => {
    apply({ type: "key", target, accelerator });
  }, [apply]);

  const setGlobeShortcut = useCallback((enabled: boolean, keys?: DictationKeys) => {
    apply({ type: "globe", enabled, keys });
  }, [apply]);

  const setGlobalShortcut = useCallback((enabled: boolean) => {
    apply({ type: "shortcut", enabled });
  }, [apply]);

  const setMeetingShortcut = useCallback((enabled: boolean) => {
    apply({ type: "meeting", enabled });
  }, [apply]);

  const setPasteLastShortcut = useCallback((enabled: boolean) => {
    apply({ type: "pasteLast", enabled });
  }, [apply]);

  return { ...controls, pending, error, setGlobeShortcut, setGlobalShortcut, setMeetingShortcut, setPasteLastShortcut, setShortcutKey };
}

export type DesktopControls = ReturnType<typeof useDesktopControls>;
