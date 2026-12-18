import type { RPCSchema } from "electrobun/main";

// The overlay sees only presentation data. Audio, notes, target tokens and
// transcripts stay in the recorder window.
export type FloatingState = {
  phase: "idle" | "starting" | "recording" | "saving" | "transcribing" | "error" | "copy" | "saved";
  mode: "recorder" | "dictation" | "meeting";
  elapsedMs: number;
  level: number;
  canStart: boolean;
  needsPicker?: boolean;
  warning?: boolean;
  noteCount: number;
  mic: boolean;
  system: boolean;
};
export type FloatingAction = "start" | "stop" | "meeting" | "mark" | "expand" | "cancel" | "minutes" | "dismiss";
export type FloatingRPC = {
  bun: RPCSchema<{
    requests: { ready: { params: Record<string, never>; response: FloatingState } };
    messages: { action: { action: FloatingAction } };
  }>;
  webview: RPCSchema<{
    requests: {};
    messages: { state: FloatingState };
  }>;
};
