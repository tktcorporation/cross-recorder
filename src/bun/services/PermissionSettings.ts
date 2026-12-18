import type { PermissionKind } from "../../shared/permissions.js";

// Never pass a WebView-supplied URL or command to the operating system.
export function permissionSettingsUrl(platform: string, kind: PermissionKind): string | null {
  if (platform === "win32" && kind === "microphone") return "ms-settings:privacy-microphone";
  if (platform !== "darwin") return null;
  const panes = {
    microphone: "Microphone",
    accessibility: "Accessibility",
    speech: "SpeechRecognition",
    screen: "ScreenCapture",
  } satisfies Record<PermissionKind, string>;
  return Object.hasOwn(panes, kind)
    ? "x-apple.systempreferences:com.apple.preference.security?Privacy_" + panes[kind]
    : null;
}
