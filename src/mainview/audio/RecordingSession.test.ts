// src/mainview/audio/RecordingSession.test.ts
import { describe, it, expect, beforeEach } from "vitest";
import { RecordingSession } from "./RecordingSession.js";
import type { SessionState } from "./types.js";

describe("RecordingSession", () => {
  let session: RecordingSession;
  let stateChanges: SessionState[];

  beforeEach(() => {
    session = new RecordingSession();
    stateChanges = [];
    session.on("stateChange", (state) => stateChanges.push(state));
  });

  describe("WAV track limit notifications", () => {
    function acquire(sessionId: string, tracks: Array<"mic" | "system"> = ["mic", "system"]) {
      session.dispatch({ type: "START", requestedTracks: tracks });
      session.dispatch({ type: "ACQUIRED", sessionId, tracks });
    }

    function limit(sessionId: string, trackKind: "mic" | "system") {
      session.dispatch({ type: "TRACK_LIMIT_REACHED", sessionId, trackKind, reason: "wav-size-limit" });
    }

    it("degrades only the affected active track and emits the reason once", () => {
      const limits: unknown[] = [];
      session.on("trackLimitReached", (notification) => limits.push(notification));
      acquire("s1");
      limit("s1", "system");
      expect(session.getState()).toMatchObject({ type: "degraded", activeTracks: ["mic"], lostTracks: ["system"] });
      limit("s1", "system");
      expect(limits).toEqual([{ sessionId: "s1", trackKind: "system", reason: "wav-size-limit" }]);
    });

    it("publishes the limit before its state change even when a listener stops recording", () => {
      acquire("s1");
      const events: string[] = [];
      session.on("stateChange", (state) => events.push(state.type));
      session.on("trackLimitReached", () => {
        events.push(`limit during ${session.getState().type}`);
        session.dispatch({ type: "STOP" });
      });

      limit("s1", "system");

      expect(events).toEqual(["limit during degraded", "stopping", "degraded"]);
      expect(session.getState()).toEqual({ type: "stopping", sessionId: "s1" });
    });

    it("stops when the remaining degraded track reaches the limit", () => {
      acquire("s1");
      session.dispatch({ type: "TRACK_LOST", track: "system" });
      limit("s1", "mic");
      expect(session.getState()).toEqual({ type: "stopping", sessionId: "s1" });
    });

    it("uses normal finalization when the last active track reaches the limit", () => {
      acquire("s1", ["system"]);
      limit("s1", "system");
      expect(session.getState()).toEqual({ type: "stopping", sessionId: "s1" });
      session.dispatch({ type: "FINALIZED" });
      expect(session.getState()).toEqual({ type: "idle" });
    });

    it("ignores old-session, inactive-track and stopping notifications", () => {
      const limits: unknown[] = [];
      session.on("trackLimitReached", (notification) => limits.push(notification));
      acquire("new", ["mic"]);
      limit("old", "mic");
      limit("new", "system");
      expect(session.getState().type).toBe("recording");
      session.dispatch({ type: "STOP" });
      limit("new", "mic");
      session.dispatch({ type: "FINALIZED" });
      limit("new", "mic");
      acquire("next", ["mic"]);
      limit("new", "mic");
      expect(session.getState()).toMatchObject({ type: "recording", sessionId: "next", activeTracks: ["mic"] });
      expect(limits).toEqual([]);
    });
  });

  describe("initial state", () => {
    it("starts in idle state", () => {
      expect(session.getState()).toEqual({ type: "idle" });
    });
  });

  describe("idle → acquiring", () => {
    it("transitions to acquiring on START", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic"] });
      expect(session.getState()).toEqual({
        type: "acquiring",
        requestedTracks: ["mic"],
      });
    });

    it("emits stateChange event", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic"] });
      expect(stateChanges).toHaveLength(1);
      expect(stateChanges[0]).toEqual({
        type: "acquiring",
        requestedTracks: ["mic"],
      });
    });

    it("ignores STOP in idle state", () => {
      session.dispatch({ type: "STOP" });
      expect(session.getState()).toEqual({ type: "idle" });
      expect(stateChanges).toHaveLength(0);
    });
  });

  it("blocks new starts until a cancelled acquisition releases its devices", () => {
    session.dispatch({ type: "START", requestedTracks: ["mic"] });
    session.dispatch({ type: "STOP" });
    session.dispatch({ type: "ACQUIRED", sessionId: "late", tracks: ["mic"] });
    session.dispatch({ type: "START", requestedTracks: ["system"] });
    expect(session.getState()).toEqual({ type: "cancelling" });
    session.dispatch({ type: "CANCELLED" });
    expect(session.getState()).toEqual({ type: "idle" });
  });

  describe("acquiring → recording", () => {
    it("transitions to recording on ACQUIRED", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic", "system"] });
      session.dispatch({
        type: "ACQUIRED",
        sessionId: "test-session",
        tracks: ["mic", "system"],
      });
      const state = session.getState();
      expect(state.type).toBe("recording");
      if (state.type === "recording") {
        expect(state.sessionId).toBe("test-session");
        expect(state.activeTracks).toEqual(["mic", "system"]);
        expect(state.startTime).toBeGreaterThan(0);
      }
    });
  });

  describe("acquiring → error", () => {
    it("transitions to error on ERROR", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic"] });
      session.dispatch({ type: "ERROR", reason: "Permission denied" });
      expect(session.getState()).toEqual({
        type: "error",
        message: "Permission denied",
        lastSessionId: undefined,
      });
    });
  });

  it("ignores ALL_TRACKS_LOST until the session is degraded", () => {
    session.dispatch({ type: "START", requestedTracks: ["mic"] });
    session.dispatch({ type: "ACQUIRED", sessionId: "s1", tracks: ["mic"] });
    session.dispatch({ type: "ALL_TRACKS_LOST" });
    expect(stateChanges.map((state) => state.type)).toEqual(["acquiring", "recording"]);
  });

  it("records each TRACK_LOST report even for a track that was never active", () => {
    session.dispatch({ type: "START", requestedTracks: ["mic"] });
    session.dispatch({ type: "ACQUIRED", sessionId: "s1", tracks: ["mic"] });
    session.dispatch({ type: "TRACK_LOST", track: "system" });
    session.dispatch({ type: "TRACK_LOST", track: "system" });
    expect(session.getState()).toMatchObject({
      type: "degraded",
      activeTracks: ["mic"],
      lostTracks: ["system", "system"],
    });
  });

  describe("recording → degraded", () => {
    it("transitions to degraded when one track is lost", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic", "system"] });
      session.dispatch({
        type: "ACQUIRED",
        sessionId: "s1",
        tracks: ["mic", "system"],
      });
      session.dispatch({ type: "TRACK_LOST", track: "system" });
      const state = session.getState();
      expect(state.type).toBe("degraded");
      if (state.type === "degraded") {
        expect(state.activeTracks).toEqual(["mic"]);
        expect(state.lostTracks).toEqual(["system"]);
      }
    });
  });

  describe("recording → stopping", () => {
    it("transitions to stopping on STOP", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic"] });
      session.dispatch({
        type: "ACQUIRED",
        sessionId: "s1",
        tracks: ["mic"],
      });
      session.dispatch({ type: "STOP" });
      expect(session.getState()).toEqual({
        type: "stopping",
        sessionId: "s1",
      });
    });
  });

  describe("recording with single track → TRACK_LOST", () => {
    it("transitions directly to stopping when only track is lost", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic"] });
      session.dispatch({
        type: "ACQUIRED",
        sessionId: "s1",
        tracks: ["mic"],
      });
      session.dispatch({ type: "TRACK_LOST", track: "mic" });
      expect(session.getState()).toEqual({
        type: "stopping",
        sessionId: "s1",
      });
    });
  });

  describe("degraded → stopping", () => {
    it("allows recorded audio to be finalized after a capture error", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic", "system"] });
      session.dispatch({ type: "ACQUIRED", sessionId: "s1", tracks: ["mic", "system"] });
      session.dispatch({ type: "TRACK_LOST", track: "system" });
      session.dispatch({ type: "ERROR", reason: "AudioContext closed" });
      expect(session.getState()).toEqual({ type: "stopping", sessionId: "s1" });
      session.dispatch({ type: "FINALIZED" });
      expect(session.getState()).toEqual({ type: "idle" });
    });

    it("transitions to stopping on STOP", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic", "system"] });
      session.dispatch({
        type: "ACQUIRED",
        sessionId: "s1",
        tracks: ["mic", "system"],
      });
      session.dispatch({ type: "TRACK_LOST", track: "system" });
      session.dispatch({ type: "STOP" });
      expect(session.getState()).toEqual({
        type: "stopping",
        sessionId: "s1",
      });
    });

    it("transitions to stopping on ALL_TRACKS_LOST", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic", "system"] });
      session.dispatch({
        type: "ACQUIRED",
        sessionId: "s1",
        tracks: ["mic", "system"],
      });
      session.dispatch({ type: "TRACK_LOST", track: "system" });
      session.dispatch({ type: "ALL_TRACKS_LOST" });
      expect(session.getState()).toEqual({
        type: "stopping",
        sessionId: "s1",
      });
    });
  });

  describe("stopping → idle", () => {
    it("transitions to idle on FINALIZED", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic"] });
      session.dispatch({
        type: "ACQUIRED",
        sessionId: "s1",
        tracks: ["mic"],
      });
      session.dispatch({ type: "STOP" });
      session.dispatch({ type: "FINALIZED" });
      expect(session.getState()).toEqual({ type: "idle" });
    });
  });

  describe("stopping → error", () => {
    it("transitions to error on ERROR with lastSessionId", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic"] });
      session.dispatch({
        type: "ACQUIRED",
        sessionId: "s1",
        tracks: ["mic"],
      });
      session.dispatch({ type: "STOP" });
      session.dispatch({ type: "ERROR", reason: "Finalize failed" });
      expect(session.getState()).toEqual({
        type: "error",
        message: "Finalize failed",
        lastSessionId: "s1",
      });
    });
  });

  describe("error → idle", () => {
    it("transitions to idle on DISMISS", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic"] });
      session.dispatch({ type: "ERROR", reason: "test" });
      session.dispatch({ type: "DISMISS" });
      expect(session.getState()).toEqual({ type: "idle" });
    });
  });

  describe("error → acquiring", () => {
    it("transitions to acquiring on START to allow retry after error", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic"] });
      session.dispatch({ type: "ERROR", reason: "Could not start video source" });
      expect(session.getState().type).toBe("error");

      session.dispatch({ type: "START", requestedTracks: ["system"] });
      expect(session.getState()).toEqual({
        type: "acquiring",
        requestedTracks: ["system"],
      });
    });
  });

  describe("invalid transitions are ignored", () => {
    it("ignores START when not idle", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic"] });
      session.dispatch({
        type: "ACQUIRED",
        sessionId: "s1",
        tracks: ["mic"],
      });
      session.dispatch({ type: "START", requestedTracks: ["system"] });
      expect(session.getState().type).toBe("recording");
    });

    it("ignores ACQUIRED when not acquiring", () => {
      session.dispatch({
        type: "ACQUIRED",
        sessionId: "s1",
        tracks: ["mic"],
      });
      expect(session.getState()).toEqual({ type: "idle" });
    });
  });

  describe("recording → stopping on ERROR", () => {
    it("transitions to stopping on ERROR to save data", () => {
      session.dispatch({ type: "START", requestedTracks: ["mic"] });
      session.dispatch({
        type: "ACQUIRED",
        sessionId: "s1",
        tracks: ["mic"],
      });
      session.dispatch({ type: "ERROR", reason: "AudioContext closed" });
      expect(session.getState()).toEqual({
        type: "stopping",
        sessionId: "s1",
      });
    });
  });
});
