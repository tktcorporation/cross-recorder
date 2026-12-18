import { describe, expect, it } from "vitest";
import { permissionSettingsUrl } from "./PermissionSettings.js";
import type { PermissionKind } from "../../shared/permissions.js";

describe("permission settings", () => {
  it("opens only a known platform-specific privacy pane", () => {
    expect(permissionSettingsUrl("win32", "microphone")).toBe("ms-settings:privacy-microphone");
    expect(permissionSettingsUrl("darwin", "accessibility")).toMatch(/Privacy_Accessibility$/);
    expect(permissionSettingsUrl("darwin", "screen")).toMatch(/Privacy_ScreenCapture$/);
    expect(permissionSettingsUrl("darwin", "speech")).toMatch(/Privacy_SpeechRecognition$/);
    expect(permissionSettingsUrl("darwin", "microphone")).toMatch(/Privacy_Microphone$/);
    expect(permissionSettingsUrl("win32", "screen")).toBeNull();
    expect(permissionSettingsUrl("linux", "microphone")).toBeNull();
  });
  it("rejects arbitrary renderer input", () => {
    for (const invalid of ["constructor", "__proto__", "file:///tmp", "https://example.org"]) {
      expect(permissionSettingsUrl("darwin", invalid as PermissionKind)).toBeNull();
    }
  });
});
