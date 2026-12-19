import type { RPCSchema } from "electrobun/main";

// The overlay sees only presentation data. Audio, notes, target tokens and
// transcripts stay in the recorder window.
export type FloatingState = {
  phase: "idle" | "starting" | "recording" | "saving" | "transcribing" | "error" | "copy" | "inserted" | "retry" | "saved" | "local-saved";
  checkField?: boolean;
  copyStatus?: "pending" | "copied" | "failed";
  mode: "recorder" | "dictation" | "meeting";
  elapsedMs: number;
  level: number;
  canStart: boolean;
  needsPicker?: boolean;
  audioIssue?: "mic-gap" | "mic-resumed" | "system-gap" | "mic-stopped" | "system-stopped" | "mic-limit" | "system-limit" | "both-limit" | "interrupted" | "no-input" | "mic-disabled" | "share-required";
  revision: number;
  noteCount: number;
  mic: boolean;
  system: boolean;
};
export type FloatingAction = "start" | "stop" | "save-local" | "meeting" | "mark" | "expand" | "cancel" | "minutes" | "dismiss" | "copy";
export type FloatingCommand = { action: FloatingAction; revision?: number };
export type FloatingRPC = {
  bun: RPCSchema<{
    requests: { ready: { params: Record<string, never>; response: FloatingState } };
    messages: { action: FloatingCommand };
  }>;
  webview: RPCSchema<{
    requests: {};
    messages: { state: FloatingState };
  }>;
};
