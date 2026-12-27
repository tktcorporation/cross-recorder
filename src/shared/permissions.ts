export type DictationAccessKind = "microphone" | "speech";
export type PermissionKind = DictationAccessKind | "accessibility" | "screen";

export type Access = "granted" | "denied" | "restricted" | "prompt" | "not-granted" | "unknown";
export type PermissionReport = Partial<Record<PermissionKind, Access>> & {
  /** A shortcut or dictation handoff deferred the check. Keep the previous report until retry. */
  retryAfterMs?: number;
};
