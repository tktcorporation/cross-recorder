import type { RPCSchema } from "electrobun/main";

export const SAVED_DICTATION_MESSAGE = "Saved in Library. Nothing was pasted.";

// The overlay sees only presentation data. Audio, notes, target tokens and
// transcripts stay in the recorder window.
export type FloatingState = {
  phase: "idle" | "starting" | "recording" | "saving" | "transcribing" | "error" | "copy" | "inserted" | "paste-sent" | "retry" | "saved" | "local-saved" | "library-saved";
  checkField?: boolean;
  retryKey?: "Fn";
  copyStatus?: "pending" | "copied" | "failed";
  mode: "recorder" | "dictation" | "meeting";
  elapsedMs: number;
  level: number;
  audioIssue?: "mic-gap" | "mic-resumed" | "system-gap" | "mic-stopped" | "system-stopped" | "mic-limit" | "system-limit" | "both-limit" | "interrupted" | "no-input" | "mic-disabled" | "share-required";
  revision: number;
  mic: boolean;
  system: boolean;
};
// Only the owner-to-Bun message identifies the recording supplying the meter.
export type FloatingUpdate = FloatingState & { meterSessionId?: string };

export function usesCaptureMeter(mode: FloatingState["mode"]): boolean {
  return mode === "meeting" || mode === "dictation";
}

export type FloatingRPC = {
  bun: RPCSchema<{
    requests: { ready: { params: Record<string, never>; response: FloatingState } };
    messages: {};
  }>;
  webview: RPCSchema<{
    requests: {};
    messages: { state: FloatingState };
  }>;
};

export function shouldShowFloatingBar(state: FloatingState): boolean {
  switch (state.phase) {
    case "starting":
    case "recording":
    case "error":
    case "copy":
    case "library-saved":
    case "retry":
      return true;
    case "saved":
      return state.audioIssue !== undefined;
    case "saving":
    case "transcribing":
      return state.mode === "dictation";
    case "idle":
    case "inserted":
    case "paste-sent":
    case "local-saved":
      return false;
  }
}
