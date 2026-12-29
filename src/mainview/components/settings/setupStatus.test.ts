import { describe, expect, it } from "vitest";
import { permissionRows } from "./permissionRows.js";
import {
  canRequestPermission,
  defaults,
  nextPermission,
  permissionAction,
  serviceHost,
  setupStatus,
  speechAction,
  speechConfig,
  usesWebViewMic,
} from "./setupStatus.js";

const desktop = {
  accelerator: "F8",
  shortcutAvailable: true,
  shortcutEnabled: true,
};

describe("macOS dictation permissions", () => {
  const native = { nativeMic: true, appleSpeech: true };

  it("keeps a native shortcut ready while diagnosing a denied WebView mic for manual recording", () => {
    const webView = (source: "shortcut" | "recorder", selected: string | null) =>
      usesWebViewMic(true, selected, source) ? "denied" : null;
    const diagnostic = (selected: string | null) => permissionRows({
      platform: "darwin",
      desktop: { ...desktop, pending: false },
      permissions: { microphone: "granted" },
      microphone: webView("recorder", selected),
    }).find((row) => row.label === "Microphone");
    expect(setupStatus(null, desktop, true, webView("shortcut", null)).blocked).toBe(false);
    expect(diagnostic(null)?.status).toBe("Blocked");
    expect(diagnostic("browser-id")?.status).toBe("Blocked");
    expect(diagnostic("avf:device")?.status).toBe("Allowed");
    expect(usesWebViewMic(false, null, "shortcut")).toBe(true);
  });

  it.each(["microphone", "speech"] as const)("can retry a failed %s request while macOS still reports prompt", (kind) => {
    expect(canRequestPermission({ kind, access: "prompt" }, true)).toBe(true);
    expect(canRequestPermission({ kind, access: "denied" }, true)).toBe(false);
    expect(canRequestPermission({ kind, access: "denied" }, false)).toBe(false);
  });

  it("falls back to settings after requesting Accessibility once", () => {
    const permission = { kind: "accessibility", access: "not-granted" } as const;
    expect(canRequestPermission(permission, false)).toBe(true);
    expect(canRequestPermission(permission, true)).toBe(false);
  });

  it("offers one missing permission at a time, independent of system audio", () => {
    const report = {
      microphone: "prompt", speech: "denied", accessibility: "not-granted", screen: "denied",
    } as const;
    expect(nextPermission(report, native)).toEqual({ kind: "microphone", access: "prompt" });
    const mic = { ...report, microphone: "granted" } as const;
    expect(nextPermission(mic, native)).toEqual({ kind: "speech", access: "denied" });
    const speech = { ...mic, speech: "granted" } as const;
    expect(nextPermission(speech, native)).toEqual({ kind: "accessibility", access: "not-granted" });
    expect(nextPermission({ ...speech, accessibility: "granted" }, native)).toBeNull();
  });

  it("checks only the active backends and still offers text insertion with a WebView mic", () => {
    const report = { microphone: "denied", speech: "prompt", accessibility: "not-granted" } as const;
    const web = { nativeMic: false, appleSpeech: true };
    expect(permissionAction(nextPermission(report, web))).toBe("Allow speech recognition");
    expect(permissionAction(nextPermission(report, { ...web, appleSpeech: false }))).toBe("Allow text insertion");
    expect(permissionAction(nextPermission(report, { ...native, appleSpeech: false }))).toBe("Allow microphone access");
    expect(nextPermission({ ...report, microphone: "granted", accessibility: "granted" },
      { ...native, appleSpeech: false })).toBeNull();
  });

  it("keeps unknown results retryable in Test without a persistent Library reminder", () => {
    const missing = nextPermission({}, native);
    expect(missing).toEqual({ kind: "microphone", access: "unknown" });
    expect(permissionAction(missing)).toBeNull();
    const restricted = nextPermission({ microphone: "unknown", speech: "restricted" }, native);
    expect(restricted).toEqual({ kind: "speech", access: "restricted" });
    expect(permissionAction(restricted)).toBe("Review dictation permissions");
  });
});

describe("dictation setup", () => {
  it("accepts configured native speech without checking the unused API", () => {
    expect(speechAction(speechConfig({ useNative: true }), true)).toBeNull();
    expect(speechAction({ ...defaults, language: " " }, true)).toMatch(
      /language/,
    );
  });

  it("requires the active backend, including URL, key and model", () => {
    expect(speechAction(defaults, false)).toMatch(/API key/);
    expect(speechAction({ ...defaults, useNative: false }, true)).toMatch(
      /API key/,
    );
    const api = {
      ...defaults,
      useNative: false,
      apiKey: "fixture",
      language: "",
    };
    expect(
      speechAction({ ...api, apiBaseUrl: "file:///fixture" }, true),
    ).toMatch(/URL/);
    expect(speechAction({ ...api, model: " " }, false)).toMatch(/model/);
    expect(speechAction(api, false)).toBeNull();
  });

  it("requires an explicit API choice and a valid local language for migrated dictation settings", () => {
    const local = { ...defaults, speechTranscriber: true, apiKey: "fixture" };
    expect(speechAction(local, false)).toMatch(/speech service/);
    expect(speechAction({ ...local, useNative: false }, false)).toBeNull();
    expect(speechAction(local, true)).toBeNull();
    for (const language of ["auto", "und", "ja JP", "ja-JP-hepburn", "de-DE-1996", "abcdef"]) {
      expect(speechAction({ ...local, language }, true)).toMatch(/language/);
    }
    expect(speechAction({ ...local, language: "es_MX" }, true)).toBeNull();
    expect(speechAction({ ...local, language: "es-419" }, true)).toBeNull();
    expect(speechAction({ ...local, language: "zh-Hant-TW" }, true)).toBeNull();
  });

  it("distinguishes unregistered and conflicting global keys from enabled preferences", () => {
    expect(
      setupStatus(null, { ...desktop, shortcutEnabled: false }, true, null),
    ).toMatchObject({
      step: 1,
      action: "Enable global shortcut",
      completed: [true, false, false],
    });
    expect(
      setupStatus(null, { ...desktop, shortcutAvailable: false }, true, null),
    ).toMatchObject({ step: 1, action: "Resolve shortcut conflict" });
    expect(
      setupStatus(null, { ...desktop, accelerator: "" }, true, null).step,
    ).toBe(1);
  });

  it("allows Fn instead of a global chord", () => {
    expect(setupStatus(null, { ...desktop, shortcutEnabled: false, globeEnabled: true }, true, null))
      .toMatchObject({ step: 3, action: null });
  });

  it("keeps the shortcut blocker visible when the microphone also needs access", () => {
    const conflicting = { ...desktop, shortcutAvailable: false };
    expect(setupStatus(null, conflicting, false, "denied")).toMatchObject({
      action: "Allow microphone access",
      shortcut: "Resolve shortcut conflict",
    });
  });

  it("shows only the destination host and port for a custom speech API", () => {
    expect(serviceHost("https://user:pass@voice.example:8443/v1?token=test")).toBe(
      "voice.example:8443",
    );
  });

  it("uses the first missing step and checks permission independently", () => {
    expect(setupStatus("Add a speech API key", desktop, false, null).step).toBe(
      0,
    );
    expect(setupStatus(null, desktop, false, null).step).toBe(2);
    for (const microphone of ["prompt", "granted", null] as const) {
      expect(setupStatus(null, desktop, true, microphone)).toMatchObject({
        step: 3,
        action: null,
        blocked: false,
      });
    }
    expect(setupStatus(null, desktop, true, "denied")).toMatchObject({
      action: "Allow microphone access",
      blocked: true,
    });
  });
});
