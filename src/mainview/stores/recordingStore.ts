import { create } from "zustand";
import type { FileTranscriptionState } from "@shared/fileTranscription.js";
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
  loadAudioProfiles, MIC_UNAVAILABLE_ERROR, reconcileSelectedMic, saveAudioProfiles, type AudioPreferences,
} from "../lib/audioPreferences.js";

export const DICTATION_MIC_ERROR = "Turn on the Voice microphone to dictate.";
export const SHORTCUT_MIC_ERROR = "For shortcut recording, choose Default or a uniquely named microphone.";
export const MENU_MIC_ERROR = "Couldn’t confirm the menu microphone. Choose it again or retry with the saved input.";
export const NO_SOURCES_ERROR = "Turn on Microphone or System audio to start recording.";
export const PICKER_REQUIRED_ERROR = "Start from the recorder to choose which system audio to share.";

const sourceErrors = [NO_SOURCES_ERROR, PICKER_REQUIRED_ERROR, MIC_UNAVAILABLE_ERROR, DICTATION_MIC_ERROR, SHORTCUT_MIC_ERROR, MENU_MIC_ERROR];

// Focus, devicechange and the status menu all publish to the same list.
// Only a successful, newer scan can supersede a device snapshot.
let deviceScan = 0;
let publishedScan = 0;
export const beginDeviceScan = () => ++deviceScan;

type AudioMode = "voice" | "meeting";

export type LibraryRecording = RecordingMetadata & {
  transcriptionErrors?: Partial<Record<TrackKind, string>>;
  /** The saved microphone text can outlive a pending or failed retry. */
  micIncomplete?: boolean;
  /** A manual attempt supersedes dictation feedback even if the first attempt failed. */
  micRetryStarted?: true;
};

export function hasPartialMic(recording: LibraryRecording) {
  if (recording.meeting) return false;
  // A retry can repair recognition gaps but cannot restore missing PCM.
  if (recording.incompleteAudio && recording.tracks?.length === 1 &&
      recording.tracks[0]?.trackKind === "mic" && transcriptTexts(recording).mic?.trim()) return true;
  return recording.micIncomplete ?? (recording.transcription?.incomplete === true || Boolean(recording.meetingRepairs?.mic));
}

type StorageUpdate = Pick<RecordingMetadata, "id" | "audioStorage" | "tracks" | "fileSizeBytes">;
const pendingStorage = new Map<string, StorageUpdate>();
// The host may finish on-device recovery before the save reply creates its Library row.
let earlyMicResult: { id: string; result: TranscriptionResult } | undefined;

function applyPendingStorage<T extends RecordingMetadata>(recording: T): T {
  const pending = pendingStorage.get(recording.id);
  if (!pending) return recording;
  pendingStorage.delete(recording.id);
  return { ...recording, ...pending };
}

type TranscribeRequest = (params: {
  recordingId: string; trackKind: TrackKind;
}) => Promise<TranscriptionResult>;

type RecordingStore = AudioPreferences & {
  // The active profile is exposed as flat fields to capture and UI consumers.
  audioMode: AudioMode;
  inactiveAudio: AudioPreferences;
  pendingMicChoice: Promise<boolean> | null;
  failedMicChoices: Partial<Record<AudioMode, boolean>>;
  sessionState: SessionState;
  devices: AudioDevice[];
  recordings: LibraryRecording[];
  fileTranscription: FileTranscriptionState;
  elapsedMs: number;
  fileSizeBytes: number;
  currentSessionId: string | null;
  playingRecordingId: string | null;
  micAnalyser: AnalyserNode | null;
  systemAnalyser: AnalyserNode | null;
  recordingError: string | null;
  recordingLimitTracks: TrackKind[];
  nativeMicAvailable: boolean;
  nativeMicLevel: number;
  nativeMicReceiveState: "gap" | "receiving" | null;
  nativeMicInterrupted: boolean;
  nativeSystemAudioAvailable: boolean;
  nativeSystemLevel: number;
  nativeSystemReceiveState: "gap" | "receiving" | null;
  platform: string;

  // Actions
  setAudioMode: (mode: AudioMode, reason: "select" | "cleanup") => void;
  setNativeMicAvailable: (available: boolean) => void;
  setNativeMicLevel: (level: number) => void;
  setNativeMicReceiveState: (status: "gap" | "receiving" | null) => void;
  setSessionState: (state: SessionState) => void;
  setSelectedMicId: (id: string | null) => void;
  setMicEnabled: (enabled: boolean) => void;
  setSystemAudioEnabled: (enabled: boolean) => void;
  setDevices: (devices: AudioDevice[], scan?: number) => void;
  setRecordings: (recordings: RecordingMetadata[]) => void;
  setFileTranscription: (next: FileTranscriptionState) => void;
  addRecording: (recording: RecordingMetadata) => void;
  updateRecordingStorage: (update: StorageUpdate) => void;
  transcribe: (
    id: string,
    selection: TrackKind | "all",
    request: TranscribeRequest,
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

function activeAudio({
  selectedMicId, selectedMicLabel, micEnabled, systemAudioEnabled,
}: AudioPreferences): AudioPreferences {
  return { selectedMicId, selectedMicLabel, micEnabled, systemAudioEnabled };
}

const profiles = loadAudioProfiles();
const initialState = {
  sessionState: { type: "idle" } as SessionState,
  ...profiles.voice,
  audioMode: "voice" as const,
  inactiveAudio: profiles.meeting,
  pendingMicChoice: null,
  failedMicChoices: {},
  nativeMicAvailable: false,
  nativeMicLevel: 0,
  nativeMicReceiveState: null,
  nativeMicInterrupted: false,
  devices: [],
  recordings: [],
  fileTranscription: { phase: "idle", revision: -1 } satisfies FileTranscriptionState,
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

export function fileTranscriptionBusy({ phase }: FileTranscriptionState) {
  return phase === "choosing" || phase === "working";
}

/** Busy jobs visible to the recorder. Dictation can still be inserting after these have finished. */
export function recordingBusy({ sessionState, recordings, fileTranscription }: RecordingStore) {
  return selectRecordingState(sessionState) !== "idle" || fileTranscriptionBusy(fileTranscription) ||
    recordings.some((item) => item.transcription?.status === "transcribing");
}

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

// Continue from terminal RPC events, not receipt of the initial acknowledgement.
// This queue lives outside the player so collapsing or changing cards is safe.
const queued = new Map<string, { remaining: TrackKind[]; request: TranscribeRequest }>();

async function transcribeTrack(id: string, trackKind: TrackKind, request: TranscribeRequest) {
  const { setState: set, getState: get } = useRecordingStore;
  // Publish before the RPC. A reopened card must see the same pending job.
  const pending: TranscriptionResult = { status: "transcribing", trackKind };
  set((s) => ({
    recordings: s.recordings.map((r) => r.id === id
      ? {
        ...r, transcripts: transcriptTexts(r), transcription: pending, micIncomplete: hasPartialMic(r),
        ...(trackKind === "mic" && r.transcription?.trackKind === "mic" ? { micRetryStarted: true as const } : {}),
        transcriptionErrors: { ...r.transcriptionErrors, [trackKind]: undefined },
      }
      : r),
  }));
  let response: TranscriptionResult;
  try {
    response = await request({ recordingId: id, trackKind });
  } catch (error) {
    response = { status: "error", trackKind, error: String(error) };
  }
  // A final event may have arrived before this acknowledgement, or another
  // request may already own the same track after a retry.
  if (get().recordings.find((r) => r.id === id)?.transcription === pending) {
    get().finishTranscription(id, response);
  }
}

export const useRecordingStore = create<RecordingStore>((set, get) => ({
  ...initialState,

  setAudioMode: (audioMode, reason) => set((state) => state.audioMode === audioMode ? state : {
    audioMode,
    pendingMicChoice: null,
    ...state.inactiveAudio,
    inactiveAudio: activeAudio(state),
    // A failed meeting must still explain why it stopped after returning to Voice.
    recordingError: reason === "select" && state.recordingError && sourceErrors.includes(state.recordingError)
      ? null : state.recordingError,
  }),
  setNativeMicAvailable: (nativeMicAvailable) => set(nativeMicAvailable
    ? { nativeMicAvailable } : { nativeMicAvailable, pendingMicChoice: null }),
  setNativeMicLevel: (nativeMicLevel) => set({ nativeMicLevel }),
  setNativeMicReceiveState: (status) => set((state) => ({
    nativeMicReceiveState: status,
    nativeMicLevel: status === "receiving" ? state.nativeMicLevel : 0,
    // Resuming the stream cannot restore missing speech from earlier in the session.
    nativeMicInterrupted: status === "gap" || (status === "receiving" && state.nativeMicInterrupted),
  })),
  setSessionState: (state) => {
    if (state.type !== "stopping") earlyMicResult = undefined;
    set({ sessionState: state });
  },
  setSelectedMicId: (id) => set((state) => ({
    pendingMicChoice: null,
    failedMicChoices: { ...state.failedMicChoices, [state.audioMode]: false },
    ...reconcileSelectedMic(state.devices, id, state.devices.find((d) => d.deviceId === id)?.label ?? null),
    recordingError: state.recordingError === MIC_UNAVAILABLE_ERROR || state.recordingError === SHORTCUT_MIC_ERROR ||
      state.recordingError === MENU_MIC_ERROR
      ? null : state.recordingError,
  })),
  setMicEnabled: (enabled) => set((s) => ({
    micEnabled: enabled,
    recordingError: enabled && (s.recordingError === NO_SOURCES_ERROR || s.recordingError === DICTATION_MIC_ERROR)
      ? null : s.recordingError,
  })),
  setSystemAudioEnabled: (enabled) => set((s) => s.audioMode === "voice" ? s : ({
    systemAudioEnabled: enabled,
    recordingError: s.recordingError === NO_SOURCES_ERROR || s.recordingError === PICKER_REQUIRED_ERROR
      ? null : s.recordingError,
  })),
  setDevices: (list, scan = beginDeviceScan()) => set((state) => {
    if (scan <= publishedScan) return state;
    publishedScan = scan;
    const devices = list.filter((d) => d.kind === "audioinput" && d.deviceId);
    const mic = reconcileSelectedMic(devices, state.selectedMicId, state.selectedMicLabel);
    // A duplicate name can appear and disappear while the other mode is inactive.
    const other = state.inactiveAudio;
    const otherMic = reconcileSelectedMic(devices, other.selectedMicId, other.selectedMicLabel);
    const inactiveAudio = otherMic.selectedMicId === other.selectedMicId &&
      otherMic.selectedMicLabel === other.selectedMicLabel
      ? other : { ...other, ...otherMic };
    const recovered = state.recordingError === MIC_UNAVAILABLE_ERROR &&
      devices.some((d) => d.deviceId === mic.selectedMicId);
    return { devices, ...mic, inactiveAudio, recordingError: recovered ? null : state.recordingError };
  }),
  setRecordings: (recordings) => set({ recordings: recordings.map(applyPendingStorage) }),
  // A snapshot or command response can arrive after a newer native event.
  setFileTranscription: (next) => set((state) =>
    next.revision > state.fileTranscription.revision ? { fileTranscription: next } : state),
  addRecording: (recording) => {
    // A Library snapshot can also beat the reply with the already saved text.
    if (recording.transcription?.status === "transcribing" &&
        get().recordings.some(r => r.id === recording.id && r.transcription?.status === "done")) return;
    set((s) => ({ recordings: [applyPendingStorage(recording), ...s.recordings.filter(r => r.id !== recording.id)] }));
    if (earlyMicResult?.id === recording.id && recording.incompleteAudio) {
      const { id, result } = earlyMicResult;
      earlyMicResult = undefined;
      get().finishTranscription(id, result);
    }
  },
  updateRecordingStorage: (update) => {
    if (get().recordings.some(({ id }) => id === update.id)) {
      set((s) => ({ recordings: s.recordings.map((item) => item.id === update.id ? { ...item, ...update } : item) }));
    } else {
      // Storage completion can arrive before finalize or the initial library load.
      pendingStorage.set(update.id, update);
      if (pendingStorage.size > 100) {
        const oldest = pendingStorage.keys().next().value;
        if (oldest) pendingStorage.delete(oldest);
      }
    }
  },
  transcribe: async (id, selection, request) => {
    const recording = get().recordings.find((r) => r.id === id);
    if (!recording || recording.audioStorage === "expiring" || recording.audioStorage === "expired" ||
        recording.transcription?.status === "transcribing" || queued.has(id)) return;

    const tracks = (recording.tracks ?? []).map(({ trackKind }) => trackKind);
    if (selection !== "all") {
      if (tracks.includes(selection)) await transcribeTrack(id, selection, request);
      return;
    }

    const texts = transcriptTexts(recording);
    const missing = tracks.filter((trackKind) => texts[trackKind] === undefined);
    const [first, ...remaining] = missing.length ? missing : tracks;
    if (!first) return;
    if (remaining.length) queued.set(id, { remaining, request });
    await transcribeTrack(id, first, request);
  },
  finishTranscription: (id, result) => {
    if (result.status !== "done" && result.status !== "error") return;
    const { recordings, sessionState } = get();
    const pending = recordings.find((r) => r.id === id)?.transcription;
    if (!pending && result.trackKind === "mic" && sessionState.type === "stopping" && sessionState.sessionId === id) {
      earlyMicResult = { id, result };
      return;
    }
    if (pending?.status !== "transcribing" ||
        (result.trackKind && pending.trackKind !== result.trackKind)) return;
    const transcription = { ...result, trackKind: result.trackKind ?? pending.trackKind };
    set((s) => ({
      recordings: s.recordings.map((r) => {
        if (r.id !== id) return r;
        const transcripts = transcription.status === "done" && transcription.trackKind
          ? { ...r.transcripts, [transcription.trackKind]: transcription.text ?? "" }
          : r.transcripts;
        const transcriptSegments = transcription.status === "done" && transcription.trackKind && r.meeting
          ? { ...r.transcriptSegments, [transcription.trackKind]: transcription.segments }
          : r.transcriptSegments;
        const transcriptionErrors = transcription.status === "error" && transcription.trackKind
          ? { ...r.transcriptionErrors, [transcription.trackKind]: transcription.error || "Transcription failed. Try again." }
          : r.transcriptionErrors;
        const updated = { ...r, transcription, transcripts, transcriptSegments, transcriptionErrors };
        if (transcription.status === "done" && transcription.trackKind === "mic") {
          updated.micIncomplete = transcription.incomplete === true;
          if (!r.meeting && (r.meetingRepairs?.mic || transcription.micRepair)) {
            // Replace both positions together. A new result must never reuse stale offsets.
            updated.transcriptSegments = { ...r.transcriptSegments, mic: transcription.segments };
            updated.meetingRepairs = { ...r.meetingRepairs, mic: transcription.incomplete ? transcription.micRepair : undefined };
          }
          if (!transcription.incomplete && transcription.text?.trim() && r.transcripts?.mic !== undefined) {
            updated.micRetranscribed = true;
          }
        }
        return updated;
      }),
    }));
    const job = queued.get(id);
    const next = job?.remaining.shift();
    if (job && next && get().recordings.some((r) => r.id === id)) {
      if (!job.remaining.length) queued.delete(id);
      void transcribeTrack(id, next, job.request);
    } else {
      queued.delete(id);
    }
  },
  removeRecording: (id) => {
    queued.delete(id);
    set((s) => ({ recordings: s.recordings.filter((r) => r.id !== id) }));
  },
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
  reset: () => {
    publishedScan = beginDeviceScan();
    earlyMicResult = undefined;
    pendingStorage.clear();
    queued.clear();
    set(initialState);
  },
}));

useRecordingStore.subscribe((state, previous) => {
  if (state.audioMode !== previous.audioMode) return;
  if (state.inactiveAudio !== previous.inactiveAudio ||
      state.selectedMicId !== previous.selectedMicId ||
      state.selectedMicLabel !== previous.selectedMicLabel ||
      state.micEnabled !== previous.micEnabled ||
      state.systemAudioEnabled !== previous.systemAudioEnabled) {
    const active = activeAudio(state);
    saveAudioProfiles(state.audioMode === "voice"
      ? { voice: active, meeting: state.inactiveAudio }
      : { voice: state.inactiveAudio, meeting: active });
  }
});
