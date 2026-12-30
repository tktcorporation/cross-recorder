import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DictationResult, GlobeGesture, RecordingMetadata, RecordingTrackLimit } from "@shared/types.js";

const fixtures = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  handlers: new Map<string, (notification: { globe?: GlobeGesture; shortcutToken?: string } | DictationResult | RecordingTrackLimit | { sessionId: string; status: "gap" | "receiving" } | { sessionId: string; reason: string } | { sessionId: string; level: number }) => void>(),
  sessionId: "s1",
  request: {
    startRecordingSession: vi.fn(),
    finalizeRecording: vi.fn(),
    getPlatform: vi.fn(),
    beginDictation: vi.fn(),
    prepareOllamaFillers: vi.fn(),
    finishDictation: vi.fn(),
    discardDictation: vi.fn(),
  },
  manager: {
    start: vi.fn(),
    stop: vi.fn(),
    stopTrack: vi.fn(),
    cancel: vi.fn(),
    getSessionId: vi.fn(),
    onTrackEnded: vi.fn(),
    onError: vi.fn(),
    getMicAnalyser: vi.fn().mockReturnValue(null),
    getSystemAnalyser: vi.fn().mockReturnValue(null),
    getElapsedMs: vi.fn().mockReturnValue(0),
    getTotalBytes: vi.fn().mockReturnValue(0),
  },
}));

// Exercise the real hook's event/ref lifecycle without a DOM or recording devices.
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void | (() => void)) => { fixtures.effects.push(effect); },
}));
vi.mock("../stores/recordingStore.js", async (original) => {
  const store = await original<typeof import("../stores/recordingStore.js")>();
  const useStore = (selector: (state: ReturnType<typeof store.useRecordingStore.getState>) => unknown) => selector(store.useRecordingStore.getState());
  return { ...store, useRecordingStore: Object.assign(useStore, store.useRecordingStore) };
});
vi.mock("./useRpc.js", () => ({
  useRpc: () => ({ request: fixtures.request }),
}));
vi.mock("./useWindowEvent.js", () => ({
  useWindowEvent: (name: string, handler: (notification: { globe?: GlobeGesture; shortcutToken?: string } | DictationResult | RecordingTrackLimit | { sessionId: string; status: "gap" | "receiving" } | { sessionId: string; reason: string } | { sessionId: string; level: number }) => void) => {
    fixtures.handlers.set(name, handler);
  },
}));
vi.mock("@audio/AudioCaptureManager.js", () => ({
  AudioCaptureManager: class {
    start = fixtures.manager.start;
    constructor(private transport: object) {}
    stop() { return fixtures.manager.stop(this.transport); }
    stopTrack = fixtures.manager.stopTrack;
    cancel = fixtures.manager.cancel;
    getSessionId = fixtures.manager.getSessionId;
    onTrackEnded = fixtures.manager.onTrackEnded;
    onError = fixtures.manager.onError;
    getMicAnalyser = fixtures.manager.getMicAnalyser;
    getSystemAnalyser = fixtures.manager.getSystemAnalyser;
    getElapsedMs = fixtures.manager.getElapsedMs;
    getTotalBytes = fixtures.manager.getTotalBytes;
  },
}));

import { useRecording } from "./useRecording.js";
import * as preferences from "../lib/dictationPreferences.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { hasPartialMic, useRecordingStore } from "../stores/recordingStore.js";

describe("useRecording lifecycle", () => {
  const cleanups: Array<() => void> = [];

  function mount() {
    const actions = useRecording();
    for (const effect of fixtures.effects.splice(0)) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    return actions;
  }

  function unmount() {
    for (const cleanup of cleanups.splice(0)) cleanup();
  }

  function notify(sessionId: string, trackKind: "mic" | "system") {
    const receive = fixtures.handlers.get("recording-track-limit-reached");
    if (!receive) throw new Error("Track limit event handler was not registered");
    receive({ sessionId, trackKind, reason: "wav-size-limit" });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    fixtures.effects = [];
    fixtures.handlers.clear();
    fixtures.sessionId = "s1";
    fixtures.request.getPlatform.mockReset().mockResolvedValue({ platform: "linux", nativeSystemAudioAvailable: true });
    useRecordingStore.getState().reset();
    useMeetingStore.setState({ unsavedMeetings: [] });
    fixtures.manager.getSessionId.mockImplementation(() => fixtures.sessionId);
    fixtures.manager.start.mockResolvedValue("s1");
    fixtures.manager.stop.mockImplementation(({ finalizeRecording }) =>
      finalizeRecording({ sessionId: fixtures.sessionId }));
    fixtures.request.finalizeRecording.mockImplementation(async ({ meeting }) => ({
      id: "saved-s1", tracks: [{ trackKind: "mic" }], meeting,
    }));
    fixtures.manager.cancel.mockResolvedValue(undefined);
  });

  afterEach(() => { unmount(); });

  it("switches the current recording to meeting mode without replacing its sources or clock", async () => {
    useRecordingStore.getState().setSystemAudioEnabled(true);
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    fixtures.handlers.get("promote-meeting")?.({});
    expect(useMeetingStore.getState().meeting).toBeNull();
    useRecordingStore.getState().updateStatus(1750.5, 1024);
    useMeetingStore.getState().continueRecordingAsMeeting();
    expect(useRecordingStore.getState().elapsedMs).toBe(1750.5);
    expect(useRecordingStore.getState().sessionState).toMatchObject({ activeTracks: ["mic"] });
    expect(fixtures.manager.start).toHaveBeenCalledOnce();
    expect(fixtures.manager.stop).not.toHaveBeenCalled();
    useRecordingStore.getState().updateStatus(2010, 2048);
    useMeetingStore.getState().addNote("   ");
    useMeetingStore.getState().setDraft("check");
    useMeetingStore.getState().addNote("  check  ");
    expect(useMeetingStore.getState().draft).toBe("");
    useRecordingStore.getState().updateStatus(4010, 4096);
    useMeetingStore.getState().setDraft("Follow up");
    fixtures.handlers.get("toggle-recording")?.({});
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
    const meeting = {
      startedAtMs: 1750,
      notes: [{ atMs: 2010, text: "check" }, { atMs: 4010, text: "Follow up" }],
    };
    expect(fixtures.request.finalizeRecording).toHaveBeenCalledExactlyOnceWith({ sessionId: "s1", meeting });
    expect(useRecordingStore.getState().recordings[0]?.meeting).toEqual(meeting);
    expect(useMeetingStore.getState()).toMatchObject({ armed: false, meeting: null, draft: "" });
    expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
  });

  it("keeps an immutable snapshot for a delayed save even if the view closes", async () => {
    const actions = mount();
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    expect(fixtures.manager.start).toHaveBeenCalledWith(expect.objectContaining({ meeting: true }));
    useMeetingStore.getState().setDraft("Last note");
    fixtures.manager.stop.mockImplementationOnce(async ({ finalizeRecording }) => {
      await Promise.resolve();
      return finalizeRecording({ sessionId: "s1" });
    });
    actions.stopRecording();
    useMeetingStore.getState().setDraft("Late edit");
    unmount();
    await vi.waitFor(() => expect(fixtures.request.finalizeRecording).toHaveBeenCalledExactlyOnceWith({
      sessionId: "s1", meeting: { startedAtMs: 0, notes: [{ atMs: 0, text: "Last note" }] },
    }));
    expect(useMeetingStore.getState().meeting).toBeNull();
  });

  it("clears meeting mode when acquisition is cancelled or finalization fails", async () => {
    const actions = mount();
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    actions.startRecording();
    actions.stopRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
    expect(useMeetingStore.getState()).toMatchObject({ armed: false, meeting: null });
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    useMeetingStore.getState().continueRecordingAsMeeting();
    useMeetingStore.getState().setDraft("Temporary note");
    fixtures.manager.stop.mockRejectedValueOnce(new Error("Disk full"));
    actions.stopRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("error"));
    expect(useMeetingStore.getState()).toMatchObject({ armed: false, meeting: null, draft: "" });
  });

  it.each(["failed", "missing", "empty", "changed text", "changed offset", "saved"])("preserves notes exactly once after disconnect (%s)", async (outcome) => {
    const actions = mount();
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    useRecordingStore.getState().updateStatus(1250, 1024);
    useMeetingStore.getState().addNote("Decision");
    useMeetingStore.getState().setDraft("Follow up");
    useRecordingStore.getState().updateStatus(2900, 2048);
    useMeetingStore.getState().mark();
    useRecordingStore.getState().updateStatus(7500, 4096);
    const snapshot = useMeetingStore.getState().snapshot();
    expect(snapshot?.notes).toEqual([
      { atMs: 1250, text: "Decision" },
      { atMs: 1250, text: "Follow up" },
      { atMs: 2900, text: "Bookmark" },
    ]);
    if (outcome === "failed") fixtures.manager.stop.mockRejectedValueOnce(new Error("Disk full"));
    if (outcome === "missing") fixtures.manager.stop.mockResolvedValueOnce({ id: "s1", tracks: [] });
    if (outcome === "empty") fixtures.manager.stop.mockResolvedValueOnce({
      id: "s1", tracks: [], meeting: { startedAtMs: 0, notes: [] },
    });
    if (snapshot && (outcome === "changed text" || outcome === "changed offset")) {
      const notes = snapshot.notes.map((note) => outcome === "changed text"
        ? { ...note, text: "Different" }
        : { ...note, atMs: note.atMs + 500 });
      fixtures.manager.stop.mockResolvedValueOnce({
        id: "s1", tracks: [], meeting: { ...snapshot, notes },
      });
    }
    fixtures.manager.onTrackEnded.mock.calls[0]?.[0]("mic");
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type)
      .toBe(outcome === "failed" ? "error" : "idle"));
    expect(useMeetingStore.getState().meeting).toBeNull();
    if (outcome === "saved") {
      expect(useRecordingStore.getState().recordings[0]?.meeting).toEqual(snapshot);
      expect(useMeetingStore.getState().unsavedMeetings).toEqual([]);
      return;
    }
    expect(useMeetingStore.getState().unsavedMeetings).toEqual([snapshot]);
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    expect(useMeetingStore.getState().meeting?.notes).toEqual([]);
    expect(useMeetingStore.getState().unsavedMeetings).toEqual([snapshot]);
    useMeetingStore.getState().setDraft("New draft");
    fixtures.manager.stop.mockRejectedValueOnce(new Error("Disk full"));
    actions.stopRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("error"));
    const pending = useMeetingStore.getState().unsavedMeetings;
    expect(pending).toHaveLength(2);
    if (pending[0]) useMeetingStore.getState().dismissUnsavedMeeting(pending[0]);
    expect(useMeetingStore.getState().unsavedMeetings).toEqual([pending[1]]);
  });

  describe("opt-in shortcut dictation", () => {
    const result: DictationResult = {
      token: "target", recordingId: "saved-s1", status: "copy", text: "Hello.", raw: "um hello",
    };

    beforeEach(() => {
      fixtures.request.beginDictation.mockResolvedValue({ token: "target" });
      fixtures.request.finishDictation.mockResolvedValue({ success: true });
      fixtures.request.discardDictation.mockResolvedValue({ success: true });
      useDictationStore.getState().setEnabled(true);
    });

    afterEach(() => {
      useDictationStore.getState().setEnabled(false);
      useDictationStore.getState().dismiss();
    });

    function dictate() {
      const actions = mount();
      fixtures.handlers.get("toggle-recording")?.({});
      return actions;
    }

    it("prepares Ollama only after capture succeeds and still finishes if the message fails", async ({ onTestFinished }) => {
      const read = vi.spyOn(preferences, "readPreferences").mockReturnValueOnce({
        cleanup: true, fillerModel: "ollama", replacements: [{ from: "private", to: "rule" }],
      });
      onTestFinished(() => read.mockRestore());
      const capture = Promise.withResolvers<string>();
      fixtures.manager.start.mockReturnValueOnce(capture.promise);
      fixtures.request.prepareOllamaFillers.mockRejectedValueOnce(new Error("unavailable"));
      const actions = dictate();
      await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledOnce());
      expect(read).not.toHaveBeenCalled();
      expect(fixtures.request.prepareOllamaFillers).not.toHaveBeenCalled();
      capture.resolve("s1");
      await vi.waitFor(() => expect(fixtures.request.prepareOllamaFillers)
        .toHaveBeenCalledExactlyOnceWith({ token: "target", sessionId: "s1" }));
      expect(useRecordingStore.getState().sessionState.type).toBe("recording");
      actions.stopRecording();
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledWith(
        expect.objectContaining({ preferences: { cleanup: true, replacements: [] } }),
      ));
    });

    it.for(["manual", "meeting", "apple", "standard", "cancelled"])("skips model loading for %s", async (mode, { onTestFinished }) => {
      const read = vi.spyOn(preferences, "readPreferences").mockReturnValue({
        cleanup: true, replacements: [],
        fillerModel: mode === "apple" ? "apple" : mode === "standard" ? undefined : "ollama",
      });
      onTestFinished(() => read.mockRestore());
      if (mode === "meeting") useMeetingStore.getState().selectNextRecordingMode("meeting");
      const actions = mount();
      if (mode === "manual") actions.startRecording();
      else fixtures.handlers.get("toggle-recording")?.({});
      if (mode === "cancelled") actions.stopRecording();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type)
        .toBe(mode === "cancelled" ? "idle" : "recording"));
      expect(fixtures.request.prepareOllamaFillers).not.toHaveBeenCalled();
    });

    it.each(["Fn", "chord", "web", "unknown"])("uses a shortcut token only for a known native Mac mic (%s)", async (mode) => {
      const fast = mode === "Fn" || mode === "chord";
      fixtures.request.getPlatform.mockResolvedValueOnce({ platform: "darwin", nativeMicAvailable: mode !== "web" });
      const actions = mount();
      if (mode !== "unknown") await vi.waitFor(() => expect(useRecordingStore.getState().platform).toBe("darwin"));
      fixtures.handlers.get("toggle-recording")?.({ globe: mode === "Fn" ? "down" : undefined, shortcutToken: "press" });
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      expect(fixtures.request.beginDictation).toHaveBeenCalledTimes(fast ? 0 : 1);
      const manager = fixtures.manager.start.mock.contexts[0] as {
        transport: { startRecordingSession: (p: { sessionId: string }) => void };
      };
      manager.transport.startRecordingSession({ sessionId: "s1" });
      const token = fast ? "press" : "target";
      expect(fixtures.request.startRecordingSession).toHaveBeenCalledExactlyOnceWith({ sessionId: "s1", dictationToken: token });
      actions.stopRecording();
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledWith(
        expect.objectContaining({ token, recordingId: "saved-s1" }),
      ));
    });

    it("ends Fn dictation on release without chord debounce", async () => {
      mount();
      const toggle = fixtures.handlers.get("toggle-recording");
      toggle?.({ globe: "down" });
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      toggle?.({ globe: "up" });
      toggle?.({ globe: "up" });
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledOnce());
      expect(fixtures.manager.start).toHaveBeenCalledOnce();
    });

    it.each(["release", "click", "lock", "toggle", "other"])("reports the actual Mac hold stop (%s)", async mode => {
      fixtures.request.getPlatform.mockResolvedValueOnce({ platform: "darwin", nativeMicAvailable: true });
      const actions = mount();
      const toggle = fixtures.handlers.get("toggle-recording");
      toggle?.({ globe: "down" });
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      if (mode === "click") actions.stopRecording();
      if (mode === "lock" || mode === "toggle") toggle?.({ globe: mode });
      if (mode === "other") toggle?.({});
      toggle?.({ globe: "up" });
      if (mode === "lock" || mode === "toggle" || mode === "other") toggle?.({ globe: "down" });
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledOnce());
      expect(fixtures.request.finalizeRecording.mock.calls[0]?.[0].holdReleased).toBe(mode === "release" ? true : undefined);
      expect(fixtures.request.finalizeRecording.mock.calls[0]?.[0].dictationDrainMs).toBeGreaterThanOrEqual(0);
    });

    it.for(["global", "hands-free", "reversed clock", "Linux"])(
      "times only the renderer drain after an accepted Mac stop (%s)", async (mode, { onTestFinished }) => {
        const clock = vi.spyOn(performance, "now").mockReturnValue(100);
        onTestFinished(() => clock.mockRestore());
        if (mode !== "Linux") fixtures.request.getPlatform.mockResolvedValueOnce({ platform: "darwin" });
        fixtures.manager.stop.mockImplementationOnce(async ({ finalizeRecording }) => {
          await Promise.resolve();
          clock.mockReturnValue(mode === "reversed clock" ? 10 : 10_025.5);
          return finalizeRecording({ sessionId: "s1" });
        });
        mount();
        const toggle = fixtures.handlers.get("toggle-recording");
        const shortcut = mode === "hands-free" ? { globe: "toggle" as const } : {};
        toggle?.(shortcut);
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
        if (mode === "global") toggle?.({}); // repeat during the guard
        clock.mockReturnValue(10_000);
        toggle?.(shortcut);
        await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledOnce());
        expect(fixtures.request.finalizeRecording).toHaveBeenCalledExactlyOnceWith({
          sessionId: "s1", ...((mode === "global" || mode === "hands-free") && { dictationDrainMs: 25.5 }),
        });
      },
    );

    it.each([true, false])("saves without insertion when Fn monitoring stops (locked=%s)", async (locked) => {
      vi.stubGlobal("window", new EventTarget());
      try {
        mount();
        const toggle = fixtures.handlers.get("toggle-recording");
        toggle?.({ globe: "down" });
        if (locked) {
          toggle?.({ globe: "lock" });
          toggle?.({ globe: "up" });
        }
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
        toggle?.({ globe: "reset" });
        toggle?.({ globe: "up" });
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
        expect(useRecordingStore.getState().recordings[0]?.id).toBe("saved-s1");
        expect(fixtures.request.discardDictation).toHaveBeenCalledOnce();
        expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it.each(["token", "platform", "reset"])("releases Fn before startup RPCs finish (%s)", async (pending) => {
      vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: { getItem: () => null } }));
      try {
        const retry = vi.fn();
        window.addEventListener("shortcut-retry", retry);
        const target = Promise.withResolvers<{ token: string }>();
        const platform = Promise.withResolvers<object>();
        if (pending === "platform") {
          fixtures.request.getPlatform.mockReturnValueOnce(platform.promise);
          target.resolve({ token: "late" });
        }
        fixtures.request.beginDictation.mockReturnValueOnce(target.promise);
        mount();
        const toggle = fixtures.handlers.get("toggle-recording");
        toggle?.({ globe: "down" });
        toggle?.({ globe: pending === "reset" ? "reset" : "up" });
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
        expect(retry).toHaveBeenCalledTimes(pending === "reset" ? 0 : 1);
        expect(fixtures.manager.start).not.toHaveBeenCalled();

        toggle?.({ globe: "down" });
        platform.resolve({ platform: "darwin", nativeMicAvailable: true, nativeSystemAudioAvailable: true });
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
        target.resolve({ token: "late" });
        await vi.waitFor(() => expect(fixtures.request.discardDictation).toHaveBeenCalledExactlyOnceWith({ token: "late" }));
        expect(useRecordingStore.getState().sessionState.type).toBe("recording");
        expect(fixtures.manager.start).toHaveBeenCalledOnce();
        const manager = fixtures.manager.start.mock.contexts[0] as {
          transport: { startRecordingSession: (p: { sessionId: string }) => void };
        };
        manager.transport.startRecordingSession({ sessionId: "s1" });
        expect(fixtures.request.startRecordingSession).toHaveBeenCalledExactlyOnceWith({
          sessionId: "s1", dictationToken: "target",
        });
        toggle?.({ globe: "up" });
        await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ token: "target", recordingId: "saved-s1" }),
        ));
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it.each(["held", "locked", "toggle", "reset", "unmount"])("retries early Fn only after mic cleanup (%s)", async (mode) => {
      vi.stubGlobal("window", new EventTarget());
      try {
        const retry = vi.fn(() => useRecordingStore.getState().sessionState.type);
        window.addEventListener("shortcut-retry", retry);
        let acquire!: (id: string) => void;
        let release!: () => void;
        fixtures.manager.start.mockImplementationOnce(() => new Promise((resolve) => { acquire = resolve; }));
        fixtures.manager.cancel.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
        mount();
        const toggle = fixtures.handlers.get("toggle-recording");
        toggle?.({ globe: mode === "toggle" ? "toggle" : "down" });
        await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledOnce());
        if (mode === "toggle") toggle?.({ globe: "toggle" });
        if (mode === "locked") {
          toggle?.({ globe: "lock" });
          toggle?.({ globe: "up" });
          toggle?.({ globe: "down" });
        }
        toggle?.({ globe: "up" });
        expect(useRecordingStore.getState().sessionState.type).toBe("cancelling");
        acquire("s1");
        await vi.waitFor(() => expect(fixtures.manager.cancel).toHaveBeenCalledOnce());
        expect(retry).not.toHaveBeenCalled();
        if (mode === "reset") toggle?.({ globe: "reset" });
        if (mode === "unmount") unmount();
        release();
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
        if (mode === "held") {
          expect(retry).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: { key: "Fn" } }));
          expect(retry).toHaveReturnedWith("idle");
        } else expect(retry).not.toHaveBeenCalled();
        expect(fixtures.manager.start).toHaveBeenCalledOnce();
        expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
        expect(fixtures.request.finalizeRecording).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("cancels startup when Fn monitoring stops during acquisition", async () => {
      mount();
      const toggle = fixtures.handlers.get("toggle-recording");
      toggle?.({ globe: "down" });
      expect(useRecordingStore.getState().sessionState.type).toBe("acquiring");
      toggle?.({ globe: "reset" });
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
      expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
      expect(fixtures.request.finalizeRecording).not.toHaveBeenCalled();
    });

    it.each(["toggle", "down"] as const)("starts hands-free directly and stops on %s", async (stop) => {
      mount();
      const toggle = fixtures.handlers.get("toggle-recording");
      toggle?.({ globe: "toggle" });
      toggle?.({ globe: "up" });
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      toggle?.({ globe: stop });
      toggle?.({ globe: "up" });
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledOnce());
      expect(fixtures.manager.start).toHaveBeenCalledOnce();
    });

    it("keeps Fn + Space hands-free through release until the next press", async () => {
      mount();
      const toggle = fixtures.handlers.get("toggle-recording");
      toggle?.({ globe: "down" });
      toggle?.({ globe: "lock" });
      toggle?.({ globe: "up" });
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      toggle?.({ globe: "down" });
      toggle?.({ globe: "up" });
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledOnce());
      expect(fixtures.manager.start).toHaveBeenCalledOnce();
    });

    it.each(["acquiring", "recording"] as const)("locks a hold with the global shortcut while %s", async (phase) => {
      const clock = vi.spyOn(performance, "now").mockReturnValue(100);
      try {
        mount();
        const toggle = fixtures.handlers.get("toggle-recording");
        toggle?.({ globe: "down" });
        if (phase === "recording") {
          await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
        }
        toggle?.({});
        toggle?.({ globe: "up" });
        expect(useRecordingStore.getState().sessionState.type).toBe(phase);
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
        clock.mockReturnValue(600);
        toggle?.({}); // Auto-repeat must not immediately finish the promoted hold.
        expect(useRecordingStore.getState().sessionState.type).toBe("recording");
        clock.mockReturnValue(1300);
        if (phase === "acquiring") toggle?.({ globe: "down" });
        else toggle?.({});
        await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledOnce());
        expect(fixtures.manager.start).toHaveBeenCalledOnce();
        expect(fixtures.request.discardDictation).not.toHaveBeenCalled();
      } finally {
        clock.mockRestore();
      }
    });

    it("still stops a hold promoted to a meeting with the global shortcut", async () => {
      mount();
      const toggle = fixtures.handlers.get("toggle-recording");
      toggle?.({ globe: "down" });
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      fixtures.handlers.get("promote-meeting")?.({});
      toggle?.({ globe: "up" });
      toggle?.({});
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
      expect(useRecordingStore.getState().recordings[0]?.meeting).toBeDefined();
      expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
    });

    it.each(["down", "toggle"] as const)("finishes hands-free chord dictation on a fresh %s", async (stop) => {
      dictate();
      const toggle = fixtures.handlers.get("toggle-recording");
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      toggle?.({ globe: "up" });
      toggle?.({ globe: "lock" });
      toggle?.({ globe: "reset" });
      expect(useRecordingStore.getState().sessionState.type).toBe("recording");
      toggle?.({ globe: stop });
      toggle?.({ globe: "up" });
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ token: "target", recordingId: "saved-s1" }),
      ));
      expect(fixtures.manager.start).toHaveBeenCalledOnce();
      expect(fixtures.request.discardDictation).not.toHaveBeenCalled();
    });

    it("cancels hands-free chord startup on a new hold without inserting", async () => {
      const target = Promise.withResolvers<{ token: string }>();
      fixtures.request.beginDictation.mockReturnValueOnce(target.promise);
      dictate();
      const toggle = fixtures.handlers.get("toggle-recording");
      toggle?.({ globe: "down" });
      toggle?.({ globe: "up" });
      target.resolve({ token: "late" });
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
      await vi.waitFor(() => expect(fixtures.request.discardDictation).toHaveBeenCalledExactlyOnceWith({ token: "late" }));
      expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
      expect(fixtures.manager.start).not.toHaveBeenCalled();
    });

    it.each(["meeting", "chord", "manual"])("never stops a %s recording with Fn", async (source) => {
      if (source === "chord") useDictationStore.getState().setEnabled(false);
      const actions = mount();
      const toggle = fixtures.handlers.get("toggle-recording");
      if (source === "manual") actions.startRecording();
      else toggle?.(source === "meeting" ? { globe: "down" } : {});
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      if (source === "meeting") fixtures.handlers.get("promote-meeting")?.({});
      toggle?.({ globe: "toggle" });
      toggle?.({ globe: "up" });
      toggle?.({ globe: "down" });
      toggle?.({ globe: "reset" });
      expect(useRecordingStore.getState().sessionState.type).toBe("recording");
      actions.stopRecording();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
    });

    it("keeps a late save in Library without notifying a remounted recorder", async () => {
      const saved = vi.fn();
      vi.stubGlobal("window", new EventTarget());
      try {
        window.addEventListener("dictation-audio-saved", saved);
        const actions = dictate();
        const state = useRecordingStore.getState;
        await vi.waitFor(() => expect(state().sessionState.type).toBe("recording"));
        let complete!: () => void;
        fixtures.manager.stop.mockImplementationOnce(() => new Promise((resolve) => {
          complete = () => resolve({ id: "late-voice" });
        }));
        actions.saveDictationAudioOnly();
        unmount();
        mount();
        complete();
        await vi.waitFor(() => expect(state().recordings[0]?.id).toBe("late-voice"));
        expect(state().sessionState.type).toBe("idle");
        expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
        expect(saved).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    const interrupted: RecordingMetadata = {
      id: "s1", fileName: "s1", filePath: "/s1", createdAt: "2026-01-01T00:00:00Z",
      fileSizeBytes: 96044, durationMs: 1000, incompleteAudio: true,
      tracks: [{ trackKind: "mic", channels: 1, fileName: "mic.wav", filePath: "/s1/mic.wav", fileSizeBytes: 96044 }],
      config: { sampleRate: 48000, bitDepth: 16, channels: 1, micEnabled: true, systemAudioEnabled: false, micDeviceId: null },
    };
    it.each([
      ["before", "shortcut"], ["after", "shortcut"], ["in history before", "button"], ["after", "button"],
    ])("keeps one interrupted transcript arriving %s the save reply without insertion via %s", async (timing, stop) => {
      fixtures.request.getPlatform.mockResolvedValueOnce({ platform: "darwin", nativeMicAvailable: true });
      const actions = dictate();
      const state = useRecordingStore.getState;
      await vi.waitFor(() => expect(state().sessionState.type).toBe("recording"));
      const receive = fixtures.handlers.get("native-mic-receive-state");
      const level = fixtures.handlers.get("native-mic-level");
      level?.({ sessionId: "s1", level: 0.7 });
      receive?.({ sessionId: "old", status: "gap" });
      expect(state().nativeMicLevel).toBe(0.7);
      receive?.({ sessionId: "s1", status: "gap" });
      level?.({ sessionId: "s1", level: 0.9 });
      expect(state().nativeMicLevel).toBe(0);
      expect(state().nativeMicReceiveState).toBe("gap");
      receive?.({ sessionId: "s1", status: "receiving" });
      level?.({ sessionId: "s1", level: 0.6 });
      expect(state().nativeMicLevel).toBe(0.6);
      expect(state().nativeMicInterrupted).toBe(true);
      expect(state().sessionState.type).toBe("recording");
      const done = {
        status: "done", trackKind: "mic", text: "Before and after.",
      } as const;
      const complete = () => state().finishTranscription("s1", done);
      fixtures.request.finalizeRecording.mockImplementationOnce(async () => {
        if (timing === "before") complete();
        if (timing === "in history before") {
          state().setRecordings([{ ...interrupted, transcription: done, transcripts: { mic: done.text } }]);
        }
        return { ...interrupted, transcription: { status: "transcribing", trackKind: "mic" } };
      });
      if (stop === "button") actions.stopRecording();
      else {
        // The second press follows the normal shortcut repeat guard.
        const afterSpeech = performance.now() + 2_000;
        const clock = vi.spyOn(performance, "now").mockReturnValueOnce(afterSpeech);
        try {
          fixtures.handlers.get("toggle-recording")?.({});
        } finally {
          clock.mockRestore();
        }
      }
      await vi.waitFor(() => expect(state().sessionState.type).toBe("idle"));
      expect(fixtures.request.finalizeRecording).toHaveBeenCalledExactlyOnceWith({
        sessionId: "s1", incompleteAudio: true, recoverInterruptedDictation: true,
      });
      if (timing === "after") complete();
      expect(state().recordings).toHaveLength(1);
      const [row] = state().recordings;
      expect(row).toMatchObject({ incompleteAudio: true, transcripts: { mic: "Before and after." } });
      expect(row && hasPartialMic(row)).toBe(true);
      expect(useDictationStore.getState()).toMatchObject({ phase: "idle", result: null });
      expect(state().recordingError).toContain("partial recording");
      expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
      expect(fixtures.request.discardDictation).toHaveBeenCalledExactlyOnceWith({ token: "target" });
      receive?.({ sessionId: "s1", status: "gap" });
      expect(state().nativeMicReceiveState).toBeNull();
      expect(state().nativeMicInterrupted).toBe(false);
    });

    it("allows a Library retry after the host detects a gap during stop and reports an early error", async () => {
      fixtures.request.getPlatform.mockResolvedValueOnce({ platform: "darwin", nativeMicAvailable: true });
      const actions = dictate();
      const state = useRecordingStore.getState;
      await vi.waitFor(() => expect(state().sessionState.type).toBe("recording"));
      fixtures.request.finalizeRecording.mockImplementationOnce(async () => {
        state().finishTranscription("s1", { status: "error", trackKind: "mic", error: "Unavailable" });
        return { ...interrupted, transcription: { status: "transcribing", trackKind: "mic" } };
      });
      actions.stopRecording();
      await vi.waitFor(() => expect(state().sessionState.type).toBe("idle"));
      expect(fixtures.request.finalizeRecording).toHaveBeenCalledExactlyOnceWith({
        sessionId: "s1", recoverInterruptedDictation: true, dictationDrainMs: expect.any(Number),
      });
      expect(state().recordings[0]?.transcriptionErrors?.mic).toBe("Unavailable");
      await state().transcribe("s1", "mic", async () => ({ status: "done", trackKind: "mic", text: "Saved." }));
      const [row] = state().recordings;
      expect(row).toMatchObject({ incompleteAudio: true, transcripts: { mic: "Saved." } });
      expect(row && hasPartialMic(row)).toBe(true);
      expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
    });

    it.each(["insert", "local"] as const)("keeps partially saved native audio without reporting %s success", async (destination) => {
      const saved = vi.fn();
      vi.stubGlobal("window", new EventTarget());
      try {
        window.addEventListener("dictation-audio-saved", saved);
        const actions = dictate();
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
        fixtures.request.finalizeRecording.mockResolvedValueOnce({ id: "s1", incompleteAudio: true });
        if (destination === "insert") actions.stopRecording();
        else actions.saveDictationAudioOnly();
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
        expect(useRecordingStore.getState().recordings[0]).toEqual({ id: "s1", incompleteAudio: true });
        expect(fixtures.request.finalizeRecording).toHaveBeenCalledExactlyOnceWith({ sessionId: "s1" });
        expect(useRecordingStore.getState().recordingError).toContain("partial recording");
        expect(fixtures.request.discardDictation).toHaveBeenCalledExactlyOnceWith({ token: "target" });
        expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
        expect(useDictationStore.getState().phase).toBe("idle");
        expect(saved).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it.each(["manual", "save only", "meeting", "cancel", "track loss", "limit"])(
      "does not authorize recovery of an interrupted native mic for %s", async (scenario) => {
        fixtures.request.getPlatform.mockResolvedValueOnce({ platform: "darwin", nativeMicAvailable: true });
        const actions = mount();
        if (scenario === "manual") actions.startRecording();
        else fixtures.handlers.get("toggle-recording")?.({});
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
        fixtures.handlers.get("native-mic-receive-state")?.({ sessionId: "s1", status: "gap" });
        if (scenario === "meeting") fixtures.handlers.get("promote-meeting")?.({});
        if (scenario === "cancel") useDictationStore.getState().cancel();
        if (scenario === "save only") actions.saveDictationAudioOnly();
        else if (scenario === "track loss") fixtures.handlers.get("native-mic-error")?.({ sessionId: "s1", reason: "Disconnected" });
        else if (scenario === "limit") notify("s1", "mic");
        else actions.stopRecording();
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
        expect(fixtures.request.finalizeRecording).toHaveBeenCalledOnce();
        expect(fixtures.request.finalizeRecording.mock.calls[0]?.[0]).not.toHaveProperty("recoverInterruptedDictation");
        expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
      },
    );

    it.each([true, false])("revokes insertion before a local-only save (success=%s)", async (success) => {
      const saved = vi.fn();
      vi.stubGlobal("window", new EventTarget());
      try {
        window.addEventListener("dictation-audio-saved", saved);
        const actions = dictate();
        actions.saveDictationAudioOnly();
        expect(useRecordingStore.getState().sessionState.type).toBe("acquiring");
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
        fixtures.manager.stop.mockImplementationOnce(async ({ finalizeRecording }) => {
          expect(useDictationStore.getState().phase).toBe("idle");
          if (!success) throw new Error("Disk full");
          return finalizeRecording({ sessionId: "s1" });
        });
        actions.saveDictationAudioOnly();
        expect(useDictationStore.getState().phase).toBe("idle");
        expect(useRecordingStore.getState().sessionState.type).toBe("stopping");
        expect(saved).not.toHaveBeenCalled();
        actions.saveDictationAudioOnly();
        actions.stopRecording();
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe(success ? "idle" : "error"));
        fixtures.handlers.get("dictation-result")?.(result);
        expect(useDictationStore.getState()).toMatchObject({ enabled: true, phase: "idle", result: null });
        expect(fixtures.manager.stop).toHaveBeenCalledOnce();
        expect(fixtures.request.discardDictation).toHaveBeenCalledExactlyOnceWith({ token: "target" });
        expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
        if (success) {
          expect(useRecordingStore.getState().recordings[0]?.id).toBe("saved-s1");
          expect(saved).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: { recordingId: "saved-s1" } }));
        } else {
          expect(saved).not.toHaveBeenCalled();
          expect(useRecordingStore.getState().recordingError).toBe("Disk full");
          expect(useRecordingStore.getState().recordings).toHaveLength(0);
        }
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("gives an armed meeting priority for one shortcut start, then restores dictation", async () => {
      useMeetingStore.getState().selectNextRecordingMode("meeting");
      useRecordingStore.getState().setMicEnabled(false);
      useRecordingStore.getState().setSystemAudioEnabled(true);
      const clock = vi.spyOn(performance, "now").mockReturnValue(100);
      try {
        const actions = dictate();
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
        expect(fixtures.request.beginDictation).not.toHaveBeenCalled();
        expect(useRecordingStore.getState().sessionState).toMatchObject({ activeTracks: ["system"] });
        actions.stopRecording();
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
        expect(useRecordingStore.getState().recordings[0]?.meeting).toEqual({ startedAtMs: 0, notes: [] });
        clock.mockReturnValue(1200);
        fixtures.handlers.get("toggle-recording")?.({});
        expect(fixtures.request.beginDictation).toHaveBeenCalledOnce();
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState).toMatchObject({
          type: "recording", activeTracks: ["mic"],
        }));
      } finally {
        clock.mockRestore();
      }
    });

    it("waits for the target before opening the mic and revokes it on promotion", async () => {
      let resolve!: (target: { token: string }) => void;
      fixtures.request.beginDictation.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
      useRecordingStore.getState().setSystemAudioEnabled(true);
      const actions = dictate();
      actions.startRecording();
      fixtures.handlers.get("toggle-recording")?.({});
      await vi.dynamicImportSettled();
      expect(useRecordingStore.getState().sessionState.type).toBe("acquiring");
      expect(fixtures.manager.start).not.toHaveBeenCalled();
      expect(fixtures.request.beginDictation).toHaveBeenCalledOnce();
      useRecordingStore.getState().setSelectedMicId("rotated");
      resolve({ token: "late" });
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      expect(fixtures.manager.start).toHaveBeenCalledWith(expect.objectContaining({
        micDeviceId: "rotated", micEnabled: true, systemAudioEnabled: false,
      }));
      const continueRecordingAsMeeting = fixtures.handlers.get("promote-meeting");
      useRecordingStore.getState().updateStatus(1250, 1024);
      continueRecordingAsMeeting?.({});
      actions.saveDictationAudioOnly();
      expect(useDictationStore.getState()).toMatchObject({ phase: "idle", enabled: true });
      useRecordingStore.getState().updateStatus(1500, 2048);
      continueRecordingAsMeeting?.({});
      expect(useRecordingStore.getState().sessionState).toMatchObject({ activeTracks: ["mic"] });
      expect(fixtures.manager.start).toHaveBeenCalledOnce();
      expect(fixtures.manager.stop).not.toHaveBeenCalled();
      actions.stopRecording();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
      expect(fixtures.request.discardDictation).toHaveBeenCalledExactlyOnceWith({ token: "late" });
      expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
      expect(useRecordingStore.getState().recordings[0]?.meeting?.startedAtMs).toBe(1250);
      expect(useRecordingStore.getState().systemAudioEnabled).toBe(false);
      continueRecordingAsMeeting?.({});
      expect(useMeetingStore.getState().meeting).toBeNull();
    });

    it("uses the native default mic for a hotkey even before the platform is known", async () => {
      let resolve!: (platform: object) => void;
      fixtures.request.getPlatform.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
      const actions = dictate();
      await vi.dynamicImportSettled();
      expect(fixtures.manager.start).not.toHaveBeenCalled();
      resolve({ platform: "darwin", nativeMicAvailable: true, nativeSystemAudioAvailable: true });
      await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledWith(expect.objectContaining({
        nativeMic: { label: null }, micEnabled: true, systemAudioEnabled: false,
      })));
      actions.stopRecording();
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledOnce());
    });

    it.each([true, false])("never opens the old mic after a menu choice (confirmed=%s)", async confirmed => {
      const choice = Promise.withResolvers<boolean>();
      fixtures.request.getPlatform.mockResolvedValue({ platform: "darwin", nativeMicAvailable: true });
      useRecordingStore.setState({ selectedMicId: "avf:1111", pendingMicChoice: choice.promise });
      dictate();
      await vi.dynamicImportSettled();
      expect(fixtures.manager.start).not.toHaveBeenCalled();
      if (confirmed) useRecordingStore.getState().setSelectedMicId("avf:2222");
      choice.resolve(confirmed);
      if (confirmed) {
        await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          nativeMic: { label: null, deviceId: "avf:2222" }, micDeviceId: "avf:2222",
        })));
      } else {
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("error"));
        expect(fixtures.manager.start).not.toHaveBeenCalled();
      }
    });

    it("claims a native shortcut before a slow microphone check finishes", async () => {
      const choice = Promise.withResolvers<boolean>();
      fixtures.request.getPlatform.mockResolvedValueOnce({ platform: "darwin", nativeMicAvailable: true });
      const actions = mount();
      await vi.waitFor(() => expect(useRecordingStore.getState().platform).toBe("darwin"));
      useRecordingStore.setState({ pendingMicChoice: choice.promise });
      fixtures.handlers.get("toggle-recording")?.({ shortcutToken: "press" });
      const claimed = fixtures.request.beginDictation.mock.calls.slice();
      expect(fixtures.manager.start).not.toHaveBeenCalled();
      useRecordingStore.getState().setSelectedMicId("avf:2222");
      choice.resolve(true);
      await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        nativeMic: { label: null, deviceId: "avf:2222" },
      })));
      actions.stopRecording();
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledOnce());
      expect(claimed).toEqual([[{ nativeMic: true, shortcutToken: "press" }]]);
      expect(fixtures.request.finishDictation).toHaveBeenCalledWith(expect.objectContaining({ token: "target" }));
    });

    it("reports a menu failure even when the scan ended before a shortcut", async () => {
      fixtures.request.getPlatform.mockResolvedValue({ platform: "darwin", nativeMicAvailable: true });
      useRecordingStore.setState({ selectedMicId: "avf:1111", failedMicChoices: { voice: true } });
      dictate();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("error"));
      expect(fixtures.manager.start).not.toHaveBeenCalled();
      expect(useRecordingStore.getState().failedMicChoices.voice).toBeFalsy();
      const state = useRecordingStore.getState();
      expect(state.recordingError).toMatch(/microphone/i);
      state.setDevices([{ deviceId: "avf:1111", label: "Previous", kind: "audioinput", isDefault: true }]);
      expect(useRecordingStore.getState().recordingError).toBe(state.recordingError);
      state.setSelectedMicId(null);
      expect(useRecordingStore.getState().recordingError).toBeNull();
    });

    it("recovers the saved native mic when the startup query fails during a hidden shortcut", async () => {
      vi.stubGlobal("document", { hidden: true });
      try {
        const initial = Promise.withResolvers<object>();
        fixtures.request.getPlatform.mockReturnValueOnce(initial.promise).mockResolvedValueOnce({
          platform: "darwin", nativeMicAvailable: true, nativeSystemAudioAvailable: true,
        });
        const deviceId = "avf:2222";
        useRecordingStore.getState().setSelectedMicId(deviceId);
        dictate();
        expect(fixtures.request.getPlatform).toHaveBeenCalledOnce();
        initial.reject(new Error("IPC not ready"));
        await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
        expect(fixtures.request.getPlatform).toHaveBeenCalledTimes(2);
        expect(fixtures.manager.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          nativeMic: { label: null, deviceId }, micDeviceId: deviceId, systemAudioEnabled: false,
        }));
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("retries a failed startup query once per start and never substitutes a default mic", async () => {
      fixtures.request.getPlatform.mockRejectedValueOnce(new Error("startup")).mockRejectedValueOnce(new Error("retry"));
      useRecordingStore.getState().setSelectedMicId("avf:2222");
      mount();
      await vi.dynamicImportSettled();
      expect(fixtures.request.getPlatform).toHaveBeenCalledOnce();
      fixtures.handlers.get("toggle-recording")?.({});
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("error"));
      expect(fixtures.request.getPlatform).toHaveBeenCalledTimes(2);
      expect(fixtures.manager.start).not.toHaveBeenCalled();
    });

    it("does not retry platform detection for a cancelled start", async () => {
      const initial = Promise.withResolvers<object>();
      fixtures.request.getPlatform.mockReturnValueOnce(initial.promise);
      const actions = dictate();
      actions.stopRecording();
      initial.reject(new Error("startup"));
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
      expect(fixtures.request.getPlatform).toHaveBeenCalledOnce();
      expect(fixtures.manager.start).not.toHaveBeenCalled();
    });

    it("does not open the mic when cancelled during platform recovery", async () => {
      const retry = Promise.withResolvers<object>();
      fixtures.request.getPlatform.mockRejectedValueOnce(new Error("startup")).mockReturnValueOnce(retry.promise);
      const actions = dictate();
      await vi.waitFor(() => expect(fixtures.request.getPlatform).toHaveBeenCalledTimes(2));
      actions.stopRecording();
      retry.resolve({ platform: "darwin", nativeMicAvailable: true, nativeSystemAudioAvailable: true });
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
      expect(fixtures.manager.start).not.toHaveBeenCalled();
    });

    it("never re-enables a disabled Voice microphone for dictation", () => {
      useRecordingStore.getState().setMicEnabled(false);
      useRecordingStore.getState().setSystemAudioEnabled(true);
      dictate();
      expect(fixtures.request.beginDictation).not.toHaveBeenCalled();
      expect(fixtures.manager.start).not.toHaveBeenCalled();
      expect(useRecordingStore.getState().recordingError).toContain("Voice microphone");
      useRecordingStore.getState().setMicEnabled(true);
      expect(useRecordingStore.getState().recordingError).toBeNull();
    });

    it("keeps the raw transcript and uses only the microphone on the next Voice start", async () => {
      useRecordingStore.getState().setSystemAudioEnabled(true);
      const actions = dictate();
      expect(fixtures.request.beginDictation).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      expect(fixtures.manager.start).toHaveBeenCalledWith(expect.objectContaining({
        micEnabled: true, systemAudioEnabled: false, nativeSystemAudio: false,
      }));
      actions.stopRecording();
      actions.saveDictationAudioOnly();
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledExactlyOnceWith({
        token: "target", recordingId: "saved-s1", preferences: { cleanup: true, replacements: [] },
      }));
      actions.startRecording();
      expect(fixtures.manager.start).toHaveBeenCalledOnce();
      const receive = fixtures.handlers.get("dictation-result");
      receive?.({ ...result, token: "stale" });
      receive?.({ ...result, recordingId: "another" });
      expect(useDictationStore.getState().phase).toBe("transcribing");
      useRecordingStore.getState().finishTranscription("saved-s1", {
        status: "done", trackKind: "mic", text: result.raw,
      });
      receive?.(result);
      expect(useDictationStore.getState()).toMatchObject({ phase: "idle", result });
      expect(useRecordingStore.getState().recordings[0]?.transcripts).toEqual({ mic: "um hello" });
      expect(useRecordingStore.getState()).toMatchObject({ micEnabled: true, systemAudioEnabled: false });
      actions.startRecording();
      await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenLastCalledWith(expect.objectContaining({
        micEnabled: true, systemAudioEnabled: false,
      })));
      expect(fixtures.request.beginDictation).toHaveBeenCalledOnce();
    });

    it("keeps the recording retryable when dictation submission fails", async () => {
      fixtures.request.finishDictation.mockResolvedValueOnce({ success: false });
      const actions = dictate();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      actions.stopRecording();
      await vi.waitFor(() => expect(fixtures.request.discardDictation).toHaveBeenCalledOnce());
      expect(useDictationStore.getState()).toMatchObject({ phase: "idle", result: { status: "error" } });
      expect(useRecordingStore.getState().recordings[0]).toMatchObject({
        id: "saved-s1", transcription: { status: "error" },
      });
    });

    it("revokes a late target after cancelling during acquisition", async () => {
      let resolve!: (target: { token: string }) => void;
      fixtures.request.beginDictation.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
      const actions = dictate();
      await vi.dynamicImportSettled();
      actions.stopRecording();
      actions.startRecording();
      resolve({ token: "late" });
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
      expect(fixtures.manager.start).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(fixtures.request.discardDictation).toHaveBeenCalledExactlyOnceWith({ token: "late" }));
      expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
      expect(useDictationStore.getState().phase).toBe("idle");
    });

    it("does not open the microphone if the dictation handshake fails", async () => {
      fixtures.request.beginDictation.mockRejectedValueOnce(new Error("RPC unavailable"));
      const actions = dictate();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("error"));
      expect(fixtures.manager.start).not.toHaveBeenCalled();
      expect(useDictationStore.getState().phase).toBe("idle");
      actions.startRecording();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      expect(fixtures.manager.start).toHaveBeenCalledOnce();
    });

    it("discards a handshake that completes after unmount without opening the microphone", async () => {
      let resolve!: (target: { token: string }) => void;
      fixtures.request.beginDictation.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
      dictate();
      await vi.dynamicImportSettled();
      unmount();
      resolve({ token: "late" });
      await vi.waitFor(() => expect(fixtures.request.discardDictation).toHaveBeenCalledExactlyOnceWith({ token: "late" }));
      expect(fixtures.manager.start).not.toHaveBeenCalled();
      expect(useRecordingStore.getState().sessionState.type).toBe("idle");
    });

    it.each(["limit", "disconnect", "flush", "unmount"])("discards on %s without authorizing insertion", async (event) => {
      const actions = dictate();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      if (event === "limit") notify("s1", "mic");
      if (event === "disconnect") fixtures.manager.onTrackEnded.mock.calls[0]?.[0]("mic");
      if (event === "unmount") unmount();
      if (event === "flush") {
        actions.stopRecording();
        fixtures.manager.onError.mock.calls[0]?.[0]("chunk_write_failed");
      }
      await vi.waitFor(() => expect(fixtures.request.discardDictation).toHaveBeenCalledExactlyOnceWith({ token: "target" }));
      expect(fixtures.request.finishDictation).not.toHaveBeenCalled();
      expect(useDictationStore.getState().phase).toBe("idle");
    });

    it("cancels insertion but keeps the saved transcription when recognition completes later", async () => {
      const actions = dictate();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      actions.stopRecording();
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledOnce());
      useDictationStore.getState().cancel();
      fixtures.handlers.get("dictation-result")?.(result);
      await vi.waitFor(() => expect(fixtures.request.discardDictation).toHaveBeenCalledOnce());
      expect(useDictationStore.getState()).toMatchObject({ phase: "idle", result: null });
      expect(useRecordingStore.getState().recordings[0]?.transcription?.status).toBe("transcribing");
      useRecordingStore.getState().finishTranscription("saved-s1", {
        status: "done", trackKind: "mic", text: "saved",
      });
      expect(useRecordingStore.getState().recordings[0]?.transcripts).toEqual({ mic: "saved" });
    });

    it("preserves a completed transcript when cancellation precedes the finish acknowledgement", async () => {
      let acknowledge!: (reply: { success: boolean }) => void;
      fixtures.request.finishDictation.mockImplementationOnce(() =>
        new Promise((resolve) => { acknowledge = resolve; }));
      const actions = dictate();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      actions.stopRecording();
      await vi.waitFor(() => expect(fixtures.request.finishDictation).toHaveBeenCalledOnce());
      useRecordingStore.getState().finishTranscription("saved-s1", {
        status: "done", trackKind: "mic", text: "completed",
      });
      useDictationStore.getState().cancel();
      acknowledge({ success: true });
      await vi.waitFor(() => expect(fixtures.request.discardDictation).toHaveBeenCalledOnce());
      expect(useRecordingStore.getState().recordings[0]?.transcription).toMatchObject({
        status: "done", text: "completed",
      });
    });
  });

  it("uses the global shortcut once per key press and ignores a held key", async () => {
    let time = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => time);
    try {
      mount();
      const toggle = fixtures.handlers.get("toggle-recording");
      if (!toggle) throw new Error("Missing shortcut handler");
      toggle({});
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      for (time = 500; time <= 1500; time += 500) toggle({});
      expect(fixtures.manager.stop).not.toHaveBeenCalled();
      time = 2500;
      toggle({});
      toggle({});
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
      expect(fixtures.manager.stop).toHaveBeenCalledOnce();
      expect(fixtures.manager.start).toHaveBeenCalledOnce();
    } finally {
      clock.mockRestore();
    }
  });

  it.each(["idle", "restart", "unmount"])("debounces a suppressed shortcut after stop (%s)", async (next) => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal("window", { dispatchEvent });
    vi.useFakeTimers();
    try {
      const actions = mount();
      const toggle = fixtures.handlers.get("toggle-recording");
      if (!toggle) throw new Error("Missing shortcut handler");
      actions.startRecording();
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
      toggle({});
      await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
      toggle({});
      vi.advanceTimersByTime(500);
      toggle({});
      vi.advanceTimersByTime(649);
      expect(dispatchEvent).not.toHaveBeenCalled();
      expect(fixtures.manager.start).toHaveBeenCalledOnce();
      if (next === "restart") actions.startRecording();
      if (next === "unmount") unmount();
      vi.advanceTimersByTime(1);
      if (next !== "idle") {
        expect(dispatchEvent).not.toHaveBeenCalled();
        return;
      }
      expect(dispatchEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "shortcut-retry" }));
      expect(fixtures.manager.start).toHaveBeenCalledOnce();
      toggle({});
      expect(useRecordingStore.getState().sessionState.type).toBe("acquiring");
    } finally {
      unmount();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it.each(["button", "shortcut", "meeting"])("uses the selected mic and only enables system capture in Meeting on %s", async (mode) => {
    const actions = mount();
    if (mode === "meeting") useMeetingStore.getState().selectNextRecordingMode("meeting");
    useRecordingStore.getState().setSelectedMicId("studio");
    useRecordingStore.getState().setSystemAudioEnabled(true);
    if (mode === "button") actions.startRecording();
    else fixtures.handlers.get("toggle-recording")?.({});
    await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledWith(expect.objectContaining({
      micDeviceId: "studio", micEnabled: true, systemAudioEnabled: mode === "meeting", nativeSystemAudio: mode === "meeting",
    })));
  });

  it("uses the selected native meeting mic and system audio via shortcut", async () => {
    fixtures.request.getPlatform.mockResolvedValueOnce({
      platform: "darwin", nativeSystemAudioAvailable: true, nativeMicAvailable: true,
    });
    const recorder = useRecordingStore.getState;
    const actions = mount();
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    recorder().setDevices([{ deviceId: "usb", label: "Studio 42", isDefault: false, kind: "audioinput" }]);
    recorder().setSelectedMicId("usb");
    recorder().setSystemAudioEnabled(true);
    fixtures.handlers.get("toggle-recording")?.({});
    await vi.waitFor(() => expect(recorder().sessionState.type).toBe("recording"));
    expect(fixtures.manager.start).toHaveBeenCalledWith(expect.objectContaining({
      nativeMic: { label: "Studio 42" }, micDeviceId: "usb", nativeSystemAudio: true,
    }));

    const level = fixtures.handlers.get("native-mic-level");
    const lost = fixtures.handlers.get("native-mic-error");
    level?.({ sessionId: "s1", level: 0.6 });
    level?.({ sessionId: "other", level: 1 });
    lost?.({ sessionId: "other", reason: "Disconnected" });
    expect(recorder().nativeMicLevel).toBe(0.6);
    lost?.({ sessionId: "s1", reason: "Disconnected" });
    level?.({ sessionId: "s1", level: 1 });
    expect(recorder().nativeMicLevel).toBe(0);
    expect(recorder().sessionState).toMatchObject({ type: "degraded", activeTracks: ["system"] });
    actions.stopRecording();
    await vi.waitFor(() => expect(recorder().sessionState.type).toBe("idle"));
    expect(recorder().selectedMicId).toBeNull();
    actions.startRecording();
    await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenLastCalledWith(expect.objectContaining({
      nativeMic: undefined, micEnabled: true, systemAudioEnabled: false,
    })));
  });

  it("waits for platform detection before opening a saved native mic from Recorder", async () => {
    let resolve!: (platform: object) => void;
    fixtures.request.getPlatform.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const deviceId = "avf:2222";
    useRecordingStore.getState().setSelectedMicId(deviceId);
    mount().startRecording();
    await vi.dynamicImportSettled();
    expect(useRecordingStore.getState().sessionState.type).toBe("acquiring");
    expect(fixtures.manager.start).not.toHaveBeenCalled();
    resolve({ platform: "darwin", nativeMicAvailable: true });
    await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledWith(expect.objectContaining({
      nativeMic: { label: null, deviceId }, micDeviceId: deviceId, systemAudioEnabled: false,
    })));
    expect(useRecordingStore.getState().recordingError).toBeNull();
  });

  it.each([true, false])("uses the saved native microphone ID for shortcut=%s", async (shortcut) => {
    fixtures.request.getPlatform.mockResolvedValueOnce({ platform: "darwin", nativeMicAvailable: true });
    const deviceId = "avf:2222";
    const state = useRecordingStore.getState();
    state.setDevices([deviceId, "avf:1111"].map((id) => ({
      deviceId: id, label: "USB Audio Device", isDefault: false, kind: "audioinput",
    })));
    state.setSelectedMicId(deviceId);
    const actions = mount();
    if (shortcut) fixtures.handlers.get("toggle-recording")?.({});
    else actions.startRecording();
    await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledWith(expect.objectContaining({
      nativeMic: { label: null, deviceId }, micDeviceId: deviceId,
    })));
  });

  it("never substitutes a default microphone for a device with an ambiguous label", async () => {
    fixtures.request.getPlatform.mockResolvedValueOnce({ platform: "darwin", nativeMicAvailable: true });
    useRecordingStore.getState().setSelectedMicId("unknown");
    mount();
    fixtures.handlers.get("toggle-recording")?.({});
    await vi.waitFor(() => expect(useRecordingStore.getState().recordingError).toContain("uniquely named microphone"));
    expect(fixtures.manager.start).not.toHaveBeenCalled();
  });

  it("fails quickly when hidden without a macOS capture helper", async () => {
    vi.stubGlobal("document", { hidden: true });
    try {
      fixtures.request.getPlatform.mockResolvedValueOnce({ platform: "darwin", nativeMicAvailable: false });
      mount();
      fixtures.handlers.get("toggle-recording")?.({});
      await vi.waitFor(() => expect(useRecordingStore.getState().recordingError).toContain("Background microphone"));
      expect(fixtures.request.getPlatform).toHaveBeenCalledOnce();
      expect(fixtures.manager.start).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("routes a system shortcut requiring a screen picker back to the owner", async () => {
    const actions = mount();
    await vi.waitFor(() => expect(useRecordingStore.getState().platform).toBe("linux"));
    useRecordingStore.getState().setPlatform("win32");
    useRecordingStore.getState().setNativeSystemAudioAvailable(false);
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    useRecordingStore.getState().setSystemAudioEnabled(true);
    fixtures.handlers.get("toggle-recording")?.({});
    await vi.waitFor(() => expect(useRecordingStore.getState().recordingError).toContain("share"));
    expect(fixtures.manager.start).not.toHaveBeenCalled();
    actions.startRecording();
    await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledOnce());
    expect(useRecordingStore.getState().recordingError).toBeNull();
  });

  it("requires a selected audio source for the global shortcut", async () => {
    useRecordingStore.getState().setMicEnabled(false);
    mount();
    fixtures.handlers.get("toggle-recording")?.({});
    expect(useRecordingStore.getState().sessionState.type).toBe("idle");
    expect(fixtures.manager.start).not.toHaveBeenCalled();
    expect(useRecordingStore.getState().recordingError).toContain("Turn on");
    useRecordingStore.getState().setMicEnabled(true);
    expect(useRecordingStore.getState().recordingError).toBeNull();
  });

  it("cancels before acquisition without prompting for a device", async () => {
    const actions = mount();
    actions.startRecording();
    actions.stopRecording();
    expect(useRecordingStore.getState().sessionState.type).toBe("cancelling");
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
    expect(fixtures.manager.start).not.toHaveBeenCalled();
  });

  it("disposes a late acquisition exactly once before allowing a retry", async () => {
    let acquire!: (id: string) => void;
    let release!: () => void;
    fixtures.manager.start.mockImplementationOnce(() => new Promise((resolve) => { acquire = resolve; }));
    fixtures.manager.cancel.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledOnce());
    actions.stopRecording();
    actions.stopRecording();
    expect(fixtures.manager.start.mock.calls[0]?.[0].signal.aborted).toBe(true);
    acquire("s1");
    await vi.waitFor(() => expect(fixtures.manager.cancel).toHaveBeenCalledOnce());
    actions.startRecording();
    expect(useRecordingStore.getState().sessionState.type).toBe("cancelling");
    expect(fixtures.manager.stop).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    expect(fixtures.manager.start).toHaveBeenCalledTimes(2);
  });

  it("does not report user cancellation as a device failure", async () => {
    fixtures.manager.start.mockImplementationOnce(({ signal }: { signal: AbortSignal }) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }));
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledOnce());
    actions.stopRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
    expect(useRecordingStore.getState().recordingError).toBeNull();
    expect(fixtures.manager.cancel).not.toHaveBeenCalled();
  });

  it("retains the remaining track if an input disconnects during startup", async () => {
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    useRecordingStore.getState().setSystemAudioEnabled(true);
    fixtures.manager.start.mockImplementationOnce(async () => {
      fixtures.manager.onTrackEnded.mock.calls[0]?.[0]("mic");
      return "s1";
    });
    mount().startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState).toMatchObject({
      type: "degraded", activeTracks: ["system"],
    }));
    expect(fixtures.manager.stopTrack).toHaveBeenCalledExactlyOnceWith("mic");
    expect(useRecordingStore.getState().recordingError).toContain("Microphone");
  });

  it("keeps a warning without cancelling a partial save or racing finalization at unmount", async () => {
    let finalize!: (metadata: { id: string }) => void;
    fixtures.manager.stop.mockImplementationOnce(() => new Promise((resolve) => { finalize = resolve; }));
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    actions.stopRecording();
    fixtures.manager.onError.mock.calls[0]?.[0]("chunk_write_failed");
    expect(useRecordingStore.getState().sessionState.type).toBe("stopping");
    expect(useRecordingStore.getState().recordingError).toContain("Could not save all audio");
    unmount();
    expect(fixtures.manager.cancel).not.toHaveBeenCalled();
    finalize({ id: "partial" });
    await vi.waitFor(() => expect(useRecordingStore.getState().recordings[0]?.id).toBe("partial"));
  });

  it("applies only this manager's native notification received during acquisition", async () => {
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    useRecordingStore.getState().setSystemAudioEnabled(true);
    let acquired!: (sessionId: string) => void;
    fixtures.manager.start.mockImplementationOnce(() => new Promise<string>((resolve) => { acquired = resolve; }));
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledOnce());
    notify("old", "mic");
    notify("s1", "system");
    notify("s1", "system");
    expect(useRecordingStore.getState().recordingLimitTracks).toEqual([]);
    acquired("s1");
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("degraded"));
    expect(useRecordingStore.getState().sessionState).toMatchObject({ activeTracks: ["mic"] });
    expect(useRecordingStore.getState().recordingLimitTracks).toEqual(["system"]);
    expect(fixtures.manager.stop).not.toHaveBeenCalled();
    expect(fixtures.manager.stopTrack).toHaveBeenCalledExactlyOnceWith("system");
    expect(useRecordingStore.getState().nativeSystemLevel).toBe(0);
  });

  it("retains the warning after last-track finalization and clears it for a new START", async () => {
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    notify("s1", "mic");
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
    expect(useRecordingStore.getState().recordingLimitTracks).toEqual(["mic"]);
    expect(useRecordingStore.getState().recordings.map((recording) => recording.id)).toEqual(["saved-s1"]);
    actions.startRecording();
    expect(useRecordingStore.getState().recordingLimitTracks).toEqual([]);
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
  });

  it("上限トラックだけの波形を消し、重複通知と終了後の native レベルを無視する", async () => {
    const micAnalyser = {} as AnalyserNode;
    const systemAnalyser = {} as AnalyserNode;
    fixtures.manager.getMicAnalyser.mockReturnValueOnce(micAnalyser);
    fixtures.manager.getSystemAnalyser.mockReturnValueOnce(systemAnalyser);
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    useRecordingStore.getState().setSystemAudioEnabled(true);
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    notify("s1", "mic");
    notify("s1", "mic");
    expect(fixtures.manager.stopTrack).toHaveBeenCalledExactlyOnceWith("mic");
    expect(useRecordingStore.getState().micAnalyser).toBeNull();
    expect(useRecordingStore.getState().systemAnalyser).toBe(systemAnalyser);
    useRecordingStore.getState().setNativeSystemLevel(0.7);
    notify("s1", "system");
    const receiveLevel = fixtures.handlers.get("native-system-audio-level");
    if (!receiveLevel) throw new Error("Level handler missing");
    receiveLevel({ sessionId: "s1", level: 0.9 });
    expect(useRecordingStore.getState().nativeSystemLevel).toBe(0);
    expect(useRecordingStore.getState().systemAnalyser).toBeNull();
  });

  it("ignores notifications while stopping and after a subsequent session starts", async () => {
    let finalized!: (metadata: { id: string; tracks: never[] }) => void;
    fixtures.manager.stop.mockImplementationOnce(() => new Promise((resolve) => { finalized = resolve; }));
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    actions.stopRecording();
    notify("s1", "mic");
    expect(useRecordingStore.getState().recordingLimitTracks).toEqual([]);
    finalized({ id: "saved-s1", tracks: [] });
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
    fixtures.sessionId = "s2";
    fixtures.manager.start.mockResolvedValueOnce("s2");
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState).toMatchObject({ type: "recording", sessionId: "s2" }));
    notify("s1", "mic");
    expect(useRecordingStore.getState().recordingLimitTracks).toEqual([]);
    expect(useRecordingStore.getState().sessionState.type).toBe("recording");
    expect(fixtures.manager.stopTrack).not.toHaveBeenCalled();
  });

  it("ignores notifications after cancel cleanup and on the next mounted session", async () => {
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    unmount();
    expect(fixtures.manager.cancel).toHaveBeenCalledOnce();
    notify("s1", "mic");
    expect(useRecordingStore.getState().recordingLimitTracks).toEqual([]);
    fixtures.sessionId = "s2";
    fixtures.manager.start.mockResolvedValueOnce("s2");
    const next = mount();
    next.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState).toMatchObject({ type: "recording", sessionId: "s2" }));
    notify("s1", "mic");
    expect(useRecordingStore.getState().recordingLimitTracks).toEqual([]);
    expect(useRecordingStore.getState().sessionState.type).toBe("recording");
  });
  function native(name: "native-system-audio-error" | "native-system-audio-receive-state", detail: { sessionId: string; reason: string } | { sessionId: string; status: "gap" | "receiving" }) {
    const handler = fixtures.handlers.get(name);
    if (!handler) throw new Error("Native event handler was not registered");
    handler(detail);
  }

  it("データ未受信は録音を継続し、ゼロ音声を含む受信再開で案内を消す", async () => {
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    useRecordingStore.getState().setSystemAudioEnabled(true);
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    useRecordingStore.getState().setNativeSystemLevel(0.8);
    native("native-system-audio-receive-state", { sessionId: "s1", status: "gap" });
    expect(useRecordingStore.getState()).toMatchObject({ nativeSystemReceiveState: "gap", nativeSystemLevel: 0, sessionState: { type: "recording", activeTracks: ["mic", "system"] } });
    expect(fixtures.manager.stopTrack).not.toHaveBeenCalled();
    expect(fixtures.manager.stop).not.toHaveBeenCalled();
    native("native-system-audio-receive-state", { sessionId: "s1", status: "receiving" });
    expect(useRecordingStore.getState().nativeSystemReceiveState).toBe("receiving");
  });

  it("確定した native 障害だけを停止し、重複と非アクティブの通知を無視する", async () => {
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    useRecordingStore.getState().setSystemAudioEnabled(true);
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    native("native-system-audio-receive-state", { sessionId: "s1", status: "gap" });
    native("native-system-audio-error", { sessionId: "s1", reason: "native EOF" });
    native("native-system-audio-error", { sessionId: "s1", reason: "duplicate EOF" });
    native("native-system-audio-receive-state", { sessionId: "s1", status: "gap" });
    expect(useRecordingStore.getState()).toMatchObject({ nativeSystemReceiveState: null, nativeSystemLevel: 0, sessionState: { type: "degraded", activeTracks: ["mic"], lostTracks: ["system"] } });
    expect(fixtures.manager.stopTrack).toHaveBeenCalledExactlyOnceWith("system");
    expect(fixtures.manager.stop).not.toHaveBeenCalled();
  });

  it("最後の native トラック障害でも保存し、停止中と次のセッションの古い通知を無視する", async () => {
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    useRecordingStore.getState().setMicEnabled(false);
    useRecordingStore.getState().setSystemAudioEnabled(true);
    let finalized!: (metadata: { id: string; tracks: never[] }) => void;
    fixtures.manager.stop.mockImplementationOnce(() => new Promise((resolve) => { finalized = resolve; }));
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    native("native-system-audio-error", { sessionId: "s1", reason: "EOF" });
    native("native-system-audio-receive-state", { sessionId: "s1", status: "gap" });
    expect(useRecordingStore.getState().sessionState.type).toBe("stopping");
    expect(useRecordingStore.getState().nativeSystemReceiveState).toBeNull();
    finalized({ id: "saved-s1", tracks: [] });
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("idle"));
    expect(useRecordingStore.getState().recordings.map((recording) => recording.id)).toEqual(["saved-s1"]);
    fixtures.sessionId = "s2";
    fixtures.manager.start.mockResolvedValueOnce("s2");
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState).toMatchObject({ type: "recording", sessionId: "s2" }));
    native("native-system-audio-error", { sessionId: "s1", reason: "queued EOF" });
    native("native-system-audio-receive-state", { sessionId: "s1", status: "gap" });
    expect(useRecordingStore.getState().sessionState.type).toBe("recording");
    expect(useRecordingStore.getState().nativeSystemReceiveState).toBeNull();
  });

  it.each([false, true])("取得中の自セッション通知を取得後に適用し、キャンセル時には破棄する (%s)", async (cancelled) => {
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    useRecordingStore.getState().setSystemAudioEnabled(true);
    let acquired!: (sessionId: string) => void;
    fixtures.manager.start.mockImplementationOnce(() => new Promise<string>((resolve) => { acquired = resolve; }));
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledOnce());
    native("native-system-audio-error", { sessionId: "old", reason: "stale" });
    native("native-system-audio-receive-state", { sessionId: "s1", status: "gap" });
    native("native-system-audio-error", { sessionId: "s1", reason: "EOF" });
    expect(useRecordingStore.getState().nativeSystemReceiveState).toBeNull();
    if (cancelled) unmount();
    acquired("s1");
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe(cancelled ? "idle" : "degraded"));
    expect(fixtures.manager.stopTrack).toHaveBeenCalledTimes(cancelled ? 0 : 1);
    expect(useRecordingStore.getState().nativeSystemReceiveState).toBeNull();
  });

  it("古いレベルと gap 中の遅延レベルを無視し、受信再開後だけ表示する", async () => {
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    useRecordingStore.getState().setSystemAudioEnabled(true);
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(useRecordingStore.getState().sessionState.type).toBe("recording"));
    const level = fixtures.handlers.get("native-system-audio-level");
    if (!level) throw new Error("Level handler missing");
    level({ sessionId: "old", level: 0.7 });
    expect(useRecordingStore.getState().nativeSystemLevel).toBe(0);
    native("native-system-audio-receive-state", { sessionId: "s1", status: "gap" });
    level({ sessionId: "s1", level: 0.7 });
    expect(useRecordingStore.getState().nativeSystemLevel).toBe(0);
    native("native-system-audio-receive-state", { sessionId: "s1", status: "receiving" });
    level({ sessionId: "s1", level: 0.7 });
    expect(useRecordingStore.getState().nativeSystemLevel).toBe(0.7);
    notify("s1", "system");
    native("native-system-audio-receive-state", { sessionId: "s1", status: "gap" });
    native("native-system-audio-error", { sessionId: "s1", reason: "late EOF" });
    expect(useRecordingStore.getState()).toMatchObject({ nativeSystemReceiveState: null, nativeSystemLevel: 0, sessionState: { type: "degraded", activeTracks: ["mic"] } });
    expect(fixtures.manager.stopTrack).toHaveBeenCalledExactlyOnceWith("system");
  });

  it("取得中の gap を取得後に表示して、停止開始で直ちに消す", async () => {
    useMeetingStore.getState().selectNextRecordingMode("meeting");
    useRecordingStore.getState().setSystemAudioEnabled(true);
    let acquired!: (sessionId: string) => void;
    fixtures.manager.start.mockImplementationOnce(() => new Promise<string>((resolve) => { acquired = resolve; }));
    const actions = mount();
    actions.startRecording();
    await vi.waitFor(() => expect(fixtures.manager.start).toHaveBeenCalledOnce());
    native("native-system-audio-receive-state", { sessionId: "s1", status: "gap" });
    expect(useRecordingStore.getState().nativeSystemReceiveState).toBeNull();
    acquired("s1");
    await vi.waitFor(() => expect(useRecordingStore.getState().nativeSystemReceiveState).toBe("gap"));
    actions.stopRecording();
    expect(useRecordingStore.getState().nativeSystemReceiveState).toBeNull();
  });

});
