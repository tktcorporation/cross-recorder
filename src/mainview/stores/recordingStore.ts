import { create } from "zustand";
import { transcriptTexts } from "@shared/transcripts.js";
import type {
  AudioDevice,
  RecordingMetadata,
  RecordingState,
  TrackKind,
  TranscriptionResult,
} from "@shared/types.js";
import type { SessionState } from "../audio/types.js";
import {
  loadAudioPreferences, MIC_UNAVAILABLE_ERROR, reconcileSelectedMic, saveAudioPreferences, type AudioPreferences,
} from "../lib/audioPreferences.js";

export const NO_SOURCES_ERROR = "Turn on Microphone or System audio to start recording.";
export const PICKER_REQUIRED_ERROR = "Start from the recorder to choose which system audio to share.";

type RecordingStore = AudioPreferences & {
  // State
  sessionState: SessionState;
  devices: AudioDevice[];
  recordings: RecordingMetadata[];
  elapsedMs: number;
  fileSizeBytes: number;
  currentSessionId: string | null;
  playingRecordingId: string | null;
  micAnalyser: AnalyserNode | null;
  systemAnalyser: AnalyserNode | null;
  recordingError: string | null;
  recordingLimitTracks: TrackKind[];
  nativeSystemAudioAvailable: boolean;
  nativeSystemLevel: number;
  nativeSystemReceiveState: "gap" | "receiving" | null;
  platform: string;

  // Actions
  setSessionState: (state: SessionState) => void;
  setSelectedMicId: (id: string | null) => void;
  setMicEnabled: (enabled: boolean) => void;
  setSystemAudioEnabled: (enabled: boolean) => void;
  setDevices: (devices: AudioDevice[]) => void;
  setRecordings: (recordings: RecordingMetadata[]) => void;
  addRecording: (recording: RecordingMetadata) => void;
  transcribe: (
    id: string,
    trackKind: TrackKind,
    request: (params: { recordingId: string; trackKind: TrackKind }) => Promise<TranscriptionResult>,
  ) => Promise<void>;
  finishTranscription: (id: string, result: TranscriptionResult) => void;
  removeRecording: (id: string) => void;
  updateStatus: (elapsedMs: number, fileSizeBytes: number) => void;
  setCurrentSessionId: (id: string | null) => void;
  setPlayingRecordingId: (id: string | null) => void;
  setMicAnalyser: (analyser: AnalyserNode | null) => void;
  setSystemAnalyser: (analyser: AnalyserNode | null) => void;
  setRecordingError: (error: string | null) => void;
  addRecordingLimitTrack: (track: TrackKind) => void;
  clearRecordingLimits: () => void;
  setNativeSystemAudioAvailable: (available: boolean) => void;
  setNativeSystemLevel: (level: number) => void;
  setNativeSystemReceiveState: (status: "gap" | "receiving" | null) => void;
  setPlatform: (platform: string) => void;
  reset: () => void;
};

const initialState = {
  sessionState: { type: "idle" } as SessionState,
  ...loadAudioPreferences(),
  devices: [],
  recordings: [],
  elapsedMs: 0,
  fileSizeBytes: 0,
  currentSessionId: null,
  playingRecordingId: null,
  micAnalyser: null as AnalyserNode | null,
  systemAnalyser: null as AnalyserNode | null,
  recordingError: null as string | null,
  recordingLimitTracks: [] as TrackKind[],
  nativeSystemAudioAvailable: false,
  nativeSystemLevel: 0,
  nativeSystemReceiveState: null as "gap" | "receiving" | null,
  platform: "",
};

/** Derive the legacy RecordingState from a SessionState */
export function selectRecordingState(state: SessionState): RecordingState {
  switch (state.type) {
    case "idle":
    case "error":
      return "idle";
    case "acquiring":
    case "recording":
    case "degraded":
      return "recording";
    case "cancelling":
    case "stopping":
      return "stopping";
  }
}

export const useRecordingStore = create<RecordingStore>((set, get) => ({
  ...initialState,

  setSessionState: (state) => set({ sessionState: state }),
  setSelectedMicId: (id) => set((state) => ({
    ...reconcileSelectedMic(state.devices, id, state.devices.find((d) => d.deviceId === id)?.label ?? null),
    recordingError: state.recordingError === MIC_UNAVAILABLE_ERROR ? null : state.recordingError,
  })),
  setMicEnabled: (enabled) => set((s) => ({
    micEnabled: enabled,
    recordingError: enabled && s.recordingError === NO_SOURCES_ERROR ? null : s.recordingError,
  })),
  setSystemAudioEnabled: (enabled) => set((s) => ({
    systemAudioEnabled: enabled,
    recordingError: s.recordingError === NO_SOURCES_ERROR || s.recordingError === PICKER_REQUIRED_ERROR
      ? null : s.recordingError,
  })),
  setDevices: (list) => set((state) => {
    const devices = list.filter((d) => d.kind === "audioinput" && d.deviceId);
    const mic = reconcileSelectedMic(devices, state.selectedMicId, state.selectedMicLabel);
    const recovered = state.recordingError === MIC_UNAVAILABLE_ERROR &&
      devices.some((d) => d.deviceId === mic.selectedMicId);
    return { devices, ...mic, recordingError: recovered ? null : state.recordingError };
  }),
  setRecordings: (recordings) => set({ recordings }),
  addRecording: (recording) =>
    set((s) => ({ recordings: [recording, ...s.recordings] })),
  transcribe: async (id, trackKind, request) => {
    const recording = get().recordings.find((r) => r.id === id);
    if (!recording?.tracks?.some((t) => t.trackKind === trackKind) ||
        recording.transcription?.status === "transcribing") return;

    // Publish before the RPC. A reopened card must see the same pending job.
    const pending: TranscriptionResult = { status: "transcribing", trackKind };
    set((s) => ({
      recordings: s.recordings.map((r) => r.id === id
        ? { ...r, transcripts: transcriptTexts(r), transcription: pending }
        : r),
    }));
    const response = await request({ recordingId: id, trackKind }).catch(
      (error): TranscriptionResult => ({ status: "error", trackKind, error: String(error) }),
    );
    // A final event may have arrived before this acknowledgement, or another
    // request may already own the same track after a retry.
    if (get().recordings.find((r) => r.id === id)?.transcription === pending) {
      get().finishTranscription(id, response);
    }
  },
  finishTranscription: (id, result) => {
    if (result.status !== "done" && result.status !== "error") return;
    const pending = get().recordings.find((r) => r.id === id)?.transcription;
    if (pending?.status !== "transcribing" ||
        (result.trackKind && pending.trackKind !== result.trackKind)) return;
    const transcription = { ...result, trackKind: result.trackKind ?? pending.trackKind };
    set((s) => ({
      recordings: s.recordings.map((r) => {
        if (r.id !== id) return r;
        const transcripts = transcription.status === "done" && transcription.trackKind
          ? { ...r.transcripts, [transcription.trackKind]: transcription.text ?? "" }
          : r.transcripts;
        return { ...r, transcription, transcripts };
      }),
    }));
  },
  removeRecording: (id) =>
    set((s) => ({ recordings: s.recordings.filter((r) => r.id !== id) })),
  updateStatus: (elapsedMs, fileSizeBytes) =>
    set({ elapsedMs, fileSizeBytes }),
  setCurrentSessionId: (id) => set({ currentSessionId: id }),
  setPlayingRecordingId: (id) => set({ playingRecordingId: id }),
  setMicAnalyser: (analyser) => set({ micAnalyser: analyser }),
  setSystemAnalyser: (analyser) => set({ systemAnalyser: analyser }),
  setRecordingError: (error) => set({ recordingError: error }),
  addRecordingLimitTrack: (track) => set((s) => ({
    recordingLimitTracks: s.recordingLimitTracks.includes(track)
      ? s.recordingLimitTracks
      : [...s.recordingLimitTracks, track],
  })),
  clearRecordingLimits: () => set({ recordingLimitTracks: [] }),
  setNativeSystemAudioAvailable: (available) =>
    set({ nativeSystemAudioAvailable: available }),
  setNativeSystemLevel: (level) => set({ nativeSystemLevel: level }),
  setNativeSystemReceiveState: (status) => set({ nativeSystemReceiveState: status }),
  setPlatform: (platform) => set({ platform }),
  reset: () => set(initialState),
}));

useRecordingStore.subscribe((state, previous) => {
  if (state.selectedMicId !== previous.selectedMicId ||
      state.selectedMicLabel !== previous.selectedMicLabel ||
      state.micEnabled !== previous.micEnabled ||
      state.systemAudioEnabled !== previous.systemAudioEnabled) {
    saveAudioPreferences(state);
  }
});
