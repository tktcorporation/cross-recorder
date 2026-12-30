import type { PlaybackInfo } from "./libraryAudio.js";
import type { DictationCue } from "./dictationCue.js";
import type { DictationPreferences, FillerModelStatus } from "./dictationPreferences.js";
import type { FileTranscriptionCommand, FileTranscriptionState } from "./fileTranscription.js";
import type { FloatingUpdate } from "./floating.js";
import type { DictationAccessKind, PermissionKind, PermissionReport } from "./permissions.js";
import type { ShortcutTarget } from "./shortcuts.js";
import type { RPCSchema } from "electrobun/main";
import type {
  AudioDevice,
  DesktopControls,
  DictationResult,
  ExportFormat,
  GlobeGesture,
  MeetingNotes,
  NativeMicrophone,
  RecordingConfig,
  RecordingMetadata,
  RecordingState,
  RecordingTrackLimit,
  SpeechTranscriberStatus,
  TrackKind,
  TranscriptionConfig,
  TranscriptionResult,
  UpdateStatus,
} from "./types.js";

/** The renderer retains device IDs, mapping a choice only for this revision. */
export type ResidentInputs = {
  revision: string;
  profile: "voice" | "meeting";
  microphones: string[];
  selected: number;
  editable: boolean;
};

export type CrossRecorderRPC = {
  bun: RPCSchema<{
    requests: {
      copyDictationText: {
        params: { text: string };
        response: { success: boolean };
      };
      beginDictation: {
        params: { nativeMic?: boolean; shortcutToken?: string };
        response: { token: string };
      };
      getFillerModelStatus: {
        params: NonNullable<DictationPreferences["fillerModel"]>;
        response: FillerModelStatus;
      };
      finishDictation: {
        params: { token: string; recordingId: string; preferences?: DictationPreferences };
        response: { success: boolean };
      };
      discardDictation: {
        params: { token: string };
        response: { success: boolean };
      };
      getDesktopControls: {
        params: Record<string, never>;
        response: DesktopControls;
      };
      setShortcutKey: {
        params: { target: ShortcutTarget; accelerator: string };
        response: DesktopControls;
      };
      setGlobeShortcut: {
        params: { enabled: boolean; holdAccelerator?: string; handsFreeAccelerator?: string };
        response: DesktopControls;
      };
      setGlobalShortcut: {
        params: { enabled: boolean };
        response: DesktopControls;
      };
      setMeetingShortcut: {
        params: { enabled: boolean };
        response: DesktopControls;
      };
      setPasteLastShortcut: {
        params: { enabled: boolean };
        response: DesktopControls;
      };
      revealRunningApp: {
        params: Record<string, never>;
        response: { success: boolean };
      };
      requestAccessibilityAccess: {
        params: Record<string, never>;
        response: { success: boolean };
      };
      requestDictationAccess: {
        params: { kind: DictationAccessKind };
        /** Only getPermissionStatus confirms a grant. */
        response: { success: boolean };
      };
      getPermissionStatus: {
        params: Record<string, never>;
        response: PermissionReport;
      };
      getFileTranscription: {
        params: Record<string, never>;
        response: FileTranscriptionState;
      };
      fileTranscription: {
        params: FileTranscriptionCommand;
        response: FileTranscriptionState;
      };
      openPermissionSettings: {
        params: { kind: PermissionKind };
        response: { success: boolean };
      };
      getPlatform: {
        params: Record<string, never>;
        response: {
          platform: string;
          nativeSystemAudioAvailable: boolean;
          nativeMicAvailable?: boolean;
        };
      };
      listMicrophones: {
        params: Record<string, never>;
        response: AudioDevice[];
      };
      checkSystemAudioPermission: {
        params: Record<string, never>;
        response: {
          ok: boolean;
          reason?: string;
          /** プラットフォーム固有の対処法ガイダンス（バックエンドが提供） */
          hint?: string;
        };
      };
      startRecordingSession: {
        params: {
          dictationToken?: string;
          meeting?: boolean;
          sessionId: string;
          config: RecordingConfig;
          tracks: Array<{ trackKind: TrackKind; channels: number }>;
          nativeSystemAudio?: boolean;
          nativeMic?: NativeMicrophone;
        };
        response: { success: boolean; filePath: string };
      };
      saveRecordingChunk: {
        params: {
          sessionId: string;
          trackKind: TrackKind;
          chunkIndex: number;
          pcmData: string;
        };
        response: { success: boolean; chunkSizeBytes: number };
      };
      finalizeRecording: {
        params: {
          sessionId: string;
          config: RecordingConfig;
          totalChunks: Record<TrackKind, number>;
          incompleteAudio?: true;
          /** The hold shortcut's key-up caused this stop. The host owns its timestamp. */
          holdReleased?: true;
          /** Elapsed time from an accepted Mac dictation stop to this RPC. */
          dictationDrainMs?: number;
          /** Only an explicit dictation stop may request on-device recovery in Library. */
          recoverInterruptedDictation?: true;
          meeting?: MeetingNotes;
        };
        response: RecordingMetadata;
      };
      cancelRecording: {
        params: { sessionId: string };
        response: { success: boolean };
      };
      getRecordings: {
        params: Record<string, never>;
        response: RecordingMetadata[];
      };
      deleteRecording: {
        params: { recordingId: string };
        response: { success: boolean };
      };
      openFileLocation: {
        params: { filePath: string };
        response: void;
      };
      openPlayback: {
        params: { recordingId: string };
        response: { id: string };
      };
      playbackStatus: {
        params: { id: string };
        response: PlaybackInfo | null;
      };
      /** Up to two seconds of interleaved PCM16LE, base64 encoded. */
      readPlayback: {
        params: { id: string; trackKind: TrackKind; startFrame: number };
        response: { data: string };
      };
      closePlayback: {
        params: { id: string };
        response: void;
      };
      startMp3: {
        params: { recordingId: string };
        response: { id: string };
      };
      mp3Status: {
        params: { id: string };
        response: { filePath: string } | null;
      };
      getPlaybackData: {
        params: { filePath: string };
        response: { data: string; mimeType: string };
      };
      /**
       * ミックスダウン済みの MP3 (base64) を ~/Downloads に書き出す。
       * 複数トラックの結合・エンコードはフロントエンド (Web Audio + lamejs) で行う。
       */
      saveMeetingMinutes: {
        params: { id: string };
        response: { success: boolean; filePath: string };
      };
      exportRecording: {
        params: { fileName: string; format: ExportFormat; data: string };
        response: { filePath: string };
      };
      checkForUpdate: {
        params: Record<string, never>;
        response: {
          version: string;
          updateAvailable: boolean;
          error: string;
        };
      };
      downloadUpdate: {
        params: Record<string, never>;
        response: { success: boolean; error: string };
      };
      applyUpdate: {
        params: Record<string, never>;
        response: { success: boolean; error: string };
      };
      getAppVersion: {
        params: Record<string, never>;
        response: { version: string; channel: string };
      };
      /**
       * 指定した録音の指定トラックを文字起こしする。
       * OpenAI Whisper API (互換) を使用し、結果をメタデータとファイルに保存する。
       */
      transcribeRecording: {
        params: { recordingId: string; trackKind: TrackKind };
        response: TranscriptionResult;
      };
      getSpeechTranscriberStatus: {
        params: { language: string };
        response: SpeechTranscriberStatus;
      };
      installSpeechTranscriber: {
        params: { language: string };
        response: SpeechTranscriberStatus;
      };
      getTranscriptionConfig: {
        params: Record<string, never>;
        response: TranscriptionConfig & {
          /** macOS ネイティブ文字起こしがこのプラットフォームで利用可能か */
          nativeAvailable: boolean;
        };
      };
      setTranscriptionConfig: {
        params: TranscriptionConfig;
        response: { success: boolean };
      };
    };
    messages: {
      quitApp: Record<string, never>;
      keepRecordingAudioAvailable: { recordingId: string };
      floatingState: FloatingUpdate;
      residentInputs: ResidentInputs;
      dictationCue: { cue: DictationCue };
      prepareOllamaFillers: { token: string; sessionId: string };
      logFromRenderer: { level: string; message: string };
    };
  }>;
  webview: RPCSchema<{
    requests: {
      chooseResidentMicrophone: {
        params: { revision: string; profile: ResidentInputs["profile"]; index: number };
        response: null;
      };
    };
    messages: {
      showRecorder: Record<string, never>;
      refreshResidentMicrophones: Record<string, never>;
      residentLanguageChanged: { language: string };
      showHistory: Record<string, never>;
      fileTranscriptionStatus: FileTranscriptionState;
      dictationResult: DictationResult;
      promoteMeeting: Record<string, never>;
      toggleRecording: { globe?: GlobeGesture; shortcutToken?: string };
      recordingStatus: {
        state: RecordingState;
        elapsedMs: number;
        fileSizeBytes: number;
      };
      deviceListChanged: { devices: AudioDevice[] };
      updateStatus: {
        status: UpdateStatus;
        message: string;
        progress?: number;
      };
      nativeMicLevel: { sessionId: string; level: number };
      nativeMicReceiveState: { sessionId: string; status: "gap" | "receiving" };
      nativeMicError: { sessionId: string; reason: string };
      nativeSystemAudioLevel: {
        sessionId: string;
        level: number;
      };
      nativeSystemAudioError: {
        sessionId: string;
        reason: string;
      };
      nativeSystemAudioReceiveState: {
        sessionId: string;
        status: "gap" | "receiving";
      };
      recordingTrackLimitReached: RecordingTrackLimit;
      /** 文字起こしの進捗・完了をフロントエンドに通知する */
      recordingStorageUpdated: Pick<RecordingMetadata, "id" | "audioStorage" | "tracks" | "fileSizeBytes">;
      transcriptionStatus: {
        recordingId: string;
        result: TranscriptionResult;
      };
    };
  }>;
};
