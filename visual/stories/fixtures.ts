import { DEFAULT_MEETING, DEFAULT_RECORDING } from "@shared/shortcuts.js";
import type { FloatingState } from "@shared/floating.js";
import type { DesktopControls, DictationResult, RecordingMetadata } from "@shared/types.js";
import type { DictationFeedbackResult } from "../../src/mainview/stores/dictationStore";

export const fixedTime = "2026-01-20T12:00:00Z";

export const desktop = {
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

export const incompleteResult = {
  ...dictation, status: "error", text: "", reason: "incomplete",
} satisfies DictationResult;

export const librarySavedResult = {
  ...dictation, status: "library-saved", text: "",
} satisfies DictationFeedbackResult;

const opening = "The next rehearsal starts at ten.";
const gap = "[00:12–00:21 Unrecognized]";
const closing = "Please bring the revised script.";
const partialText = [opening, gap, closing].join(" ");
export const partialRecording = {
  ...recording,
  transcripts: { mic: partialText },
  transcriptSegments: { mic: [
    { atMs: 0, text: opening }, { atMs: 12_000, text: gap }, { atMs: 21_000, text: closing },
  ] },
  meetingRepairs: { mic: {
    language: "en",
    source: { dev: 1, ino: 2, size: recording.fileSizeBytes, mtimeMs: 1, ctimeMs: 1 },
    plan: { rate: 48_000, channels: 1, frames: 42 * 48_000, gaps: [
      { startFrame: 12 * 48_000, endFrame: 21 * 48_000, textOffset: opening.length + 1, segmentIndex: 1 },
    ] },
  } },
  transcription: { status: "done", trackKind: "mic", text: partialText, incomplete: true },
} satisfies RecordingMetadata;

export const shortDictation = {
  ...recording,
  durationMs: 8_000,
  formattedDictation: recording.transcripts.mic,
} satisfies RecordingMetadata;

const rehearsalNotes = [
  "Please send the revised rehearsal plan to the whole cast before lunch.",
  "We’ll start with the opening scene in the main hall. The side entrance will be locked until ten, so leave the prop cases by the loading dock.",
  "Once everyone has checked in, give the lighting crew five minutes to test the new cues before we bring the musicians on stage.",
  "For the second scene, move the bench closer to the window. We lost sight of the actor in the back row during the last run.",
  "After the break, try the transition again with just the piano. Mark the pause in the score so the conductor can see it.",
  "The stage manager will call the final cue from the balcony. Keep the aisle clear until the curtain has come down.",
  "Before leaving, return the spare scripts to the desk and make a note of any changes we need to print tomorrow.",
].join("\n\n");

export const longDictation = {
  ...recording,
  formattedDictation: rehearsalNotes,
  transcripts: { mic: rehearsalNotes },
} satisfies RecordingMetadata;

export const meeting = {
  ...recording,
  id: "sample-sound-check",
  fileName: "Sound check",
  filePath: "/fixture/sound-check",
  createdAt: "2026-01-20T09:30:00Z",
  config: { ...recording.config, systemAudioEnabled: true },
  tracks: [
    { ...recording.tracks[0]!, filePath: "/fixture/sound-check/mic.wav" },
    { trackKind: "system", fileName: "system.wav", filePath: "/fixture/sound-check/system.wav", channels: 1, fileSizeBytes: 4_032_044 },
  ],
  fileSizeBytes: 8_064_088,
  meeting: {
    startedAtMs: 0,
    notes: [
      { atMs: 3_000, text: "Sound check in the main hall" },
      { atMs: 21_000, text: "Reserve two extra microphones for the choir." },
    ],
  },
  transcripts: {
    mic: "Can we borrow the two spare microphones for tomorrow?",
    system: "Yes, I’ll leave them at the sound desk after tonight’s show.",
  },
} satisfies RecordingMetadata;
