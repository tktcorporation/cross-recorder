import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResidentInputs } from "@shared/rpc-schema.js";
import type { AudioDevice } from "@shared/types.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { beginDeviceScan, useRecordingStore } from "../stores/recordingStore.js";
import { useResidentInputs } from "./useResidentInputs.js";

const fixture = vi.hoisted(() => ({
  release: undefined as (() => void) | undefined,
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
  useLayoutEffect: (effect: () => (() => void) | undefined, deps: unknown[]) => {
    if (deps.length === 0) fixture.release ??= effect();
    else fixture.dispose = effect();
  },
}));

function unmount() {
  fixture.dispose?.();
  fixture.release?.();
  fixture.dispose = fixture.release = undefined;
}

const recorder = useRecordingStore.getState;
const selectMode = useMeetingStore.getState().selectNextRecordingMode;
const first: AudioDevice = { deviceId: "avf:aaaa1111", label: "Desk", isDefault: true, kind: "audioinput" };
const second: AudioDevice = { ...first, deviceId: "avf:bbbb2222", isDefault: false };
const devices = [first, second];

function latest() {
  const menu = fixture.send.mock.lastCall?.[0];
  if (!menu) throw new Error("Missing menu");
  return menu;
}
function refresh() {
  window.dispatchEvent(new Event("refresh-resident-microphones"));
}
function choose(index: number, revision = latest().revision, profile: ResidentInputs["profile"] = recorder().audioMode) {
  window.dispatchEvent(new CustomEvent("choose-resident-microphone", { detail: { revision, index, profile } }));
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
    unmount();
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
      microphones: ["System Default", "1111 · Desk", "2222 · Desk"], selected: 0,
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
    expect(fixture.list).toHaveBeenCalledOnce();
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

  it("ignores a delayed click from another profile without blocking its microphone", () => {
    useResidentInputs(true);
    const voice = latest();
    selectMode("meeting");
    choose(2, voice.revision, voice.profile);
    expect(recorder().failedMicChoices.meeting).toBeFalsy();
    expect(recorder().pendingMicChoice).toBeNull();
    expect(fixture.list).not.toHaveBeenCalled();
  });

  it("retains a checkmark for a microphone past the menu limit", async () => {
    const many = Array.from({ length: 36 }, (_, n) => ({ ...first, label: "Mic " + n, deviceId: "avf:" + n }));
    recorder().setDevices(many);
    recorder().setSelectedMicId("avf:35");
    useResidentInputs(true);
    expect(latest().microphones).toHaveLength(32);
    expect(latest().microphones[latest().selected]).toBe("Mic 35");
    fixture.list.mockResolvedValue(many);
    refresh();
    await Promise.resolve();
    expect(latest().microphones[latest().selected]).toBe("Mic 35");
    choose(latest().selected);
    expect(await recorder().pendingMicChoice).toBe(true);
    expect(recorder().selectedMicId).toBe("avf:35");
  });

  it("blocks the next capture when an open menu loses the chosen device", async () => {
    recorder().setSelectedMicId(first.deviceId);
    useResidentInputs(true);
    const { revision } = latest();
    fixture.list.mockResolvedValue([first]);
    refresh();
    await vi.waitFor(() => expect(latest().microphones).toHaveLength(2));
    choose(2, revision);
    expect(recorder().failedMicChoices.voice).toBe(true);
    expect(recorder().selectedMicId).toBe(first.deviceId);
    expect(fixture.list).toHaveBeenCalledOnce();
    choose(0);
    expect(recorder().failedMicChoices.voice).toBeFalsy();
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
    refresh();
    await vi.waitFor(() => expect(latest().revision).not.toBe(current));
    expect(recorder().selectedMicId).toBe(first.deviceId);
    choose(2, current);
    expect(recorder().selectedMicId).toBe(first.deviceId);
    expect(fixture.list).toHaveBeenCalledOnce();
  });

  it("keeps a disconnected microphone until the user explicitly follows System Default", async () => {
    recorder().setSelectedMicId(second.deviceId);
    useResidentInputs(true);
    const current = latest().revision;
    fixture.list.mockRejectedValueOnce(new Error("Discovery failed")).mockResolvedValueOnce([]);
    refresh();
    await Promise.resolve();
    expect(latest().revision).toBe(current);
    expect(recorder().devices).toEqual(devices);
    refresh();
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
    ["unmount", unmount, undefined],
  ] as const)("revokes an open menu and pending discovery on %s", async (change, invalidate, resume) => {
    const pending = Promise.withResolvers<AudioDevice[]>();
    fixture.list.mockReturnValue(pending.promise);
    useResidentInputs(true);
    const { revision } = latest();
    refresh();
    refresh();
    expect(fixture.list).toHaveBeenCalledOnce();
    invalidate();
    if (change !== "mode switch") {
      expect(latest()).toMatchObject({ editable: false, microphones: [], selected: -1 });
      choose(1);
    }
    resume?.();
    expect(latest().editable).toBe(change !== "unmount");
    choose(2, revision);
    pending.resolve([]);
    await pending.promise;
    await Promise.resolve();
    expect(recorder().devices).toEqual(devices);
    expect(recorder().selectedMicId).toBeNull();
    expect(recorder().inactiveAudio.selectedMicId).toBeNull();
  });

  it.each([true, false])("confirms a menu microphone before saving even during startup (present=%s)", async present => {
    const pending = Promise.withResolvers<AudioDevice[]>();
    fixture.list.mockReturnValue(pending.promise);
    recorder().setSelectedMicId(first.deviceId);
    useResidentInputs(true);
    refresh();
    choose(2);
    expect(recorder().selectedMicId).toBe(first.deviceId);
    const confirmation = recorder().pendingMicChoice;
    recorder().setSessionState({ type: "acquiring", requestedTracks: ["mic"] });
    pending.resolve(present ? devices : [first]);
    expect(await confirmation).toBe(present);
    expect(recorder().pendingMicChoice).toBeNull();
    expect(recorder().selectedMicId).toBe(present ? second.deviceId : first.deviceId);
    expect(recorder().devices).toEqual(present ? devices : [first]);
  });

  it.each(["before", "after"])("keeps a confirmed input for a shortcut pressed %s opening Settings", async when => {
    const scan = Promise.withResolvers<AudioDevice[]>();
    fixture.list.mockReturnValue(scan.promise);
    recorder().setSelectedMicId(first.deviceId);
    useResidentInputs(true);
    const { revision } = latest();
    choose(2);
    const choice = recorder().pendingMicChoice;
    const press = () => {
      recorder().setSessionState({ type: "acquiring", requestedTracks: ["mic"] });
      return recorder().pendingMicChoice;
    };
    const early = when === "before" ? press() : null;
    fixture.dispose?.();
    useResidentInputs(false);
    expect(latest().editable).toBe(false);
    choose(0, revision);
    const claimed = when === "after" ? press() : early;
    scan.resolve(devices);
    expect(claimed).toBe(choice);
    expect(await claimed).toBe(true);
    expect(recorder().selectedMicId).toBe(second.deviceId);
  });

  it.each(["default", "profile", "disconnect", "unmount", "failure"])("discards a pending menu microphone on %s", async reason => {
    const pending = Promise.withResolvers<AudioDevice[]>();
    fixture.list.mockReturnValue(pending.promise);
    useResidentInputs(true);
    choose(2);
    const confirmation = recorder().pendingMicChoice;
    if (reason === "default") choose(0);
    if (reason === "profile") { selectMode("meeting"); selectMode("voice"); }
    if (reason === "disconnect") recorder().setDevices([first]);
    if (reason === "unmount") unmount();
    if (reason === "failure") pending.reject(new Error("unavailable"));
    else pending.resolve(devices);
    expect(await confirmation).toBe(false);
    expect(recorder().pendingMicChoice).toBeNull();
    expect(recorder().selectedMicId).toBeNull();
    expect(recorder().inactiveAudio.selectedMicId).toBeNull();
  });

  it.each([{ older: devices }, { older: [first] }])("uses the newer device list when an earlier click scan finishes late %#", async ({ older }) => {
    const pending = Promise.withResolvers<AudioDevice[]>();
    fixture.list.mockReturnValue(pending.promise);
    useResidentInputs(true);
    choose(2);
    const choice = recorder().pendingMicChoice;
    await Promise.resolve();
    // A focus or devicechange scan has already published the latest inputs.
    recorder().setDevices([second], beginDeviceScan());
    pending.resolve(older);
    expect(await choice).toBe(true);
    expect(recorder().devices).toEqual([second]);
    expect(recorder().selectedMicId).toBe(second.deviceId);
    expect(latest()).toMatchObject({ selected: 1, microphones: ["System Default", "Desk"] });
  });

  it("does not revive a disconnected input from a focus scan that started before confirmation", async () => {
    useResidentInputs(true);
    const focus = beginDeviceScan();
    fixture.list.mockResolvedValueOnce([second]);
    choose(2);
    expect(await recorder().pendingMicChoice).toBe(true);
    recorder().setDevices(devices, focus);
    expect(recorder().devices).toEqual([second]);
    expect(latest()).toMatchObject({ selected: 1, microphones: ["System Default", "Desk"] });
  });

  it("keeps a newer menu refresh valid when a focus scan updates the displayed rows first", async () => {
    recorder().setDevices([first]);
    useResidentInputs(true);
    const focus = beginDeviceScan();
    const menu = Promise.withResolvers<AudioDevice[]>();
    fixture.list.mockReturnValue(menu.promise);
    refresh();
    recorder().setDevices(devices, focus);
    expect(latest().microphones).toHaveLength(3);
    menu.resolve([first]);
    await menu.promise;
    expect(recorder().devices).toEqual([first]);
    expect(latest().microphones).toEqual(["System Default", "Desk"]);
  });

  it("keeps duplicate labels attached to device identities across a reorder", async () => {
    useResidentInputs(true);
    const previous = latest().revision;
    recorder().setDevices([second, first]);
    expect(latest().microphones).toEqual(["System Default", "2222 · Desk", "1111 · Desk"]);
    choose(1, previous);
    expect(recorder().selectedMicId).toBeNull();
    choose(1);
    await recorder().pendingMicChoice;
    expect(recorder().selectedMicId).toBe(second.deviceId);
  });

  it("reports a failed choice until the profile gets a new selection, without persisting the failed ID", async () => {
    recorder().setSelectedMicId(first.deviceId);
    useResidentInputs(true);
    fixture.list.mockResolvedValueOnce([first]);
    choose(2);
    expect(await recorder().pendingMicChoice).toBe(false);
    expect(recorder().selectedMicId).toBe(first.deviceId);
    expect(recorder().failedMicChoices.voice).toBe(true);
    selectMode("meeting");
    choose(0);
    selectMode("voice");
    expect(recorder().failedMicChoices.voice).toBe(true);
    choose(0);
    expect(recorder().failedMicChoices.voice).toBeFalsy();
  });

  it("does not publish or handle choices outside the Mac workspace", () => {
    useResidentInputs(false);
    choose(1, "inactive");
    recorder().setDevices([]);
    expect(fixture.send).not.toHaveBeenCalled();
    expect(fixture.list).not.toHaveBeenCalled();
  });
});
