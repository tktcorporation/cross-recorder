import { Cause, Effect, Option, Schedule } from "effect";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  APP_DATA_DIR,
  DEFAULT_WHISPER_API_BASE_URL,
  DEFAULT_WHISPER_MODEL,
  TRANSCRIPTION_CONFIG_FILE,
} from "../../shared/constants.js";
import {
  FileReadError,
  FileWriteError,
  TranscriptionError,
} from "../../shared/errors.js";
import type {
  RecordingMetadata,
  TrackKind,
  TranscriptionConfig,
  TranscriptionResult,
  TranscriptSegment,
} from "../../shared/types.js";
import { hasPartialMic, transcriptTexts } from "../../shared/transcripts.js";
import { localSpeechLocale } from "../../shared/fileTranscription.js";
import { fileIdentity, sameIdentity } from "./AudioStorage.js";
import type { DictationTerms } from "./DictationService.js";
import * as NativeTranscription from "./NativeTranscription.js";
import * as RecordingManager from "./RecordingManager.js";

import { hasSpeechContent, transcribeDictationWav, type MeetingSpeechCache } from "./SpeechChunks.js";

export type TranscriptionOptions = {
  /** A fresh, interrupted dictation may only use the on-device helper. */
  recoverInterruptedDictation?: true;
  /** Allow Whisper API when the Mac helper is missing. On-device dictation always stays local. */
  allowNativeFallback?: boolean;
  /** The job's own settings, not a later selection while recognition is in flight. */
  onLanguage?: (language: string) => void;
  terms?: Pick<DictationTerms, "get" | "matches">;
  takePreview?: (id: string, kind: TrackKind, language: string, context?: NativeTranscription.DictationContext) => MeetingSpeechCache | undefined;
};

const configPath = path.join(
  os.homedir(),
  APP_DATA_DIR,
  TRANSCRIPTION_CONFIG_FILE,
);

const defaultConfig: TranscriptionConfig = {
  apiKey: "",
  apiBaseUrl: DEFAULT_WHISPER_API_BASE_URL,
  model: DEFAULT_WHISPER_MODEL,
  language: "ja",
  useNative: true,
  windowTerms: false,
};

// A default for a missing field must never count as consent. Only the switch
// crosses the settings boundary, including for old or malformed config files.
function speechSettings(saved: Partial<TranscriptionConfig>): TranscriptionConfig {
  const { apiKey, apiBaseUrl, model, language, useNative } = { ...defaultConfig, ...saved };
  const explicit = typeof saved.useNative === "boolean" && typeof saved.language === "string";
  return {
    apiKey, apiBaseUrl, model, language, useNative,
    windowTerms: explicit && saved.windowTerms === true,
    ...(explicit && saved.speechTranscriber === true ? { speechTranscriber: true } : {}),
  };
}

/**
 * 文字起こし設定を読み込む。
 * 未設定の場合はデフォルト値（ネイティブ優先、API キー空）を返す。
 */
export function loadConfig() {
  return Effect.try({
    try: () => {
      if (!fs.existsSync(configPath)) {
        return defaultConfig;
      }
      const raw = fs.readFileSync(configPath, "utf-8");
      const saved = JSON.parse(raw) as Partial<TranscriptionConfig> | null;
      return speechSettings(saved ?? {});
    },
    catch: (error) =>
      new FileReadError({ path: configPath, reason: String(error) }),
  });
}

/**
 * 文字起こし設定を保存する。
 */
export function saveConfig(config: TranscriptionConfig) {
  return Effect.tryPromise({
    try: async () => {
      const dir = path.dirname(configPath);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(configPath, JSON.stringify(speechSettings(config), null, 2));
    },
    catch: (error) =>
      new FileWriteError({ path: configPath, reason: String(error) }),
  });
}

// Serialize jobs per recording to avoid competing metadata updates and
// duplicate paid uploads when a user clicks twice.
type Subscriber = (result: TranscriptionResult) => void;
const active = new Map<string, {
  progress: TranscriptionResult;
  subscribers: Set<Subscriber>;
}>();

export function isTranscribing(recordingId?: string) {
  return recordingId === undefined ? active.size > 0 : active.has(recordingId);
}

export function startTranscription(
  recordingId: string,
  trackKind: TrackKind,
  notify: Subscriber,
  options: TranscriptionOptions = {},
): TranscriptionResult {
  const current = active.get(recordingId);
  if (current) {
    if (current.progress.trackKind !== trackKind) {
      return { status: "error", trackKind, error: "Another track is being transcribed. Try again when it finishes." };
    }
    // Cancelling dictation releases its target, but recognition keeps running.
    // A library request now owns its own completion notification.
    current.subscribers.add(notify);
    return current.progress;
  }

  const progress: TranscriptionResult = { status: "transcribing", trackKind };
  const subscribers = new Set([notify]);
  active.set(recordingId, { progress, subscribers });

  function publish(result: TranscriptionResult) {
    // A disconnected renderer must not interrupt persistence or leave a lock.
    for (const subscriber of subscribers) {
      const delivery = Effect.runSyncExit(Effect.sync(() => subscriber(result)));
      if (delivery._tag === "Failure") {
        console.error("[Transcription] Status delivery failed", delivery.cause);
      }
    }
  }

  publish(progress);
  const task = Effect.gen(function* () {
    const recordings = yield* RecordingManager.getRecordings();
    const recording = recordings.find((item) => item.id === recordingId);
    if (!recording) {
      return yield* Effect.fail(new TranscriptionError({ reason: "Recording not found" }));
    }
    return yield* transcribe(recording, trackKind, options);
  });

  Effect.runCallback(task, {
    onExit: (exit) => {
      active.delete(recordingId);
      if (exit._tag === "Success") {
        publish(exit.value);
        return;
      }
      const failure = Cause.findErrorOption(exit.cause);
      const error = Option.isSome(failure)
        ? "reason" in failure.value ? failure.value.reason : "Recording not found"
        : Cause.pretty(exit.cause);
      publish({ status: "error", trackKind, error });
    },
  });
  return progress;
}

// A failed retry must not truncate the last readable transcript.
function replaceTranscript(destination: string, text: string) {
  const temporary = destination + "." + crypto.randomUUID() + ".tmp";
  const fd = fs.openSync(temporary, "wx", 0o600);
  let published = false;
  // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- synchronous cleanup inside Effect.try
  try {
    // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- close before replacing the destination
    try {
      fs.writeFileSync(fd, text, "utf8");
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, destination);
    published = true;
  } finally {
    if (!published) fs.rmSync(temporary, { force: true });
  }
}

// Retry only the history write, never recognition or transcript file replacement.
function updateHistory(id: string, patch: Partial<RecordingMetadata>, durable: boolean) {
  return RecordingManager.updateRecording(id, patch, durable).pipe(
    Effect.retry({
      times: 1,
      schedule: Schedule.spaced("100 millis"),
      while: (error) => error._tag === "FileWriteError",
    }),
  );
}

/**
 * 指定した録音の指定トラックを文字起こしする。
 *
 * 背景: 録音完了後にユーザーが手動で実行する。
 * macOS でネイティブが利用可能かつ useNative=true の場合は Speech.framework を使用し、
 * API への自動切り替えは呼び出し元が許可し、端末内限定の指定がない場合に限る。
 * 結果は録音ディレクトリ内の .txt ファイルに保存し、メタデータにも記録する。
 *
 * @param recording - 対象の録音メタデータ
 * @param trackKind - 文字起こし対象のトラック（"mic" or "system"）
 */
export function transcribe(
  recording: RecordingMetadata,
  trackKind: TrackKind,
  options: TranscriptionOptions = {},
) {
  return Effect.gen(function* () {
    if (recording.audioStorage === "expired" || recording.audioStorage === "expiring") {
      return yield* Effect.fail(new TranscriptionError({ reason: "Audio retention ended. The saved transcripts are still available." }));
    }
    const protectedAudio = Boolean(recording.audioStorage);
    const pendingTranscripts: RecordingMetadata["pendingTranscripts"] = { ...recording.pendingTranscripts, [trackKind]: true };
    // A fresh dictation already committed this marker when the WAV was saved.
    const premarked = trackKind === "mic" && recording.formattedDictationPending === true &&
      recording.pendingTranscripts?.mic === true && !recording.meeting && !recording.transcription && !recording.transcripts;
    if (protectedAudio && !premarked) {
      yield* updateHistory(recording.id, { pendingTranscripts }, true);
    }
    const config = yield* loadConfig();

    const track = recording.tracks.find((t) => t.trackKind === trackKind);
    if (!track) {
      return yield* Effect.fail(
        new TranscriptionError({
          reason: `Track "${trackKind}" not found in recording "${recording.id}".`,
        }),
      );
    }

    if (!fs.existsSync(track.filePath)) {
      return yield* Effect.fail(
        new TranscriptionError({
          reason: `Audio file not found: ${track.filePath}`,
        }),
      );
    }

    // Keep an explicit on-device choice local even if this settings file
    // moves to another computer or the app's helper goes missing.
    const dictation = !recording.meeting && trackKind === "mic" && recording.tracks.length === 1;
    const transcripts = transcriptTexts(recording);
    const previous = transcripts[trackKind];
    const saved = recording.meetingRepairs?.[trackKind];
    const speechTranscriber = dictation && config.useNative === true && config.speechTranscriber === true &&
      !options.recoverInterruptedDictation;
    // Repairing a partial dictation in Standard must also stay on the Mac.
    const savedPartial = dictation && hasPartialMic(recording);
    const replacingDictation = savedPartial || (dictation && Boolean(previous?.trim()));
    const requireAppHelper = speechTranscriber || (savedPartial && config.useNative === true);
    const wantsNative = config.useNative && process.platform === "darwin";
    const nativeReady = wantsNative && NativeTranscription.isAvailable(requireAppHelper);
    const apiReady = Boolean(config.apiKey);
    // Speech, gap markers, history and a subsequent manual retry must agree
    // on one locale even for a custom setting such as " ja-JP" or "es_MX".
    const localLocale = dictation && nativeReady ? localSpeechLocale(config.language) : undefined;
    const recoveryLocale = options.recoverInterruptedDictation && recording.incompleteAudio && localLocale;
    options.onLanguage?.(localLocale ?? config.language);
    // Settings can change while the saved row is loading. A fallback ban
    // alone does not cover an API that has just become the selected provider.
    if (options.recoverInterruptedDictation && (!recoveryLocale || !nativeReady || config.useNative !== true)) {
      return yield* Effect.fail(new TranscriptionError({
        reason: "On-device dictation recovery unavailable. Review the audio in Library.",
      }));
    }

    let text: string;
    let segments: TranscriptSegment[] | undefined;
    let incomplete = false;
    let repaired = false;
    const meetingRepairs = { ...recording.meetingRepairs };
    delete meetingRepairs[trackKind];

    if (nativeReady) {
      const language = localLocale ?? config.language;
      // macOS ネイティブ (Speech.framework) で文字起こし
      const identity = () => Effect.try({
        try: () => fileIdentity(track.filePath),
        catch: (error) => new FileReadError({ path: track.filePath, reason: String(error) }),
      });
      const recognize = recording.meeting ? NativeTranscription.transcribeMeeting
        : trackKind === "mic" ? NativeTranscription.transcribeDictation : undefined;
      const source = recognize ? yield* identity() : undefined;
      const conversion = recording.audioCompaction?.[trackKind];
      const turns = recording.transcriptSegments?.[trackKind];
      // Older entries may store the selected language instead of its locale.
      const sameLanguage = saved?.language === language || (localLocale && localSpeechLocale(saved?.language) === localLocale);
      // A validated WAV → M4A conversion may have run since the first attempt.
      const retry = saved && sameLanguage && previous && turns &&
        (sameIdentity(source, saved.source) ||
          (sameIdentity(source, conversion?.compact) && sameIdentity(saved.source, conversion?.source)))
        ? { text: previous, segments: turns, plan: saved.plan } : undefined;
      const recognition = yield* Effect.tryPromise({
        try: async () => {
          if (recoveryLocale) {
            // Read the finalized WAV from the beginning. Use --local-only
            // even on Macs where ordinary Speech requests can use a server.
            const local = await NativeTranscription.localFileRecognizer(recoveryLocale);
            return transcribeDictationWav(track.filePath, recoveryLocale, local);
          }
          if (replacingDictation) {
            const request = retry ?? (savedPartial ? "partial" : "complete");
            return NativeTranscription.transcribeDictation(track.filePath, language, undefined, request, { speechTranscriber });
          }
          const getTerms = premarked && !retry && !recording.incompleteAudio && options.terms?.matches(recording.id, config)
            ? options.terms.get : undefined;
          const context = speechTranscriber || getTerms ? { speechTranscriber, getTerms } : undefined;
          const preview = context
            ? options.takePreview?.(recording.id, trackKind, language, context)
            : options.takePreview?.(recording.id, trackKind, language);
          if (context) {
            return NativeTranscription.transcribeDictation(track.filePath, language, preview, retry, context);
          }
          return recognize
            ? recognize(track.filePath, language, preview, retry)
            : {
                text: await NativeTranscription.transcribe(track.filePath, language, preview),
                incomplete: false,
                segments: undefined,
              };
        },
        catch: (error) =>
          new TranscriptionError({ reason: String(error) }),
      });
      text = recognition.text;
      incomplete = recognition.incomplete;
      // A complete dictation needs only the text. Keep timings for gap repair.
      segments = recording.meeting || incomplete ? recognition.segments : undefined;
      repaired = Boolean(retry && "repaired" in recognition && recognition.repaired === true);
      if (source && !sameIdentity(source, yield* identity())) {
        return yield* Effect.fail(new TranscriptionError({
          reason: "音声ファイルが変更されました。再試行してください。",
        }));
      }
      if (source && incomplete && "plan" in recognition && recognition.plan) {
        meetingRepairs[trackKind] = { source, language, plan: recognition.plan };
      }
    } else if (requireAppHelper || (wantsNative && options.allowNativeFallback === false)) {
      return yield* Effect.fail(new TranscriptionError({
        reason: "Macの音声認識を利用できません。アプリを再インストールするか、設定でWhisper APIを選択してください。音声は送信していません。",
      }));
    } else if (apiReady) {
      // OpenAI Whisper API で文字起こし
      // ネイティブ希望だがバイナリ未ビルドの場合もここにフォールバックする
      const response = yield* Effect.tryPromise({
        try: () => callWhisperApi(config, track.filePath, Boolean(recording.meeting)),
        catch: (error) =>
          new TranscriptionError({ reason: String(error) }),
      });
      text = response.text;
      segments = response.segments;
    } else {
      // ネイティブもAPIも利用不可 — 両方の解決策を案内する
      const hints: string[] = [];
      if (wantsNative) {
        hints.push(
          "Native mode is enabled but the binary could not be prepared. Ensure Xcode Command Line Tools are installed (`xcode-select --install`), or run `pnpm build:native` manually.",
        );
      }
      hints.push(
        "Alternatively, set your OpenAI API key in settings to use the Whisper API.",
      );
      return yield* Effect.fail(
        new TranscriptionError({ reason: hints.join(" ") }),
      );
    }

    // A successful request can still return no text. Preserve the previous
    // transcript and keep the audio marked for retry in that case.
    if (!text.trim() || (replacingDictation && !hasSpeechContent(text))) {
      return yield* Effect.fail(new TranscriptionError({
        reason: "No transcript returned. Retry in Library.",
      }));
    }

    // 結果を .txt ファイルに保存
    const txtFileName = `${trackKind}-transcription.txt`;
    const txtPath = path.join(recording.filePath, txtFileName);
    let textAlreadySaved = false;
    // File replacement precedes the history write. A missing or stale history
    // row cannot tell us whether the last dictation was partial or edited.
    const protectTranscript = dictation || Boolean(saved);
    if (incomplete || protectTranscript) {
      const onDisk = yield* Effect.try({
        try: () => {
          const stat = fs.lstatSync(txtPath, { throwIfNoEntry: false });
          if (!stat) return undefined;
          if (!stat.isFile()) throw new Error("Not a regular transcript file");
          return fs.readFileSync(txtPath, "utf8");
        },
        catch: (error) => new FileReadError({ path: txtPath, reason: String(error) }),
      });
      textAlreadySaved = onDisk === text;
      if (protectTranscript && !textAlreadySaved && onDisk !== undefined && onDisk !== previous) {
        return yield* Effect.fail(new TranscriptionError({
          reason: `履歴と内容が異なるため、以前の ${txtFileName} を上書きしませんでした。別名に変更してから再試行してください。`,
        }));
      }
      if (incomplete && !repaired && (previous?.trim() || (!textAlreadySaved && onDisk?.trim()))) {
        return yield* Effect.fail(new TranscriptionError({
          reason: "一部の区間を認識できなかったため、以前の文字起こしを残しました。音声を確認して再試行してください。",
        }));
      }
    }
    if (!textAlreadySaved) {
      yield* Effect.try({
        try: () => replaceTranscript(txtPath, text),
        catch: (error) =>
          new FileWriteError({ path: txtPath, reason: String(error) }),
      });
    }

    const result: TranscriptionResult = {
      status: "done",
      ...(incomplete ? { incomplete: true } : {}),
      text,
      trackKind,
    };

    // メタデータを更新
    // A displayed transcript with gaps still needs its audio for a retry.
    if (!incomplete) delete pendingTranscripts[trackKind];
    const transcriptSegments = { ...recording.transcriptSegments };
    if (segments) transcriptSegments[trackKind] = segments;
    else delete transcriptSegments[trackKind];
    yield* updateHistory(recording.id, {
      transcription: result,
      transcriptSegments: Object.keys(transcriptSegments).length ? transcriptSegments : undefined,
      meetingRepairs: Object.keys(meetingRepairs).length ? meetingRepairs : undefined,
      transcripts: { ...transcripts, [trackKind]: text },
      ...(protectedAudio ? {
        pendingTranscripts,
        lastTranscriptAt: new Date().toISOString(),
        ...(trackKind === "mic" && recording.formattedDictation ? { micRetranscribed: true as const } : {}),
      } : {}),
    }, protectedAudio);

    if (!recording.meeting && trackKind === "mic" && segments && meetingRepairs.mic) {
      return { ...result, segments, micRepair: meetingRepairs.mic };
    }
    return segments ? { ...result, segments } : result;
  });
}

/**
 * OpenAI Whisper API (互換) を呼び出して音声ファイルをテキストに変換する。
 *
 * multipart/form-data で WAV ファイルを送信する。
 * Bun のネイティブ Fetch API と File API を使用。
 */
async function callWhisperApi(
  config: TranscriptionConfig,
  audioFilePath: string,
  meeting: boolean,
): Promise<{ text: string; segments?: TranscriptSegment[] }> {
  const file = Bun.file(audioFilePath, { type: path.extname(audioFilePath) === ".m4a" ? "audio/mp4" : "audio/wav" });
  const formData = new FormData();
  formData.append("file", file, path.basename(audioFilePath));
  formData.append("model", config.model);
  if (config.language) {
    formData.append("language", config.language);
  }
  const timed = meeting && config.model === "whisper-1";
  formData.append("response_format", timed ? "verbose_json" : "text");

  const url = `${config.apiBaseUrl.replace(/\/+$/, "")}/audio/transcriptions`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: formData,
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      `Whisper API error (${response.status}): ${errorBody}`,
    );
  }

  const raw = (await response.text()).trim();
  if (!timed || !raw.startsWith("{")) return { text: raw };
  const body = JSON.parse(raw) as { text?: string; segments?: { start: number; text: string }[] };
  if (typeof body.text !== "string") throw new Error("Missing Whisper transcript.");
  const text = body.text.trim();
  if (!Array.isArray(body.segments) || !body.segments.length || !body.segments.every(
    part => Number.isFinite(part?.start) && part.start >= 0 && typeof part.text === "string",
  )) return { text };
  // A compatible endpoint may omit words from its segments. Never lose the original.
  const compact = (value: string) => value.replace(/\s/g, "");
  if (compact(body.segments.map(part => part.text).join("")) !== compact(text)) return { text };
  return { text, segments: body.segments.map(part => ({
    atMs: Math.round(part.start * 1000), text: part.text,
  })) };
}
