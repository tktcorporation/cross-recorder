import type { RecordingTrackLimit, TrackKind } from "@shared/types.js";

// ── Session State (Discriminated Union) ──

export type SessionState =
  | { type: "idle" }
  | { type: "cancelling" }
  | { type: "acquiring"; requestedTracks: TrackKind[] }
  | {
      type: "recording";
      sessionId: string;
      activeTracks: TrackKind[];
      startTime: number;
    }
  | {
      type: "degraded";
      sessionId: string;
      activeTracks: TrackKind[];
      // Loss history includes accepted limits and local reports, which may repeat.
      lostTracks: TrackKind[];
      startTime: number;
    }
  | { type: "stopping"; sessionId: string }
  | { type: "error"; message: string; lastSessionId?: string };

// Inputs to RecordingSession.dispatch

export type SessionEvent =
  | { type: "START"; requestedTracks: TrackKind[] }
  // The session accepts the capture layer’s track list without validating it.
  | { type: "ACQUIRED"; sessionId: string; tracks: TrackKind[] }
  | { type: "TRACK_LOST"; track: TrackKind }
  | ({ type: "TRACK_LIMIT_REACHED" } & RecordingTrackLimit)
  // Only a degraded session accepts this signal to stop recording.
  | { type: "ALL_TRACKS_LOST" }
  | { type: "STOP" }
  | { type: "CANCELLED" }
  | { type: "FINALIZED" }
  | { type: "ERROR"; reason: string }
  | { type: "DISMISS" };

// Notifications from RecordingSession.on. An ERROR input can lead to stopping or error.

export type SessionEventMap = {
  stateChange: (state: SessionState) => void;
  trackLimitReached: (notification: RecordingTrackLimit) => void;
};
