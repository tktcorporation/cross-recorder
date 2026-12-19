import { describe, expect, it } from "vitest";
import { permissionRows } from "./permissionRows.js";

const settings = {
  platform: "darwin",
  microphone: "prompt" as const,
  desktop: { pending: false, shortcutEnabled: true, shortcutAvailable: true, accelerator: "Alt+I" },
  appleSpeech: true,
};

describe("permission rows", () => {
  it("shows shortcut registration independently of Accessibility", () => {
    const rows = permissionRows({ ...settings, permissions: {
      microphone: "granted", accessibility: "not-granted", speech: "denied", screen: "granted",
    } });
    expect(rows.map((row) => row.status)).toEqual(["Registered", "Allowed", "Not active", "Blocked", "Allowed"]);
    expect(rows.flatMap((row) => row.settings ?? [])).toEqual(["accessibility", "speech"]);
    expect(rows[2]?.hint).toContain("manual copy");
  });

  it.each(["not-granted", "unknown"] as const)("can verify inconclusive system audio access (%s)", (screen) => {
    const options = { ...settings, permissions: { screen } };
    const audio = permissionRows(options).at(-1);
    expect(audio).toMatchObject({ status: "Not verified", settings: "screen", action: "verify" });
    expect(audio?.hint).toContain("Screen & System Audio Recording");
    expect(audio?.tone).toBeUndefined();
    expect(permissionRows({ ...options, verification: "failed" }).at(-1)).toMatchObject({
      status: "Check incomplete", settings: "screen", action: "verify",
    });
    const verified = permissionRows({ ...options, verification: "passed" }).at(-1);
    expect(verified).toMatchObject({ status: "Check passed", tone: "ready" });
    expect(verified?.settings).toBeUndefined();
    expect(verified?.action).toBeUndefined();
  });

  it("keeps definitive OS responses and offers requests only for inactive insertion", () => {
    const rows = permissionRows({ ...settings, verification: "passed", permissions: {
      accessibility: "not-granted", screen: "restricted",
    } });
    expect(rows[2]?.action).toBe("request");
    expect(rows.at(-1)?.status).toBe("Restricted");
    expect(permissionRows({ ...settings, permissions: { accessibility: "granted" } })[2]?.action).toBeUndefined();
    expect(permissionRows({ ...settings }).every(row => !row.action)).toBe(true);
  });

  it("distinguishes a conflict from a disabled shortcut", () => {
    const rows = permissionRows({ ...settings, desktop: {
      ...settings.desktop, shortcutEnabled: false, meetingShortcutAvailable: false,
    } });
    expect(rows[0]?.status).toBe("Off");
    expect(rows[1]?.status).toBe("Unavailable");
    expect(rows[1]?.settings).toBeUndefined();
  });

  it("does not send someone to system settings before the first prompt or for unused Apple speech", () => {
    const rows = permissionRows({ ...settings, appleSpeech: false, permissions: {
      microphone: "prompt", accessibility: "granted", speech: "denied", screen: "not-granted",
    } });
    expect(rows[1]?.status).toBe("Not requested");
    expect(rows[1]?.hint).toContain("Start a microphone recording");
    expect(rows[3]?.status).toBe("Not needed");
    expect(rows.flatMap((row) => row.settings ?? [])).toEqual(["screen"]);
  });

  it("respects explicit denials, restricted devices and unavailable reports", () => {
    expect(permissionRows({ ...settings, permissions: {}, microphone: null })[1]?.status).toBe("Unknown");
    expect(permissionRows({ ...settings, permissions: { microphone: "denied" }, microphone: "granted" })[1]?.status).toBe("Blocked");
    expect(permissionRows({ ...settings, permissions: { microphone: "granted" }, microphone: "denied" })[1]?.status).toBe("Blocked");
    const restricted = permissionRows({ ...settings, permissions: { microphone: "restricted" } })[1];
    expect(restricted?.status).toBe("Restricted");
    expect(restricted?.settings).toBeUndefined();
  });

  it.each(["win32", "linux", "browser-preview"])("offers only supported links on %s", (platform) => {
    const rows = permissionRows({ ...settings, platform, microphone: "denied" });
    expect(rows.find(row => row.label === "Microphone")?.status).toBe("Blocked");
    expect(rows.flatMap((row) => row.settings ?? [])).toEqual(platform === "win32" ? ["microphone"] : []);
  });
});
