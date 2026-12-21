import { DEFAULT_MEETING, DEFAULT_RECORDING } from "@shared/shortcuts.js";
import type { FloatingState } from "@shared/floating.js";
import type { DesktopControls, DictationResult, RecordingMetadata } from "@shared/types.js";

export const fixedTime = "2026-01-20T12:00:00Z";

export const desktop = {
  compact: false,
  accelerator: DEFAULT_RECORDING,
  meetingAccelerator: DEFAULT_MEETING,
  shortcutAvailable: false,
  shortcutEnabled: false,
} satisfies DesktopControls;

export const overlay = {
  phase: "recording",
  mode: "recorder",
  elapsedMs: 42_000,
  level: 0.6,
  revision: 1,
  canStart: true,
  noteCount: 0,
  mic: true,
  system: false,
} satisfies FloatingState;

export const recording = {
  id: "sample-rehearsal",
  fileName: "Sample rehearsal",
  filePath: "/fixture/rehearsal",
  createdAt: "2026-01-20T10:00:00Z",
  durationMs: 42_000,
  fileSizeBytes: 4_032_044,
  audioStorage: "wav",
  config: {
    sampleRate: 48_000,
    channels: 1,
    bitDepth: 16,
    micEnabled: true,
    systemAudioEnabled: false,
    micDeviceId: null,
  },
  tracks: [{
    trackKind: "mic",
    fileName: "mic.wav",
    filePath: "/fixture/rehearsal/mic.wav",
    channels: 1,
    fileSizeBytes: 4_032_044,
  }],
  transcripts: { mic: "The next rehearsal will start at ten." },
} satisfies RecordingMetadata;

export const expiredRecording = {
  ...recording,
  id: "sample-expired",
  fileName: "Sample planning notes",
  filePath: "/fixture/expired",
  createdAt: "2026-01-19T10:00:00Z",
  fileSizeBytes: 0,
  audioStorage: "expired",
  tracks: [],
  transcripts: { mic: "Bring the sample agenda to the next meeting." },
} satisfies RecordingMetadata;

export const dictation = {
  token: "sample-dictation",
  recordingId: recording.id,
  text: "The next rehearsal will start at ten.",
} satisfies Omit<DictationResult, "status">;
