import { describe, expect, it } from "vitest";
import {
  defaults,
  serviceHost,
  setupStatus,
  speechAction,
  speechConfig,
} from "./setupStatus.js";

const desktop = {
  accelerator: "F8",
  shortcutAvailable: true,
  shortcutEnabled: true,
};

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
