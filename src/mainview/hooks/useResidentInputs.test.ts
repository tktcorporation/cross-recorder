import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResidentInputs } from "@shared/rpc-schema.js";
import type { AudioDevice } from "@shared/types.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { useRecordingStore } from "../stores/recordingStore.js";
import { useResidentInputs } from "./useResidentInputs.js";

const fixture = vi.hoisted(() => ({
  dispose: undefined as (() => void) | undefined,
  send: vi.fn<(menu: ResidentInputs) => void>(),
  list: vi.fn<() => Promise<AudioDevice[]>>(),
}));
vi.mock("../rpc.js", () => ({ rpc: {
  request: { listMicrophones: fixture.list },
  send: { residentInputs: fixture.send },
} }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useLayoutEffect: (effect: () => (() => void) | undefined) => { fixture.dispose = effect(); },
}));

const recorder = useRecordingStore.getState;
const selectMode = useMeetingStore.getState().selectNextRecordingMode;
const first: AudioDevice = { deviceId: "avf:aaa", label: "Desk", isDefault: true, kind: "audioinput" };
const second: AudioDevice = { ...first, deviceId: "avf:bbb", isDefault: false };
const devices = [first, second];

function latest() {
  const menu = fixture.send.mock.lastCall?.[0];
  if (!menu) throw new Error("Missing menu");
  return menu;
}
function choose(index: number, revision = latest().revision) {
  window.dispatchEvent(new CustomEvent("choose-resident-microphone", { detail: { revision, index } }));
}

describe("resident inputs", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("window", new EventTarget());
    recorder().setPlatform("darwin");
    recorder().setNativeMicAvailable(true);
    recorder().setDevices(devices);
    fixture.list.mockResolvedValue(devices);
  });
  afterEach(() => {
    fixture.dispose?.();
    useMeetingStore.getState().clearMeetingAndRestoreVoice();
    recorder().reset();
    useDictationStore.setState(useDictationStore.getInitialState(), true);
    vi.unstubAllGlobals();
  });

  it("keeps IDs local and only changes the chosen profile, even when names match", async () => {
    recorder().setSelectedMicId(first.deviceId);
    selectMode("meeting");
    recorder().setMicEnabled(false);
    recorder().setSystemAudioEnabled(true);
    useResidentInputs(true);
    expect(latest()).toEqual({
      revision: expect.any(String), editable: true, profile: "meeting",
      microphones: ["System Default", "Desk", "Desk (2)"], selected: 0,
    });
    expect(fixture.list).not.toHaveBeenCalled();
    choose(2);
    await vi.waitFor(() => expect(latest().selected).toBe(2));
    expect(recorder()).toMatchObject({
      selectedMicId: second.deviceId, selectedMicLabel: "Desk", micEnabled: false, systemAudioEnabled: true,
    });
    selectMode("voice");
    expect(latest()).toMatchObject({ profile: "voice", selected: 1 });
    choose(0);
    expect(recorder()).toMatchObject({ selectedMicId: null, selectedMicLabel: null });
    selectMode("meeting");
    expect(latest().selected).toBe(2);
    expect(fixture.list).toHaveBeenCalledTimes(1);
  });

  it("keeps labels distinct, trimmed and within the byte limit without randomUUID", () => {
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
    const long = Array.from({ length: 32 }, (_, i) => "録音🎤".repeat(20) + i);
    const names = [" System\nDefault ", "\u202eDesk", "Desk", " \u0000", ...long];
    recorder().setDevices(names.map((label, i) => ({ ...first, label, deviceId: "avf:" + i })));
    useResidentInputs(true);
    expect(latest().revision).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    const { microphones } = latest();
    expect(microphones).toHaveLength(32);
    expect(new Set(microphones).size).toBe(32);
    expect(microphones.slice(0, 5)).toEqual(["System Default", "System Default (2)", "Desk", "Desk (2)", "Microphone"]);
    for (const label of microphones) {
      expect(new TextEncoder().encode(label).byteLength).toBeLessThanOrEqual(96);
      expect(label).not.toMatch(/[\p{Cc}\p{Cf}\p{Cs}\ufffd]/u);
    }
  });

  it("rejects stale and invalid indices and refreshes changed native identities before selection", async () => {
    useResidentInputs(true);
    const { revision } = latest();
    recorder().setDevices([...devices]);
    expect(fixture.send).toHaveBeenCalledOnce();
    recorder().setSelectedMicId(first.deviceId);
    choose(2, revision);
    for (const index of [-1, 0.5, 3, NaN]) choose(index);
    expect(fixture.list).not.toHaveBeenCalled();
    const current = latest().revision;
    fixture.list.mockResolvedValue([first, { ...second, deviceId: "avf:ccc" }]);
    choose(2);
    await vi.waitFor(() => expect(latest().revision).not.toBe(current));
    expect(recorder().selectedMicId).toBe(first.deviceId);
    choose(2, current);
    expect(fixture.list).toHaveBeenCalledOnce();
  });

  it("keeps a disconnected microphone until the user explicitly follows System Default", async () => {
    recorder().setSelectedMicId(second.deviceId);
    useResidentInputs(true);
    fixture.list.mockRejectedValue(new Error("Discovery failed"));
    choose(1);
    await vi.waitFor(() => expect(latest()).toMatchObject({ microphones: ["System Default"], selected: -1 }));
    expect(recorder()).toMatchObject({ selectedMicId: second.deviceId, selectedMicLabel: "Desk" });
    recorder().setNativeMicAvailable(false);
    recorder().setDevices([{ ...first, deviceId: "web", label: "Private" }]);
    expect(latest()).toMatchObject({ microphones: ["System Default"], selected: -1 });
    choose(0);
    expect(latest().selected).toBe(0);
  });

  it.each([
    ["mode switch", () => selectMode("meeting"), () => selectMode("voice")],
    ["capture", () => recorder().setSessionState({ type: "acquiring", requestedTracks: ["mic"] }),
      () => recorder().setSessionState({ type: "idle" })],
    ["dictation", () => useDictationStore.setState({ phase: "transcribing" }),
      () => useDictationStore.setState({ phase: "idle" })],
    ["file picker", () => recorder().setFileTranscription({ revision: 1, phase: "choosing" }),
      () => recorder().setFileTranscription({ revision: 2, phase: "idle" })],
    ["default selection", () => choose(0), undefined],
    ["unmount", () => fixture.dispose?.(), undefined],
  ] as const)("revokes a pending selection on %s", async (change, invalidate, resume) => {
    const pending = Promise.withResolvers<AudioDevice[]>();
    fixture.list.mockReturnValue(pending.promise);
    useResidentInputs(true);
    choose(2);
    expect(fixture.list).toHaveBeenCalledOnce();
    invalidate();
    if (change !== "mode switch" && change !== "default selection") {
      expect(latest()).toMatchObject({ editable: false, microphones: [], selected: -1 });
      choose(1);
      expect(fixture.list).toHaveBeenCalledOnce();
    }
    resume?.();
    expect(latest().editable).toBe(change !== "unmount");
    pending.resolve(devices);
    await pending.promise;
    await Promise.resolve();
    expect(recorder().selectedMicId).toBeNull();
    expect(recorder().inactiveAudio.selectedMicId).toBeNull();
  });

  it("does not publish or handle choices outside the Mac workspace", () => {
    useResidentInputs(false);
    choose(1, "inactive");
    recorder().setDevices([]);
    expect(fixture.send).not.toHaveBeenCalled();
    expect(fixture.list).not.toHaveBeenCalled();
  });
});
