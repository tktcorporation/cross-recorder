import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FloatingState, FloatingUpdate } from "@shared/floating.js";
import { DICTATION_MIC_ERROR, NO_SOURCES_ERROR, PICKER_REQUIRED_ERROR, useRecordingStore } from "../stores/recordingStore.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { useFloatingRecorder } from "./useFloatingRecorder.js";

const fixture = vi.hoisted(() => ({
  dispose: undefined as (() => void) | undefined,
  copy: vi.fn<(params: {text: string}) => Promise<{success: boolean}>>(),
  nativeCue: vi.fn(),
  localCue: vi.fn(),
  send: vi.fn<(state: FloatingUpdate) => void>(),
  render: vi.fn<(state: FloatingState) => void>(),
}));

vi.mock("../audio/DictationCue.js", () => ({ playDictationCue: fixture.localCue }));
vi.mock("../rpc.js", () => ({ rpc: {
  request: { copyDictationText: fixture.copy },
  send: { floatingState: fixture.send, dictationCue: fixture.nativeCue },
} }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useEffect: (effect: () => () => void) => { fixture.dispose = effect(); },
  useState: (initialize: () => FloatingState) => [initialize(), fixture.render],
}));

const recorder = useRecordingStore.getState;
const meeting = useMeetingStore.getState;
const latest = () => fixture.render.mock.lastCall?.[0];
const live = { type: "recording", sessionId: "clip", activeTracks: ["mic"], startTime: 1 } as const;

describe("floating recorder", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.stubGlobal("window", new EventTarget());
    recorder().setPlatform("darwin");
  });
  afterEach(() => {
    fixture.dispose?.();
    recorder().reset();
    meeting().clearMeetingAndRestoreVoice();
    useDictationStore.setState(useDictationStore.getInitialState(), true);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    ["inserted", undefined, true],
    ["paste-sent", undefined, false],
    ["copy", true, true],
    ["copy", false, false],
    ["copy", undefined, false],
    ["error", undefined, false],
  ] as const)("keeps dictation visible until %s (copied %s) and avoids repeating native paste cues", (status, copiedToClipboard, success) => {
    useFloatingRecorder();
    useDictationStore.setState({ phase: "recording" });
    recorder().setSessionState({ type: "acquiring", requestedTracks: ["mic"] });
    expect(fixture.nativeCue).not.toHaveBeenCalled();
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    recorder().setNativeMicLevel(0.5);
    vi.advanceTimersByTime(1000);
    expect(fixture.nativeCue).toHaveBeenCalledExactlyOnceWith({ cue: "start" });
    fixture.send.mockClear();
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    useDictationStore.setState({ phase: "transcribing" });
    recorder().setSessionState({ type: "idle" });
    vi.advanceTimersByTime(10000);
    const result = { token: "private", recordingId: "clip", status, text: "secret", copiedToClipboard };
    useDictationStore.setState({ phase: "idle", result });
    expect(fixture.send.mock.calls.map(([state]) => state.phase)).toEqual(["saving", "saving", "transcribing", status]);
    expect(fixture.send.mock.calls.every(([state]) => state.mode === "dictation")).toBe(true);
    useDictationStore.setState({ result: { ...result } });
    if (status === "copy") useDictationStore.setState({ manualCopy: "copied" });
    expect(fixture.nativeCue.mock.calls).toEqual(success
      ? [[{ cue: "start" }], [{ cue: "complete" }]] : [[{ cue: "start" }]]);
    expect(fixture.localCue).not.toHaveBeenCalled();
  });

  it.each(["win32", "linux"])("plays locally on %s and stays silent on cancellation", (platform) => {
    recorder().setPlatform(platform);
    useFloatingRecorder();
    useDictationStore.setState({ phase: "recording" });
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    useDictationStore.setState({ phase: "transcribing" });
    recorder().setSessionState({ type: "idle" });
    useDictationStore.setState({ phase: "idle" });
    expect(latest()?.phase).toBe("idle");
    expect(fixture.localCue).toHaveBeenCalledExactlyOnceWith("start");
    expect(fixture.nativeCue).not.toHaveBeenCalled();
  });

  it("stays silent for meetings and system capture", () => {
    useFloatingRecorder();
    meeting().selectNextRecordingMode("meeting");
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    recorder().setSessionState({ type: "idle" });
    meeting().selectNextRecordingMode("voice");
    useDictationStore.setState({ phase: "recording" });
    recorder().setSessionState({ ...live, activeTracks: ["mic", "system"] });
    expect(fixture.nativeCue).not.toHaveBeenCalled();
  });

  it("forwards a native mic attack before the next timer, then stays quiet after stop", () => {
    useFloatingRecorder();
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
    useFloatingRecorder();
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

  it("publishes acquisition and cancellation, and unsubscribes on unmount", () => {
    useFloatingRecorder();
    expect(latest()?.phase).toBe("idle");
    recorder().setSessionState({ type: "acquiring", requestedTracks: ["mic"] });
    expect(latest()).toMatchObject({ phase: "starting", mic: true, system: false });
    recorder().setSessionState({ type: "cancelling" });
    expect(latest()?.phase).toBe("saving");
    recorder().setSessionState({ type: "idle" });
    expect(latest()?.phase).toBe("idle");
    fixture.dispose?.();
    fixture.send.mockClear();
    window.dispatchEvent(new Event("shortcut-retry"));
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    expect(fixture.send).not.toHaveBeenCalled();
  });

  it.each([
    [NO_SOURCES_ERROR, "no-input"],
    [DICTATION_MIC_ERROR, "mic-disabled"],
    [PICKER_REQUIRED_ERROR, "share-required"],
  ] as const)("repeats and expires the setup cue for %s", (message, audioIssue) => {
    recorder().setPlatform("win32");
    recorder().setMicEnabled(false);
    recorder().setSystemAudioEnabled(audioIssue === "share-required");
    useFloatingRecorder();
    recorder().setRecordingError("private failure");
    expect(latest()?.phase).toBe("idle");
    recorder().setRecordingError(message);
    expect(latest()).toMatchObject({ phase: "error", audioIssue });
    vi.advanceTimersByTime(6000);
    expect(latest()?.phase).toBe("idle");
    recorder().setRecordingError(null);
    recorder().setRecordingError(message);
    expect(latest()).toMatchObject({ phase: "error", audioIssue });
    vi.advanceTimersByTime(6000);
    expect(latest()?.phase).toBe("idle");
    const sent = JSON.stringify(fixture.send.mock.calls);
    expect(sent).not.toContain(message);
    expect(sent).not.toContain("private failure");
  });

  it("warns on missing microphone packets, including after they resume", () => {
    useFloatingRecorder();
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
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    useDictationStore.setState({ phase: "idle" });
    recorder().setSessionState({ type: "idle" });
    recorder().setNativeMicReceiveState(null);
    expect(latest()).toMatchObject({ phase: "error", audioIssue: "interrupted" });
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    expect(latest()?.audioIssue).toBeUndefined();
  });

  it("prioritizes lost tracks and limits over mic warnings", () => {
    useFloatingRecorder();
    recorder().setSessionState({ ...live, activeTracks: ["system"] });
    recorder().setNativeMicReceiveState("gap");
    expect(latest()?.audioIssue).toBeUndefined();
    recorder().setSessionState({ ...live, activeTracks: ["mic", "system"] });
    meeting().continueRecordingAsMeeting();
    expect(latest()).toMatchObject({ mode: "meeting", audioIssue: "mic-gap" });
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
    useFloatingRecorder();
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
    useFloatingRecorder();
    recorder().setSessionState({ ...live, activeTracks: ["mic", "system"] });
    meeting().continueRecordingAsMeeting();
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
    vi.advanceTimersByTime(6000);
    expect(latest()?.phase).toBe("idle");
  });

  it("does not let an earlier dictation result hide the current meeting", () => {
    useFloatingRecorder();
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    meeting().continueRecordingAsMeeting();
    useDictationStore.setState({
      result: { token: "private", recordingId: "previous", status: "inserted", text: "old" },
    });
    expect(latest()).toMatchObject({ mode: "meeting", phase: "recording" });
  });

  it("samples the active source without animation frames and stops sampling on cleanup", () => {
    const read = vi.fn((data: Uint8Array) => data.fill(160));
    recorder().setMicAnalyser({ fftSize: 128, getByteTimeDomainData: read } as unknown as AnalyserNode);
    useFloatingRecorder();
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

  it("keeps dictation on the same capture meter through promotion without owner polling", async () => {
    useFloatingRecorder();
    useDictationStore.setState({ enabled: true });
    useDictationStore.getState().begin({
      beginDictation: vi.fn().mockResolvedValue({ token: "target" }), finishDictation: vi.fn(), discardDictation: vi.fn(),
    });
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    expect(fixture.send.mock.lastCall?.[0]).toMatchObject({ mode: "dictation", meterSessionId: "clip", level: 0 });
    expect(latest()).not.toHaveProperty("meterSessionId");
    expect(vi.getTimerCount()).toBe(0);
    fixture.send.mockClear();
    recorder().setNativeMicLevel(0.8);
    vi.advanceTimersByTime(1000);
    expect(fixture.send).not.toHaveBeenCalled();
    meeting().continueRecordingAsMeeting();
    await Promise.resolve();
    expect(fixture.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      mode: "meeting", meterSessionId: "clip", level: 0,
    }));
    expect(fixture.nativeCue).toHaveBeenCalledExactlyOnceWith({ cue: "start" });
  });

  it("resumes owner sampling if dictation is cancelled without promotion", async () => {
    useFloatingRecorder();
    useDictationStore.setState({ phase: "recording" });
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    useDictationStore.setState({ phase: "idle" });
    await Promise.resolve();
    recorder().setNativeMicLevel(0.6);
    expect(fixture.send.mock.lastCall?.[0]).toMatchObject({ mode: "recorder", level: 0.6 });
    expect(fixture.send.mock.lastCall?.[0]).not.toHaveProperty("meterSessionId");
  });

  it("hands the standalone recorder meter to Bun on promotion and still sends meeting warnings", () => {
    useFloatingRecorder();
    recorder().setSessionState({ ...live, activeTracks: ["mic", "system"] });
    recorder().setNativeMicLevel(0.3);
    expect(fixture.send.mock.lastCall?.[0]).toMatchObject({ level: 0.3 });
    meeting().continueRecordingAsMeeting();
    expect(fixture.send.mock.lastCall?.[0]).toMatchObject({ meterSessionId: "clip", level: 0 });
    fixture.send.mockClear();
    recorder().setNativeMicLevel(0.8);
    vi.advanceTimersByTime(2000);
    expect(fixture.send).not.toHaveBeenCalled();
    recorder().setNativeSystemReceiveState("gap");
    expect(fixture.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      meterSessionId: "clip", audioIssue: "system-gap",
    }));
  });

  it("publishes meeting mode and saved duration without forwarding note changes", () => {
    useFloatingRecorder();
    meeting().selectNextRecordingMode("meeting");
    expect(latest()?.mode).toBe("meeting");
    meeting().selectNextRecordingMode("voice");
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    meeting().continueRecordingAsMeeting();
    fixture.send.mockClear();
    meeting().setDraft("Private notes");
    recorder().updateStatus(520, 123);
    meeting().mark();
    expect(meeting().draft).toBe("Private notes");
    expect(meeting().meeting?.notes).toEqual([{ atMs: 520, text: "Bookmark" }]);
    expect(fixture.send).not.toHaveBeenCalled();
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    recorder().addRecording({
      id: "clip", durationMs: 1400, meeting: meeting().snapshot() ?? undefined, tracks: [],
      fileName: "private.wav", createdAt: "", filePath: "", fileSizeBytes: 0,
      config: { sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true, systemAudioEnabled: false, micDeviceId: null },
    });
    recorder().setSessionState({ type: "idle" });
    meeting().clearMeetingAndRestoreVoice();
    window.dispatchEvent(new Event("shortcut-retry"));
    expect(latest()).toMatchObject({ phase: "saved", mode: "meeting", elapsedMs: 1400 });
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/clip|private|bookmark/i);
    vi.advanceTimersByTime(6000);
    expect(latest()?.phase).toBe("idle");
  });

  it("publishes transcription status and exposes neither target nor text while showing copy feedback", () => {
    useFloatingRecorder();
    useDictationStore.setState({ phase: "transcribing" });
    expect(latest()).toMatchObject({ phase: "transcribing", mode: "dictation" });
    useDictationStore.setState({
      phase: "idle", result: { token: "secret", recordingId: "clip", status: "copy", text: "sensitive" },
    });
    expect(latest()?.phase).toBe("copy");
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/secret|clip|sensitive/);
    vi.advanceTimersByTime(6000);
    expect(latest()?.phase).toBe("idle");
  });

  it.each([true, false])("タイムアウト後の保存を完了音やコピーなしで一度通知する（先にタイムアウト表示 %s）", timeoutFirst => {
    useFloatingRecorder();
    useDictationStore.setState({ phase: "recording" });
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    useDictationStore.setState({ phase: "transcribing" });
    recorder().setSessionState({ type: "idle" });
    fixture.send.mockClear();
    const job = { token: "secret", recordingId: "clip", text: "" } as const;
    if (timeoutFirst) {
      useDictationStore.setState({ phase: "idle", result: { ...job, status: "error", reason: "timeout" } });
      vi.advanceTimersByTime(6000);
    }
    useDictationStore.setState({ phase: "idle", result: { ...job, status: "library-saved" } });
    expect(latest()).toMatchObject({ phase: "library-saved", mode: "dictation" });
    expect(fixture.nativeCue).toHaveBeenCalledExactlyOnceWith({ cue: "start" });
    expect(fixture.copy).not.toHaveBeenCalled();
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/secret|clip/);
    vi.advanceTimersByTime(6000);
    expect(latest()?.phase).toBe("idle");
  });

  it.each(["inserted", "paste-sent"] as const)("shows %s briefly and clears the notice on the next recording", (status) => {
    useFloatingRecorder();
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
    useFloatingRecorder();
    useDictationStore.setState({
      result: { token: "secret", recordingId: "clip", status: "copy", text: "sensitive", reason },
    });
    expect(latest()?.checkField).toBe(reason !== "focus-changed");
    expect(JSON.stringify(fixture.send.mock.calls)).not.toContain(reason);
    window.dispatchEvent(new Event("shortcut-retry"));
    expect(latest()?.phase).toBe("copy");
  });

  it("shows the brief Fn retry hint without forwarding arbitrary key data", () => {
    useFloatingRecorder();
    window.dispatchEvent(new CustomEvent("shortcut-retry", { detail: { key: "Fn" } }));
    expect(fixture.send.mock.lastCall?.[0]).toMatchObject({ phase: "retry", mode: "dictation", retryKey: "Fn" });
    vi.advanceTimersByTime(1400);
    expect(latest()?.phase).toBe("idle");
    expect(latest()?.retryKey).toBeUndefined();
    window.dispatchEvent(new CustomEvent("shortcut-retry", { detail: { key: "private" } }));
    expect(latest()?.phase).toBe("retry");
    expect(latest()?.retryKey).toBeUndefined();
    expect(JSON.stringify(fixture.send.mock.calls)).not.toContain("private");
  });

  it("prompts for another shortcut only while idle or after success and never retries automatically", () => {
    useFloatingRecorder();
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
  });

  it("shows successful automatic copy without sending the transcript or copying again", () => {
    useFloatingRecorder();
    useDictationStore.setState({
      result: { token: "private", recordingId: "clip", status: "copy", text: "secret", copiedToClipboard: true },
    });
    expect(latest()).toMatchObject({ phase: "copy", copyStatus: "copied" });
    vi.advanceTimersByTime(1400);
    expect(latest()?.phase).toBe("idle");
    expect(fixture.copy).not.toHaveBeenCalled();
    expect(JSON.stringify(fixture.send.mock.calls)).not.toMatch(/secret|clip|private/);
  });

  it("expires a failed automatic copy without retrying", () => {
    useFloatingRecorder();
    useDictationStore.setState({
      result: { token: "private", recordingId: "clip", status: "copy", text: "secret", copiedToClipboard: false },
    });
    expect(latest()).toMatchObject({ phase: "copy", copyStatus: "failed" });
    expect(fixture.copy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(6000);
    expect(latest()?.phase).toBe("idle");
  });

  it("reflects Library retries only while the copy notice is active", async () => {
    useFloatingRecorder();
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
    useFloatingRecorder();
    fixture.copy.mockResolvedValueOnce({ success: true });
    const result = { token: "secret", recordingId: "clip", status: "copy", text: "sensitive" } as const;
    useDictationStore.setState({ result });
    const pending = useDictationStore.getState().copyResult(result, { copyDictationText: fixture.copy });
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    const revision = latest()?.revision;
    await pending;
    vi.advanceTimersByTime(6000);
    expect(fixture.send.mock.lastCall?.[0]).toMatchObject({ phase: "recording", revision });
    expect(latest()?.phase).toBe("recording");
    expect(latest()?.copyStatus).toBeUndefined();
  });

  it("keeps a failed connection visible after dictation cleanup, without exposing the error message", () => {
    useFloatingRecorder();
    useDictationStore.setState({ phase: "recording" });
    recorder().setSessionState({ type: "acquiring", requestedTracks: ["mic"] });
    recorder().setSessionState({ type: "error", message: "private details" });
    useDictationStore.setState({ phase: "idle" });
    expect(latest()).toMatchObject({ phase: "error", mode: "dictation" });
    expect(JSON.stringify(fixture.send.mock.calls)).not.toContain("private details");
    vi.advanceTimersByTime(6000);
    expect(latest()?.phase).toBe("idle");
  });

  it("publishes active recording status when platform detection fails", () => {
    recorder().setPlatform("");
    useFloatingRecorder();
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    expect(fixture.send).toHaveBeenLastCalledWith(expect.objectContaining({ phase: "recording" }));
  });

  it("keeps preview local without polling the meter", () => {
    recorder().setPlatform("browser-preview");
    useFloatingRecorder();
    recorder().setSessionState({ ...live, activeTracks: ["mic"] });
    expect(vi.getTimerCount()).toBe(0);
    expect(fixture.send).not.toHaveBeenCalled();
  });
});
