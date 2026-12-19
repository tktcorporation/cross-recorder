export type PermissionKind = "microphone" | "accessibility" | "speech" | "screen";

export type Access = "granted" | "denied" | "restricted" | "prompt" | "not-granted" | "unknown";
export type PermissionReport = Partial<Record<PermissionKind, Access>>;
