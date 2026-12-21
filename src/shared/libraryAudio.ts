import type { TrackKind } from "./types.js";

export type PlaybackInfo = {
  tracks: { trackKind: TrackKind; channels: number; rate: number; frames: number; peaks?: number[] }[];
  failed: TrackKind[];
};

export const PLAYBACK_SECONDS = 2;
