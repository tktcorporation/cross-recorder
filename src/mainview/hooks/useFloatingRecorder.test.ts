import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FloatingState } from "@shared/floating.js";
import { useRecordingStore } from "../stores/recordingStore.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { useFloatingRecorder } from "./useFloatingRecorder.js";

const fixture = vi.hoisted(() => ({
  dispose: undefined as (() => void) | undefined,
  send: vi.fn<(state: FloatingState) => void>(),
  render: vi.fn<(state: FloatingState) => void>(),
}));

vi.mock("../rpc.js", () => ({ rpc: { send: { floatingState: fixture.send } } }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useEffect: (effect: () => () => void) => { fixture.dispose = effect(); },
  useState: (initialize: () => FloatingState) => [initialize(), fixture.render],
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
}));

const recorder = useRecordingStore.getState;
const meeting = useMeetingStore.getState;
const latest = () => fixture.render.mock.lastCall?.[0];
const live = { type: "recording", sessionId: "clip", activeTracks: ["mic"], startTime: 1 } as const;
const options = {
  startRecording: vi.fn(),
  stopRecording: vi.fn(),
  onOpenMinutes: vi.fn(),
  desktop: {
    compact: true, pending: false, error: null, shortcutEnabled: false,
    shortcutAvailable: true, accelerator: "",
    setCompactMode: vi.fn(), setGlobalShortcut: vi.fn(), setMeetingShortcut: vi.fn(), setShortcutKey: vi.fn(),
  },
};

describe("floating recorder", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.stubGlobal("window", new EventTarget());
    recorder().setPlatform("darwin");
    options.desktop.pending = false;
  });
  afterEach(() => {
    fixture.dispose?.();
    recorder().reset();
    meeting().reset();
    useDictationStore.setState(useDictationStore.getInitialState(), true);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("gates delayed window actions on the current session and unsubscribes on unmount", () => {
    const { onAction } = useFloatingRecorder(options);
    const start = () => window.dispatchEvent(new CustomEvent("floating-action", { detail: { action: "start" } }));
    expect(fixture.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ phase: "idle", canStart: true }));
    recorder().setMicEnabled(false);
    start();
    expect(options.startRecording).not.toHaveBeenCalled();
    recorder().setMicEnabled(true);
    start();
    recorder().setSessionState({ type: "acquiring", requestedTracks: ["mic"] });
    expect(latest()?.phase).toBe("starting");
    start();
    onAction("stop");
    recorder().setSessionState({ type: "cancelling" });
    onAction("stop");
    expect(options.stopRecording).toHaveBeenCalledOnce();
    recorder().setSessionState({ type: "idle" });
    fixture.dispose?.();
    start();
    onAction("start");
    expect(options.startRecording).toHaveBeenCalledOnce();
  });

  it("opens the visible owner for system audio selection without starting a hidden Windows capture", () => {
    recorder().setPlatform("win32");
    recorder().setSystemAudioEnabled(true);
    const show = vi.fn();
    window.addEventListener("show-recorder", show);
    const { onAction } = useFloatingRecorder(options);
    expect(latest()).toMatchObject({ phase: "idle", canStart: true, needsPicker: true });
    onAction("meeting");
    onAction("start");
    expect(options.desktop.setCompactMode).toHaveBeenCalledExactlyOnceWith(false);
    expect(show).toHaveBeenCalledOnce();
    expect(options.startRecording).not.toHaveBeenCalled();
    expect(meeting().armed).toBe(true);
    recorder().setNativeSystemAudioAvailable(true);
    expect(latest()?.needsPicker).toBe(false);
    onAction("start");
    expect(options.startRecording).toHaveBeenCalledOnce();
  });

  it("can start a browser preview system capture directly in the same window", () => {
    recorder().setPlatform("browser-preview");
    recorder().setSystemAudioEnabled(true);
    const { onAction } = useFloatingRecorder(options);
    expect(latest()?.needsPicker).toBe(false);
    onAction("start");
    expect(options.startRecording).toHaveBeenCalledOnce();
    expect(options.desktop.setCompactMode).not.toHaveBeenCalled();
  });

  it("warns only during live capture for missing audio, lost tracks or track limits", () => {
    useFloatingRecorder(options);
    recorder().setSessionState({ ...live, activeTracks: ["mic", "system"] });
    expect(latest()?.warning).toBe(false);
    recorder().setNativeSystemReceiveState("gap");
    expect(latest()?.warning).toBe(true);
    recorder().setNativeSystemReceiveState("receiving");
    expect(latest()?.warning).toBe(false);
    recorder().addRecordingLimitTrack("system");
    expect(latest()?.warning).toBe(true);
    recorder().clearRecordingLimits();
    recorder().setSessionState({ ...live, type: "degraded", activeTracks: ["mic"], lostTracks: ["system"] });
    expect(latest()?.warning).toBe(true);
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    expect(latest()?.warning).toBe(false);
  });

  it("samples the active source without animation frames and stops sampling on cleanup", () => {
    const read = vi.fn((data: Uint8Array) => data.fill(160));
    recorder().setMicAnalyser({ fftSize: 128, getByteTimeDomainData: read } as unknown as AnalyserNode);
    useFloatingRecorder(options);
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    fixture.send.mockClear();
    for (let n = 0; n < 100; n++) recorder().setNativeSystemLevel(1);
    recorder().updateStatus(897.7, 1024);
    vi.advanceTimersByTime(1000);
    expect(fixture.send.mock.calls.length).toBeGreaterThan(9);
    expect(fixture.send.mock.calls.length).toBeLessThanOrEqual(12);
    expect(latest()).toMatchObject({ phase: "recording", level: 0.5, elapsedMs: 897, mic: true, system: false });
    recorder().setSessionState({ ...live, activeTracks: ["system"] });
    expect(latest()).toMatchObject({ level: 1, system: true, mic: false });
    fixture.dispose?.();
    fixture.send.mockClear();
    vi.advanceTimersByTime(1000);
    expect(fixture.send).not.toHaveBeenCalled();
  });

  it("arms or promotes meetings, preserves a draft while marking, and opens the matching minutes", () => {
    const { onAction } = useFloatingRecorder(options);
    onAction("meeting");
    expect(latest()?.mode).toBe("meeting");
    onAction("meeting");
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    onAction("meeting");
    meeting().setDraft("Private notes");
    recorder().updateStatus(520, 123);
    onAction("mark");
    expect(meeting().draft).toBe("Private notes");
    expect(meeting().meeting?.notes).toEqual([{ atMs: 520, text: "Bookmark" }]);
    expect(latest()?.noteCount).toBe(1);
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    recorder().addRecording({
      id: "clip", durationMs: 1400, meeting: meeting().snapshot() ?? undefined, tracks: [],
      fileName: "private.wav", createdAt: "", filePath: "", fileSizeBytes: 0,
      config: { sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true, systemAudioEnabled: false, micDeviceId: null },
    });
    recorder().setSessionState({ type: "idle" });
    meeting().reset();
    expect(latest()).toMatchObject({ phase: "saved", mode: "meeting", elapsedMs: 1400, noteCount: 2 });
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/clip|private|bookmark/i);
    const show = vi.fn();
    window.addEventListener("show-recorder", show);
    onAction("minutes");
    expect(show).toHaveBeenCalledOnce();
    expect(options.onOpenMinutes).toHaveBeenCalledExactlyOnceWith("clip");
    expect(options.desktop.setCompactMode).toHaveBeenCalledExactlyOnceWith(false);
    expect(latest()?.phase).toBe("idle");
    onAction("minutes");
    expect(options.onOpenMinutes).toHaveBeenCalledOnce();
  });

  it("cancels pending insertion and exposes neither target nor text while showing copy feedback", () => {
    const { onAction } = useFloatingRecorder(options);
    const cancel = vi.fn();
    useDictationStore.setState({ phase: "transcribing", cancel });
    expect(latest()).toMatchObject({ phase: "transcribing", mode: "dictation" });
    onAction("start");
    onAction("cancel");
    expect(options.startRecording).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    useDictationStore.setState({
      phase: "idle", result: { token: "secret", recordingId: "clip", status: "copy", text: "sensitive" },
    });
    expect(latest()?.phase).toBe("copy");
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/secret|clip|sensitive/);
    vi.advanceTimersByTime(6000);
    expect(latest()?.phase).toBe("idle");
  });

  it("keeps a failed connection visible after dictation cleanup, without exposing the error message", () => {
    useFloatingRecorder(options);
    useDictationStore.setState({ phase: "recording" });
    recorder().setSessionState({ type: "acquiring", requestedTracks: ["mic"] });
    recorder().setSessionState({ type: "error", message: "private details" });
    useDictationStore.setState({ phase: "idle" });
    expect(latest()).toMatchObject({ phase: "error", mode: "dictation" });
    expect(JSON.stringify(fixture.send.mock.calls)).not.toContain("private details");
    vi.advanceTimersByTime(6000);
    expect(latest()?.phase).toBe("idle");
  });

  it("publishes active recording controls when platform detection fails", () => {
    recorder().setPlatform("");
    const { onAction } = useFloatingRecorder(options);
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    expect(fixture.send).toHaveBeenLastCalledWith(expect.objectContaining({ phase: "recording" }));
    onAction("stop");
    expect(options.stopRecording).toHaveBeenCalledOnce();
  });

  it("keeps preview local, ignores expand while pending, and dismisses transient failures", () => {
    recorder().setPlatform("browser-preview");
    const { onAction } = useFloatingRecorder(options);
    recorder().setSessionState({ type: "error", message: "Failed" });
    expect(latest()?.phase).toBe("error");
    onAction("dismiss");
    expect(latest()?.phase).toBe("idle");
    options.desktop.pending = true;
    onAction("expand");
    expect(options.desktop.setCompactMode).not.toHaveBeenCalled();
    options.desktop.pending = false;
    onAction("expand");
    expect(options.desktop.setCompactMode).toHaveBeenCalledExactlyOnceWith(false);
    expect(fixture.send).not.toHaveBeenCalled();
  });
});
