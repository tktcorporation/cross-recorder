import { afterEach, describe, expect, it, vi } from "vitest";
import type { AudioDevice } from "@shared/types.js";
import { MIC_UNAVAILABLE_ERROR } from "../lib/audioPreferences.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { DICTATION_MIC_ERROR, SHORTCUT_MIC_ERROR, useRecordingStore } from "../stores/recordingStore.js";

function device(deviceId: string, label: string): AudioDevice {
  return { deviceId, label, kind: "audioinput", isDefault: deviceId === "default" };
}
const state = useRecordingStore.getState;
const mic = device("a", "Studio Pro 7");
const other = device("b", "Desk USB 3");
const system = device("default", "Default - Studio Pro 7");

function mockStorage() {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: {
    setItem: (key: string, value: string) => storage.set(key, value),
    getItem: (key: string) => storage.get(key),
  } });
  return storage;
}

describe("audio source preferences", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useMeetingStore.getState().clearMeetingAndRestoreVoice();
    state().reset();
  });

  it("restores each mode's microphone and switches independently across restarts", async () => {
    mockStorage();
    state().setDevices([mic, other]);
    state().setSelectedMicId("a");
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    expect(state()).toMatchObject({ selectedMicId: null, micEnabled: true, systemAudioEnabled: false });
    state().setSelectedMicId("b");
    state().setSystemAudioEnabled(true);
    state().setMicEnabled(false);
    const voice = { selectedMicId: "a", selectedMicLabel: mic.label, micEnabled: true, systemAudioEnabled: false };
    const meeting = { selectedMicId: "b", selectedMicLabel: other.label, micEnabled: false, systemAudioEnabled: true };
    useMeetingStore.getState().selectNextRecordingMode("voice");
    expect(state()).toMatchObject(voice);
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    expect(state()).toMatchObject(meeting);

    vi.resetModules();
    const next = (await import("../stores/recordingStore.js")).useRecordingStore.getState;
    const mode = (await import("../stores/meetingStore.js")).useMeetingStore.getState;
    expect(next()).toMatchObject(voice);
    next().setDevices([mic, device("new-b", other.label)]);
    mode().selectNextRecordingMode("meeting");
    expect(next()).toMatchObject({ ...meeting, selectedMicId: "new-b" });
    mode().beginIfArmed();
    expect(next().selectedMicId).toBe("new-b");
    mode().clearMeetingAndRestoreVoice();
    expect(next()).toMatchObject(voice);
  });

  it("restores a native choice by stable ID, even when names are generic or identical", async () => {
    mockStorage();
    const a = device("avf:1111", "USB Audio Device");
    const b = device("avf:2222", a.label);
    state().setDevices([a, b]);
    state().setSelectedMicId(b.deviceId);
    vi.resetModules();
    const next = (await import("../stores/recordingStore.js")).useRecordingStore.getState;
    next().setDevices([a]);
    expect(next()).toMatchObject({ selectedMicId: b.deviceId, selectedMicLabel: b.label });
    next().setDevices([{ ...b, label: "Desk" }, a]);
    expect(next()).toMatchObject({ selectedMicId: b.deviceId, selectedMicLabel: "Desk" });
    next().setDevices([device("avf:3333", "Desk")]);
    expect(next().selectedMicId).toBe(b.deviceId);
  });

  it("removes saved Voice system capture without unmuting or changing Meeting", async () => {
    const storage = mockStorage();
    const key = "cross-recorder-audio-sources";
    const voice = { selectedMicId: "a", selectedMicLabel: mic.label, micEnabled: false, systemAudioEnabled: true };
    const meeting = { ...voice, selectedMicId: "b", selectedMicLabel: other.label };
    storage.set(key, JSON.stringify({ voice, meeting }));
    vi.resetModules();
    const next = (await import("../stores/recordingStore.js")).useRecordingStore.getState;
    expect(next()).toMatchObject({ ...voice, systemAudioEnabled: false });
    next().setMicEnabled(true);
    expect(JSON.parse(storage.get(key) ?? "{}")).toEqual({
      voice: { ...voice, micEnabled: true, systemAudioEnabled: false }, meeting,
    });
  });

  it("initializes both modes from a legacy choice without enabling any extra source", async () => {
    const storage = mockStorage();
    const old = { selectedMicId: "a", selectedMicLabel: mic.label, micEnabled: false, systemAudioEnabled: true };
    storage.set("cross-recorder-audio-sources", JSON.stringify(old));
    vi.resetModules();
    const next = (await import("../stores/recordingStore.js")).useRecordingStore.getState;
    const mode = (await import("../stores/meetingStore.js")).useMeetingStore.getState;
    expect(next()).toMatchObject({ ...old, systemAudioEnabled: false });
    next().setMicEnabled(true);
    next().setSystemAudioEnabled(false);
    mode().selectNextRecordingMode("meeting");
    expect(next()).toMatchObject(old);
    mode().clearMeetingAndRestoreVoice();
    expect(next()).toMatchObject({ ...old, micEnabled: true, systemAudioEnabled: false });
  });

  it("remembers duplicate devices seen while a profile was inactive", () => {
    state().setDevices([mic]);
    state().setSelectedMicId("a");
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    const duplicate = device("duplicate", mic.label);
    state().setDevices([mic, duplicate]);
    state().setDevices([duplicate]);
    useMeetingStore.getState().selectNextRecordingMode("voice");
    expect(state()).toMatchObject({ selectedMicId: "a", selectedMicLabel: null });
  });

  it("retains in-memory profiles and existing capture sources through live promotion", () => {
    vi.stubGlobal("window", { get localStorage() { throw new DOMException("denied", "SecurityError"); } });
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    state().setSystemAudioEnabled(true);
    useMeetingStore.getState().selectNextRecordingMode("voice");
    state().setSessionState({ type: "recording", sessionId: "clip", activeTracks: ["mic"], startTime: 0 });
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    useMeetingStore.getState().continueRecordingAsMeeting();
    expect(state().systemAudioEnabled).toBe(false);
    state().setSessionState({ type: "idle" });
    useMeetingStore.getState().clearMeetingAndRestoreVoice();
    expect(state().systemAudioEnabled).toBe(false);
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    expect(state().systemAudioEnabled).toBe(true);
  });

  it("clears only stale source errors on selection and preserves failed meeting feedback", () => {
    const mode = useMeetingStore.getState;
    state().setRecordingError(DICTATION_MIC_ERROR);
    mode().selectNextRecordingMode("meeting");
    expect(state().recordingError).toBeNull();
    state().setRecordingError(MIC_UNAVAILABLE_ERROR);
    mode().clearMeetingAndRestoreVoice();
    expect(state().recordingError).toBe(MIC_UNAVAILABLE_ERROR);
    state().setRecordingError("Disk full");
    mode().selectNextRecordingMode("meeting");
    expect(state().recordingError).toBe("Disk full");
  });

  it("keeps the explicit choice through empty scans, disconnects and reconnects", () => {
    state().setDevices([system, mic, other]);
    state().setSelectedMicId("a");
    for (const list of [[], [system, other], [other, mic]]) {
      state().setDevices(list);
      expect(state().selectedMicId).toBe("a");
    }
    state().setSelectedMicId(null);
    state().setDevices([other]);
    expect(state().selectedMicId).toBeNull();
  });

  it("keeps Voice muted and ignores requests for system audio across restarts", async () => {
    const storage = mockStorage();
    state().setDevices([system, mic, other]);
    state().setSelectedMicId("a");
    state().setMicEnabled(false);
    state().setSystemAudioEnabled(true);
    state().setDevices([]);
    vi.resetModules();
    const next = (await import("../stores/recordingStore.js")).useRecordingStore.getState;
    expect(next()).toMatchObject({ selectedMicId: "a", micEnabled: false, systemAudioEnabled: false });
    next().setDevices([system, other, device("rotated", mic.label)]);
    expect(next().selectedMicId).toBe("rotated");
    next().setDevices([]);
    vi.resetModules();
    const again = (await import("../stores/recordingStore.js")).useRecordingStore.getState;
    expect(again().selectedMicId).toBe("rotated");
    expect(storage.size).toBe(1);
  });

  it.each(["", "Microphone", "USB Audio Device", "Microphone (deadbeef)", "Default - Mic"])(
    "will not infer an identity from %j", (label) => {
      state().setDevices([device("a", label)]);
      state().setSelectedMicId("a");
      state().setDevices([device("b", label)]);
      expect(state().selectedMicId).toBe("a");
    },
  );

  it("does not remap duplicate names at selection or on reconnect", () => {
    const duplicate = device("second", mic.label);
    state().setDevices([mic, duplicate]);
    state().setSelectedMicId("a");
    state().setDevices([duplicate]);
    expect(state().selectedMicId).toBe("a");
    state().setDevices([mic]);
    state().setDevices([duplicate, device("third", mic.label)]);
    expect(state().selectedMicId).toBe("a");
  });

  it.each([false, true])("keeps duplicate devices ID-only through partial scans (reload: %s)", async (reload) => {
    mockStorage();
    const duplicate = device("b", mic.label);
    state().setDevices([mic, duplicate]);
    state().setSelectedMicId("a");
    state().setDevices([mic]);
    let current = state;
    if (reload) {
      vi.resetModules();
      current = (await import("../stores/recordingStore.js")).useRecordingStore.getState;
      current().setDevices([mic]);
    }
    current().setDevices([]);
    current().setDevices([duplicate]);
    expect(current().selectedMicId).toBe("a");
    expect(current().selectedMicLabel).toBeNull();

    // A deliberate new choice can enable unique-label matching again.
    current().setSelectedMicId("b");
    current().setDevices([device("rotated", mic.label)]);
    expect(current().selectedMicId).toBe("rotated");
  });

  it("accepts only input devices and never automatically pins the first device", () => {
    state().setDevices([other, { ...mic, kind: "audiooutput" }, device("", "")]);
    expect(state().devices).toEqual([other]);
    expect(state().selectedMicId).toBeNull();
  });

  it("clears a missing mic warning on reconnect without clearing unrelated errors", () => {
    state().setSelectedMicId("a");
    state().setRecordingError(MIC_UNAVAILABLE_ERROR);
    state().setDevices([other]);
    expect(state().recordingError).toBe(MIC_UNAVAILABLE_ERROR);
    state().setDevices([mic]);
    expect(state().recordingError).toBeNull();
    state().setRecordingError("Storage full");
    state().setDevices([mic]);
    expect(state().recordingError).toBe("Storage full");
  });

  it("keeps shortcut mic warnings until a deliberate choice, even if the selected ID is visible", () => {
    state().setSelectedMicId("a");
    state().setRecordingError(SHORTCUT_MIC_ERROR);
    state().setDevices([mic]);
    expect(state().recordingError).toBe(SHORTCUT_MIC_ERROR);
    state().setSelectedMicId(null);
    expect(state().recordingError).toBeNull();
  });

  it("keeps the live setting if storage is unavailable", () => {
    vi.stubGlobal("window", { get localStorage() { throw new DOMException("denied", "SecurityError"); } });
    state().setSelectedMicId("a");
    expect(state().selectedMicId).toBe("a");
  });
});
