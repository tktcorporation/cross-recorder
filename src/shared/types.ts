export type DictationResult = {
  token: string;
  recordingId: string;
  status: "inserted" | "paste-sent" | "copy" | "error";
  text: string;
  raw?: string;
  reason?: string;
  /** Whether an attempted automatic clipboard copy succeeded. */
  copiedToClipboard?: boolean;
};

export type GlobeGesture = "down" | "up" | "toggle" | "lock" | "reset";

export type DesktopControls = {
  globeEnabled?: boolean;
  globeAvailable?: boolean;
  holdAccelerator?: string;
  handsFreeAccelerator?: string;
  /** True only when this process owns the registration. */
  shortcutEnabled: boolean;
  /** False if the OS refused registration. The user can retry. */
  shortcutAvailable: boolean;
  accelerator: string;
  meetingShortcutEnabled?: boolean;
  meetingShortcutAvailable?: boolean;
  meetingAccelerator?: string;
  pasteLastShortcutEnabled?: boolean;
  pasteLastShortcutAvailable?: boolean;
  pasteLastAccelerator?: string;
};

export type NativeMicrophone = { label: string | null; deviceId?: string };

export type AudioDevice = {
  deviceId: string;
  label: string;
  kind: "audioinput" | "audiooutput";
  isDefault: boolean;
};

export type RecordingState = "idle" | "recording" | "stopping";

export type RecordingConfig = {
  sampleRate: number;
  channels: number;
  bitDepth: number;
  micEnabled: boolean;
  systemAudioEnabled: boolean;
  micDeviceId: string | null;
};

export type TrackKind = "mic" | "system";

export type RecordingTrackLimit = {
  sessionId: string;
  trackKind: TrackKind;
  reason: "wav-size-limit";
};

/** 複数トラックをミックスしたダウンロード用の音声形式。 */
export type ExportFormat = "mp3";

/** Local file identity stored to resume only the verified transaction after a crash. */
export type AudioFileIdentity = {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
};

export type TrackInfo = {
  trackKind: TrackKind;
  fileName: string;
  filePath: string;
  channels: number;
  fileSizeBytes: number;
};

/** All offsets are relative to the beginning of the original audio. */
export type MeetingNotes = {
  startedAtMs: number;
  notes: Array<{ atMs: number; text: string }>;
};

export type TranscriptSegment = { atMs: number; text: string };

export type MeetingRepairPlan = {
  rate: number;
  channels: number;
  frames: number;
  gaps: Array<{ startFrame: number; endFrame: number; textOffset: number; segmentIndex: number }>;
};

export type TranscriptRepair = { plan: MeetingRepairPlan; language: string; source: AudioFileIdentity };

export type RecordingMetadata = {
  /** Never auto-insert speech or discard WAV files from a partial recording. */
  incompleteAudio?: true;
  /** Absent on earlier recordings; those are not enrolled in storage maintenance. */
  audioStorage?: "wav" | "compact" | "expiring" | "expired";
  /** Persisted before starting recognition; failed or interrupted attempts protect the audio. */
  pendingTranscripts?: Partial<Record<TrackKind, true>>;
  /** Saved positions for retrying gaps in meetings and microphone dictation. */
  meetingRepairs?: Partial<Record<TrackKind, TranscriptRepair>>;
  lastTranscriptAt?: string;
  /** Exact formatted output shown after dictation, not regenerated from the current dictionary. */
  formattedDictation?: string;
  /** Kept until the original dictation result is saved or explicitly ends without formatted text. */
  formattedDictationPending?: true;
  micRetranscribed?: true;
  audioCompaction?: Partial<Record<TrackKind, { source: AudioFileIdentity; compact: AudioFileIdentity }>>;
  meeting?: MeetingNotes;
  id: string;
  fileName: string;
  filePath: string;
  tracks: TrackInfo[];
  createdAt: string;
  durationMs: number;
  fileSizeBytes: number;
  config: RecordingConfig;
  /** 最新の文字起こし結果（旧バージョンとの互換用） */
  transcription?: TranscriptionResult;
  /** トラックごとの最後に成功した文字起こし */
  transcriptSegments?: Partial<Record<TrackKind, TranscriptSegment[]>>;
  transcripts?: Partial<Record<TrackKind, string>>;
};

export type RecordingStatus = {
  state: RecordingState;
  elapsedMs: number;
  fileSizeBytes: number;
};

export type TranscriptionStatus = "none" | "transcribing" | "done" | "error";

/**
 * 文字起こし結果。録音ディレクトリ内の .txt ファイルに永続化される。
 *
 * 背景: 録音後にユーザーが任意のタイミングで OpenAI Whisper API を呼び出し、
 * 音声をテキスト化する。結果は RecordingMetadata に紐づけて管理する。
 */
export type TranscriptionResult = {
  segments?: TranscriptSegment[];
  /** Live Library events carry the same microphone gap positions as saved history. */
  micRepair?: TranscriptRepair;
  /** The Library saved text with gaps. Never deliver it as completed dictation. */
  incomplete?: true;
  status: TranscriptionStatus;
  /** 文字起こしされたテキスト（status === "done" のとき存在） */
  text?: string;
  /** エラーメッセージ（status === "error" のとき存在） */
  error?: string;
  /** 文字起こし対象のトラック種別 */
  trackKind?: TrackKind;
};

/**
 * 文字起こし API の設定。
 * OpenAI Whisper API 互換のエンドポイントを使用する。
 */
export type TranscriptionConfig = {
  /** API キー（OpenAI or 互換サービス） */
  apiKey: string;
  /** API エンドポイント URL（デフォルト: OpenAI） */
  apiBaseUrl: string;
  /** Whisper モデル名 */
  model: string;
  /** 文字起こしの言語（ISO 639-1 コード、空文字で自動検出） */
  language: string;
  /**
   * macOS のネイティブ音声認識を使用するか。
   * true の場合、macOS で Speech.framework が利用可能ならネイティブを優先する。
   * SpeechTranscriber を選んだ音声入力では、再試行も端末内に限る。
   */
  useNative: boolean;
  /** Opt in to SpeechTranscriber for on-device dictation. Meetings keep their own recognizer. */
  speechTranscriber?: boolean;
  /** Allow on-device macOS dictation to use temporary terms from the focused window. */
  windowTerms?: boolean;
};

export type SpeechTranscriberStatus = "ready" | "download" | "downloading" | "unsupported" | "error";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "up-to-date"
  | "downloading"
  | "ready"
  | "applying"
  | "error";
