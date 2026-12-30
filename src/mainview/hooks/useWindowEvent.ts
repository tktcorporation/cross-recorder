import { useEffect } from "react";
import type { FileTranscriptionState } from "@shared/fileTranscription.js";
import type { CrossRecorderRPC } from "@shared/rpc-schema.js";
import type { DictationResult, GlobeGesture, RecordingTrackLimit } from "@shared/types.js";

/** Maps CustomEvent names dispatched by src/mainview/rpc.ts to their detail types. */
type WindowEventDetailMap = {
  "resident-language-changed": CrossRecorderRPC["webview"]["messages"]["residentLanguageChanged"];
  "file-transcription-status": FileTranscriptionState;
  "dictation-result": DictationResult;
  "promote-meeting": Record<string, never>;
  "toggle-recording": { globe?: GlobeGesture; shortcutToken?: string };
  "recording-status": {
    state: string;
    elapsedMs: number;
    fileSizeBytes: number;
  };
  "native-mic-level": { sessionId: string; level: number };
  "native-mic-receive-state": { sessionId: string; status: "gap" | "receiving" };
  "native-mic-error": { sessionId: string; reason: string };
  "native-system-audio-level": { sessionId: string; level: number };
  "native-system-audio-error": { sessionId: string; reason: string };
  "native-system-audio-receive-state": { sessionId: string; status: "gap" | "receiving" };
  "recording-track-limit-reached": RecordingTrackLimit;
  "device-list-changed": { devices: unknown[] };
  "update-status": {
    status: string;
    message: string;
    progress?: number;
  };
};

// Both the recorder and the shortcut editor listen on window itself. At the
// event target, listener registration order must never start the microphone.
let shortcutEditor: ((event: Event) => void) | null = null;

export function captureShortcutEvents(editor: (event: Event) => void) {
  shortcutEditor = editor;
  return () => {
    if (shortcutEditor === editor) shortcutEditor = null;
  };
}

/**
 * Type-safe wrapper around window.addEventListener for CustomEvents
 * dispatched by the RPC message layer.
 */
export function useWindowEvent<K extends keyof WindowEventDetailMap>(
  eventName: K,
  handler: (detail: WindowEventDetailMap[K]) => void,
  deps: React.DependencyList = [],
): void {
  useEffect(() => {
    const listener = (e: Event) => {
      if (shortcutEditor && (eventName === "toggle-recording" || eventName === "promote-meeting") &&
          (e as CustomEvent).detail?.globe !== "reset") {
        e.stopImmediatePropagation();
        shortcutEditor(e);
        return;
      }
      handler((e as CustomEvent).detail as WindowEventDetailMap[K]);
    };
    window.addEventListener(eventName, listener);
    return () => window.removeEventListener(eventName, listener);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventName, ...deps]);
}
