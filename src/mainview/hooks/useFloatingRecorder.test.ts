import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FloatingState } from "@shared/floating.js";
import { DICTATION_MIC_ERROR, NO_SOURCES_ERROR, PICKER_REQUIRED_ERROR, useRecordingStore } from "../stores/recordingStore.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { useFloatingRecorder } from "./useFloatingRecorder.js";

const fixture = vi.hoisted(() => ({
  dispose: undefined as (() => void) | undefined,
  copy: vi.fn<(params: {text: string}) => Promise<{success: boolean}>>(),
  send: vi.fn<(state: FloatingState) => void>(),
  render: vi.fn<(state: FloatingState) => void>(),
}));

vi.mock("../rpc.js", () => ({ rpc: { request: { copyDictationText: fixture.copy }, send: { floatingState: fixture.send } } }));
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
  saveDictationAndSwitchToNewMeeting: vi.fn(),
  stopRecording: vi.fn(),
  onOpenRecording: vi.fn(),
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
    meeting().clearMeetingAndRestoreVoice();
    useDictationStore.setState(useDictationStore.getInitialState(), true);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("forwards a native mic attack before the next timer, then stays quiet after stop", () => {
    useFloatingRecorder(options);
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    const revision = latest()?.revision;
    fixture.send.mockClear();
    recorder().setNativeMicLevel(0.7);
    expect(fixture.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ level: 0.7, revision }));
    vi.advanceTimersByTime(40);
    recorder().setNativeMicLevel(0);
    expect(fixture.send.mock.lastCall?.[0]).toMatchObject({ level: 0, revision });
    expect(fixture.send).toHaveBeenCalledTimes(2);
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    fixture.send.mockClear();
    recorder().setNativeMicLevel(1);
    vi.advanceTimersByTime(1000);
    expect(fixture.send).not.toHaveBeenCalled();
  });

  it.each(["success", "failure", "missing", "cancelled"])("checks local finalization before feedback (%s)", (outcome) => {
    useFloatingRecorder(options);
    const confirm = (recordingId: string) => window.dispatchEvent(
      new CustomEvent("dictation-audio-saved", { detail: { recordingId } }),
    );
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    confirm("clip");
    expect(latest()?.phase).toBe("saving");
    if (outcome !== "missing") recorder().addRecording({
      id: "clip", durationMs: 1400, tracks: [], fileName: "private.wav", createdAt: "",
      filePath: "", fileSizeBytes: 100,
      config: { sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true, systemAudioEnabled: false, micDeviceId: null },
    });
    if (outcome === "failure") recorder().setRecordingError("Write failed");
    if (outcome === "cancelled") recorder().setSessionState({ type: "cancelling" });
    recorder().setSessionState({ type: "idle" });
    confirm("stale");
    expect(latest()?.phase).not.toBe("local-saved");
    confirm("clip");
    expect(latest()?.phase).toBe(outcome === "success" ? "local-saved" : outcome === "failure" ? "error" : "idle");
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/private|clip/);
    if (outcome === "success") {
      vi.advanceTimersByTime(1400);
      confirm("clip");
      expect(latest()?.phase).toBe("idle");
    }
  });

  it("starts from the bar without expanding and meters the native mic", () => {
    const { onAction } = useFloatingRecorder(options);
    onAction("start");
    expect(options.startRecording).toHaveBeenCalledExactlyOnceWith("floating");
    expect(options.desktop.setCompactMode).not.toHaveBeenCalled();
    recorder().setNativeMicLevel(0.52);
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    expect(latest()?.level).toBe(0.52);
  });

  it("starts a fresh meeting when the floating meeting button is pressed during dictation", () => {
    useFloatingRecorder(options);
    useDictationStore.setState({ phase: "recording" });
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    window.dispatchEvent(new CustomEvent("floating-action", {
      detail: { action: "meeting", revision: latest()?.revision },
    }));
    expect(options.saveDictationAndSwitchToNewMeeting).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
    expect(meeting().meeting).toBeNull();
  });

  it("gates delayed window actions on the current session and unsubscribes on unmount", () => {
    const { onAction } = useFloatingRecorder(options);
    const start = () => window.dispatchEvent(new CustomEvent("floating-action", { detail: { action: "start", revision: latest()?.revision } }));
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
    recorder().setSystemAudioEnabled(true);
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

  it.each([
    [NO_SOURCES_ERROR, "no-input"],
    [DICTATION_MIC_ERROR, "mic-disabled"],
    [PICKER_REQUIRED_ERROR, "share-required"],
  ] as const)("repeats the setup cue and opens the recorder for %s", (message, audioIssue) => {
    recorder().setPlatform("win32");
    recorder().setMicEnabled(false);
    recorder().setSystemAudioEnabled(audioIssue === "share-required");
    const show = vi.fn();
    window.addEventListener("show-recorder", show);
    const { onAction } = useFloatingRecorder(options);
    recorder().setRecordingError("private failure");
    expect(latest()?.phase).toBe("idle");
    recorder().setRecordingError(message);
    expect(latest()).toMatchObject({ phase: "error", audioIssue, canStart: false });
    vi.advanceTimersByTime(6000);
    expect(latest()?.phase).toBe("idle");
    recorder().setRecordingError(null);
    recorder().setRecordingError(message);
    expect(latest()).toMatchObject({ phase: "error", audioIssue });
    onAction("expand");
    expect(show).toHaveBeenCalledOnce();
    expect(options.desktop.setCompactMode).toHaveBeenCalledExactlyOnceWith(false);
    expect(options.startRecording).not.toHaveBeenCalled();
    expect(latest()?.phase).toBe("idle");
    const sent = JSON.stringify(fixture.send.mock.calls);
    expect(sent).not.toContain(message);
    expect(sent).not.toContain("private failure");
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

  it("warns on missing microphone packets, including after they resume, without losing stop controls", () => {
    const { onAction } = useFloatingRecorder(options);
    useDictationStore.setState({ phase: "recording" });
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    recorder().setNativeMicReceiveState("receiving");
    const revision = latest()?.revision;
    vi.advanceTimersByTime(3000);
    expect(latest()?.audioIssue).toBeUndefined();
    recorder().setNativeMicLevel(0.7);
    recorder().setNativeMicReceiveState("gap");
    expect(latest()).toMatchObject({ audioIssue: "mic-gap", level: 0, revision, phase: "recording" });
    recorder().setNativeMicReceiveState("receiving");
    expect(latest()).toMatchObject({ audioIssue: "mic-resumed", revision, phase: "recording" });
    onAction("stop");
    expect(options.stopRecording).toHaveBeenCalledOnce();
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    useDictationStore.setState({ phase: "idle" });
    recorder().setSessionState({ type: "idle" });
    recorder().setNativeMicReceiveState(null);
    expect(latest()).toMatchObject({ phase: "error", audioIssue: "interrupted" });
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    expect(latest()?.audioIssue).toBeUndefined();
  });

  it("prioritizes lost tracks and limits over mic warnings and keeps meeting bookmarks usable", () => {
    const { onAction } = useFloatingRecorder(options);
    recorder().setSessionState({ ...live, activeTracks: ["system"] });
    recorder().setNativeMicReceiveState("gap");
    expect(latest()?.audioIssue).toBeUndefined();
    recorder().setSessionState({ ...live, activeTracks: ["mic", "system"] });
    onAction("meeting");
    expect(latest()).toMatchObject({ mode: "meeting", audioIssue: "mic-gap" });
    onAction("mark");
    expect(latest()?.noteCount).toBe(1);
    recorder().setNativeMicReceiveState("receiving");
    recorder().setNativeSystemReceiveState("gap");
    expect(latest()?.audioIssue).toBe("system-gap");
    recorder().setNativeMicReceiveState("gap");
    recorder().setSessionState({ ...live, type: "degraded", activeTracks: ["mic"], lostTracks: ["system"] });
    expect(latest()?.audioIssue).toBe("system-stopped");
    recorder().addRecordingLimitTrack("mic");
    expect(latest()?.audioIssue).toBe("mic-limit");
  });

  it("warns only during live capture for missing audio, lost tracks or track limits", () => {
    useFloatingRecorder(options);
    recorder().setSessionState({ ...live, activeTracks: ["mic", "system"] });
    expect(latest()?.audioIssue).toBeUndefined();
    recorder().setNativeSystemReceiveState("gap");
    expect(latest()?.audioIssue).toBe("system-gap");
    recorder().setNativeSystemReceiveState("receiving");
    expect(latest()?.audioIssue).toBeUndefined();
    recorder().addRecordingLimitTrack("system");
    expect(latest()?.audioIssue).toBe("system-limit");
    recorder().clearRecordingLimits();
    recorder().setSessionState({ ...live, type: "degraded", activeTracks: ["mic"], lostTracks: ["system"] });
    expect(latest()?.audioIssue).toBe("system-stopped");
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    expect(latest()?.audioIssue).toBeUndefined();
  });

  it("distinguishes mic loss from a file limit and never reports interrupted minutes as complete", () => {
    const { onAction } = useFloatingRecorder(options);
    recorder().setSessionState({ ...live, activeTracks: ["mic", "system"] });
    onAction("meeting");
    recorder().setSessionState({ ...live, type: "degraded", activeTracks: ["system"], lostTracks: ["mic"] });
    expect(latest()).toMatchObject({ audioIssue: "mic-stopped", mic: false, system: true });
    recorder().addRecordingLimitTrack("mic");
    expect(latest()?.audioIssue).toBe("mic-limit");
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    recorder().addRecording({
      id: "clip", durationMs: 36000, meeting: meeting().snapshot() ?? undefined, tracks: [],
      fileName: "private.wav", createdAt: "", filePath: "", fileSizeBytes: 0,
      config: { sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true, systemAudioEnabled: true, micDeviceId: null },
    });
    recorder().setSessionState({ type: "idle" });
    meeting().clearMeetingAndRestoreVoice();
    expect(latest()).toMatchObject({ phase: "saved", audioIssue: "mic-limit" });
    onAction("minutes");
    expect(options.onOpenRecording).toHaveBeenCalledWith("clip");
  });

  it("keeps the current controls valid over meter ticks but rejects commands in transit from older captures", () => {
    useFloatingRecorder(options);
    const send = (action: string, revision?: number) =>
      window.dispatchEvent(new CustomEvent("floating-action", { detail: { action, revision } }));
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    send("meeting", latest()?.revision);
    const previous = latest()?.revision;
    vi.advanceTimersByTime(500);
    send("mark", previous);
    send("mark", previous);
    expect(latest()).toMatchObject({ noteCount: 2, mode: "meeting", system: false, mic: true });
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    recorder().setSessionState({ type: "idle" });
    meeting().clearMeetingAndRestoreVoice();
    recorder().setSessionState({ ...live, sessionId: "new", activeTracks: ["mic"] });
    send("meeting", latest()?.revision);
    send("stop", previous);
    send("mark", previous);
    send("expand", previous);
    expect(options.stopRecording).not.toHaveBeenCalled();
    expect(options.desktop.setCompactMode).not.toHaveBeenCalled();
    expect(latest()?.noteCount).toBe(0);
    send("stop", latest()?.revision);
    expect(options.stopRecording).toHaveBeenCalledOnce();
    send("expand");
    expect(options.desktop.setCompactMode).toHaveBeenCalledWith(false);
  });

  it("does not let an earlier dictation result hide the current meeting or its marks", () => {
    const { onAction } = useFloatingRecorder(options);
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    onAction("meeting");
    useDictationStore.setState({
      result: { token: "private", recordingId: "previous", status: "inserted", text: "old" },
    });
    onAction("mark");
    expect(latest()).toMatchObject({ mode: "meeting", phase: "recording", noteCount: 1 });
  });

  it("rejects a delayed copy click even if the next dictation also needs copying", () => {
    useFloatingRecorder(options);
    const result = { token: "private", recordingId: "first", status: "copy", text: "old" } as const;
    useDictationStore.setState({ result });
    const revision = latest()?.revision;
    useDictationStore.setState({ result: { ...result, text: "new", recordingId: "second" } });
    window.dispatchEvent(new CustomEvent("floating-action", { detail: { action: "copy", revision } }));
    expect(fixture.copy).not.toHaveBeenCalled();
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/private|first|second|old|new/);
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
    expect(fixture.send).toHaveBeenCalledTimes(25);
    expect(fixture.send.mock.lastCall?.[0]).toMatchObject({ phase: "recording", level: 0.5, elapsedMs: 897, mic: true, system: false });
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
    meeting().clearMeetingAndRestoreVoice();
    window.dispatchEvent(new Event("shortcut-retry"));
    expect(latest()).toMatchObject({ phase: "saved", mode: "meeting", elapsedMs: 1400, noteCount: 2 });
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/clip|private|bookmark/i);
    const show = vi.fn();
    window.addEventListener("show-recorder", show);
    onAction("minutes");
    expect(show).toHaveBeenCalledOnce();
    expect(options.onOpenRecording).toHaveBeenCalledExactlyOnceWith("clip");
    expect(options.desktop.setCompactMode).toHaveBeenCalledExactlyOnceWith(false);
    expect(latest()?.phase).toBe("idle");
    onAction("minutes");
    expect(options.onOpenRecording).toHaveBeenCalledOnce();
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

  it.each(["inserted", "paste-sent"] as const)("shows %s briefly and clears the notice on the next recording", (status) => {
    useFloatingRecorder(options);
    const inserted = { token: "secret", recordingId: "clip", status, text: "sensitive" } as const;
    useDictationStore.setState({ result: inserted });
    vi.advanceTimersByTime(1399);
    expect(latest()?.phase).toBe(status);
    vi.advanceTimersByTime(1);
    expect(latest()?.phase).toBe("idle");
    useDictationStore.setState({ result: { ...inserted } });
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    expect(latest()?.phase).toBe("recording");
    expect(fixture.copy).not.toHaveBeenCalled();
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/secret|clip|sensitive/);
  });

  it.each(["timeout", "failed", "focus-changed"])("flags uncertain insertion after %s without exposing the reason", (reason) => {
    useFloatingRecorder(options);
    useDictationStore.setState({
      result: { token: "secret", recordingId: "clip", status: "copy", text: "sensitive", reason },
    });
    expect(latest()?.checkField).toBe(reason !== "focus-changed");
    expect(JSON.stringify(fixture.send.mock.calls)).not.toContain(reason);
    window.dispatchEvent(new Event("shortcut-retry"));
    expect(latest()?.phase).toBe("copy");
  });

  it("prompts for another shortcut only while idle or after success and never retries automatically", () => {
    useFloatingRecorder(options);
    const retry = () => window.dispatchEvent(new Event("shortcut-retry"));
    retry();
    expect(latest()?.phase).toBe("retry");
    vi.advanceTimersByTime(1400);
    expect(latest()?.phase).toBe("idle");
    useDictationStore.setState({
      result: { token: "private", recordingId: "clip", status: "inserted", text: "secret" },
    });
    retry();
    expect(latest()?.phase).toBe("retry");
    recorder().setSessionState({ type: "acquiring", requestedTracks: ["mic"] });
    retry();
    expect(latest()?.phase).toBe("starting");
    recorder().setSessionState({ type: "error", message: "private" });
    retry();
    expect(latest()?.phase).toBe("error");
    expect(options.startRecording).not.toHaveBeenCalled();
  });

  it("copies only on request and allows retry after RPC failure", async () => {
    const { onAction } = useFloatingRecorder(options);
    fixture.copy.mockRejectedValueOnce(new Error("private")).mockResolvedValueOnce({ success: true });
    onAction("copy");
    useDictationStore.setState({
      result: { token: "secret", recordingId: "clip", status: "copy", text: "sensitive" },
    });
    expect(fixture.copy).not.toHaveBeenCalled();
    onAction("copy");
    onAction("copy");
    expect(fixture.copy).toHaveBeenCalledExactlyOnceWith({ text: "sensitive" });
    expect(latest()?.copyStatus).toBe("pending");
    await vi.advanceTimersByTimeAsync(0);
    expect(latest()?.copyStatus).toBe("failed");
    onAction("copy");
    await vi.advanceTimersByTimeAsync(0);
    expect(latest()?.copyStatus).toBe("copied");
    vi.advanceTimersByTime(1400);
    onAction("copy");
    expect(fixture.copy).toHaveBeenCalledTimes(2);
    expect(latest()?.phase).toBe("idle");
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/secret|clip|sensitive|private/);
  });

  it("shows successful automatic copy without sending the transcript or copying again", () => {
    const { onAction } = useFloatingRecorder(options);
    useDictationStore.setState({
      result: { token: "private", recordingId: "clip", status: "copy", text: "secret", copiedToClipboard: true },
    });
    expect(latest()).toMatchObject({ phase: "copy", copyStatus: "copied" });
    onAction("copy");
    expect(fixture.copy).not.toHaveBeenCalled();
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/secret|clip|private/);
  });

  it("reports a failed automatic copy and leaves manual retry available", async () => {
    const { onAction } = useFloatingRecorder(options);
    fixture.copy.mockResolvedValueOnce({ success: true });
    useDictationStore.setState({
      result: { token: "private", recordingId: "clip", status: "copy", text: "secret", copiedToClipboard: false },
    });
    expect(latest()).toMatchObject({ phase: "copy", copyStatus: "failed" });
    expect(fixture.copy).not.toHaveBeenCalled();
    onAction("copy");
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.copy).toHaveBeenCalledExactlyOnceWith({ text: "secret" });
    expect(latest()).toMatchObject({ phase: "copy", copyStatus: "copied" });
  });

  it("reflects Library retries only while the copy notice is active", async () => {
    useFloatingRecorder(options);
    const result = { token: "private", recordingId: "clip", status: "copy", text: "secret", copiedToClipboard: false } as const;
    useDictationStore.setState({ result });
    const { copyResult } = useDictationStore.getState();
    const request = { copyDictationText: fixture.copy };
    fixture.copy.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false });
    await copyResult(result, request);
    expect(latest()).toMatchObject({ phase: "copy", copyStatus: "copied" });
    vi.advanceTimersByTime(1400);
    await copyResult(result, request);
    expect(latest()?.phase).toBe("idle");
    expect(useDictationStore.getState().manualCopy).toBe("failed");
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/secret|clip|private/);
  });

  it("never restores stale copy feedback after a new session", async () => {
    const { onAction } = useFloatingRecorder(options);
    fixture.copy.mockResolvedValueOnce({ success: true });
    useDictationStore.setState({
      result: { token: "secret", recordingId: "clip", status: "copy", text: "sensitive" },
    });
    onAction("copy");
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    await vi.advanceTimersByTimeAsync(0);
    expect(latest()?.phase).toBe("recording");
    expect(latest()?.copyStatus).toBeUndefined();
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
