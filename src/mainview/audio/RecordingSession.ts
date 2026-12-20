// src/mainview/audio/RecordingSession.ts

import type { TrackKind } from "@shared/types.js";
import type { SessionState, SessionEvent, SessionEventMap } from "./types.js";

type ActiveSession = Extract<SessionState, { type: "recording" | "degraded" }>;

export class RecordingSession {
  private state: SessionState = { type: "idle" };
  private readonly listeners: {
    [K in keyof SessionEventMap]: Set<SessionEventMap[K]>;
  } = {
    stateChange: new Set(),
    trackLimitReached: new Set(),
  };

  /** Returns the current state by reference. Callers must not mutate it or its arrays. */
  getState(): SessionState {
    return this.state;
  }

  dispatch(event: SessionEvent): void {
    const nextState = this.transition(this.state, event);
    if (nextState === null) return;
    this.state = nextState;

    // Limit listeners see the committed state and may dispatch again synchronously.
    // Keep this transition's snapshot for its own stateChange notification.
    if (event.type === "TRACK_LIMIT_REACHED") {
      const { sessionId, trackKind, reason } = event;
      const notification = { sessionId, trackKind, reason };
      for (const listener of this.listeners.trackLimitReached) listener(notification);
    }
    for (const listener of this.listeners.stateChange) listener(nextState);
  }

  on<T extends keyof SessionEventMap>(
    event: T,
    listener: SessionEventMap[T],
  ): () => void {
    const listeners = this.listeners[event];
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  private transition(
    current: SessionState,
    event: SessionEvent,
  ): SessionState | null {
    switch (current.type) {
      case "idle":
        return this.fromIdle(event);
      case "acquiring":
        return this.fromAcquiring(event);
      case "cancelling":
        if (event.type === "CANCELLED") return { type: "idle" };
        if (event.type === "ERROR") return { type: "error", message: event.reason };
        return null;
      case "recording":
      case "degraded":
        return this.fromActiveSession(current, event);
      case "stopping":
        return this.fromStopping(current, event);
      case "error":
        return this.fromError(event);
    }
  }

  private fromIdle(event: SessionEvent): SessionState | null {
    if (event.type === "START") {
      return { type: "acquiring", requestedTracks: event.requestedTracks };
    }
    return null;
  }

  private fromAcquiring(event: SessionEvent): SessionState | null {
    if (event.type === "STOP") return { type: "cancelling" };
    if (event.type === "ACQUIRED") {
      return {
        type: "recording",
        sessionId: event.sessionId,
        activeTracks: event.tracks,
        startTime: Date.now(),
      };
    }
    if (event.type === "ERROR") {
      return {
        type: "error",
        message: event.reason,
        lastSessionId: undefined,
      };
    }
    return null;
  }

  private fromActiveSession(
    current: ActiveSession,
    event: SessionEvent,
  ): SessionState | null {
    switch (event.type) {
      case "TRACK_LIMIT_REACHED":
        // Limit notifications may arrive late or more than once.
        if (
          event.sessionId !== current.sessionId ||
          !current.activeTracks.includes(event.trackKind)
        ) {
          return null;
        }
        return this.loseTrack(current, event.trackKind);
      case "TRACK_LOST":
        // Trust each local capture report, including repeated losses.
        return this.loseTrack(current, event.track);
      case "ALL_TRACKS_LOST":
        return current.type === "degraded"
          ? { type: "stopping", sessionId: current.sessionId }
          : null;
      case "ERROR":
      case "STOP":
        // Even after a capture error, finalize audio already recorded.
        return { type: "stopping", sessionId: current.sessionId };
      default:
        return null;
    }
  }

  private loseTrack(current: ActiveSession, track: TrackKind): SessionState {
    const activeTracks = current.activeTracks.filter((kind) => kind !== track);
    if (activeTracks.length === 0) {
      return { type: "stopping", sessionId: current.sessionId };
    }
    const previousLosses = current.type === "degraded" ? current.lostTracks : [];
    return {
      type: "degraded",
      sessionId: current.sessionId,
      activeTracks,
      lostTracks: [...previousLosses, track],
      startTime: current.startTime,
    };
  }

  private fromStopping(
    current: Extract<SessionState, { type: "stopping" }>,
    event: SessionEvent,
  ): SessionState | null {
    if (event.type === "FINALIZED") {
      return { type: "idle" };
    }
    if (event.type === "ERROR") {
      return {
        type: "error",
        message: event.reason,
        lastSessionId: current.sessionId,
      };
    }
    return null;
  }

  private fromError(event: SessionEvent): SessionState | null {
    if (event.type === "DISMISS") {
      return { type: "idle" };
    }
    if (event.type === "START") {
      return { type: "acquiring", requestedTracks: event.requestedTracks };
    }
    return null;
  }
}
