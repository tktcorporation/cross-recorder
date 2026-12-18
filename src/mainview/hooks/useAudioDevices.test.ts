import { afterEach, describe, expect, it, vi } from "vitest";
import type { AudioDevice } from "@shared/types.js";
import { MIC_UNAVAILABLE_ERROR } from "../lib/audioPreferences.js";
import { useRecordingStore } from "../stores/recordingStore.js";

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
    state().reset();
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

  it("hydrates the exact choice and both switches before first enumeration and remaps a unique label", async () => {
    const storage = mockStorage();
    state().setDevices([system, mic, other]);
    state().setSelectedMicId("a");
    state().setMicEnabled(false);
    state().setSystemAudioEnabled(true);
    state().setDevices([]);
    vi.resetModules();
    const next = (await import("../stores/recordingStore.js")).useRecordingStore.getState;
    expect(next()).toMatchObject({ selectedMicId: "a", micEnabled: false, systemAudioEnabled: true });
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

  it("keeps the live setting if storage is unavailable", () => {
    vi.stubGlobal("window", { get localStorage() { throw new DOMException("denied", "SecurityError"); } });
    state().setSelectedMicId("a");
    expect(state().selectedMicId).toBe("a");
  });
});
