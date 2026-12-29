// src/bun/services/NativeTranscription.ts
//
// macOS の Speech.framework (SFSpeechRecognizer / SpeechTranscriber) を使用したネイティブ文字起こし。
// API キー不要・オフライン動作可能（macOS 13+ のオンデバイスモデル使用時）。
//
// NativeSystemAudioCapture と同じパターンで、Swift バイナリをサブプロセスとして起動し、
// stderr で JSON ステータス、stdout でテキスト結果を受け取る。
//
// 呼び出し元: TranscriptionService.transcribe()（macOS でネイティブが利用可能な場合）

import * as fs from "node:fs";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { dictationModelLocale } from "../../shared/fileTranscription.js";
import { COMPACT_AUDIO_EXT, decodeCompactAudio } from "./MacAudioCodec.js";
import { inspectPcmWave } from "./PcmWave.js";
import {
  NoSpeechError, SpeechSectionError, transcribeDictationWav, transcribeMeetingWav, transcribeWav,
  type SpeechResult, type MeetingSpeechCache, type MeetingRetry,
} from "./SpeechChunks.js";

/** ネイティブ文字起こしバイナリの名前 */
const BINARY_NAME = "transcribe-audio";
const windowTermsFlag = "--window-terms";
const stdinFlag = "--window-terms-stdin";
const fileLocaleFlag = "--strict-file-locale";
const speechTranscriberFlag = "--speech-transcriber";
// Leave time for a local retry within the live dictation delivery window.
const speechTranscriberTimeoutMs = 10_000;

/** Read at each recognizer launch so cancellation can revoke later chunks. */
export type WindowTerms = () => readonly string[] | undefined;

/** Shared by speculative and final recognition. Hints stay revocable until each launch. */
export type DictationContext = { speechTranscriber?: boolean; getTerms?: WindowTerms };

// Private input is only for the app's own helpers, including in development.
function appHelper(name: string): string {
  const dir = import.meta.dir ?? import.meta.dirname;
  return path.resolve(dir, path.basename(dir) === "services" ? "../../../build/native" : "../native", name);
}

// An older dictation target could inspect the focused field on an unknown
// flag. build-native.sh checks these selectors in each optimized binary.
function supportsFlag(helper: string, flag: string, signal?: AbortSignal): Promise<boolean> {
  return readFile(helper, { signal }).then((data) => data.includes(flag), () => false);
}

// Mirror the native helpers at both the probe and the recognition boundary.
// Three ASCII terms of at most 16 bytes fit in the helpers' 128-byte JSON limit.
const windowTermName = /^(?:[A-Z]{2,6}|[bcdfghjklmnpqrstvwxyz]{3,7}|(?=[A-Za-z]*[a-z])[A-Za-z]+[A-Z][A-Za-z]*|[A-Z][A-Za-z]+\.js)$/;
const structuredWindowTerms = new Set(["C++", "C#", "F#", "OAuth2", "IPv4", "IPv6", "k8s", "i18n", "a11y", "l10n"]);
const sensitiveWindowTerm = /pass(?:word|code|phrase)|secret|token|bearer|credential|(?:cookie|session)(?:id|value|key)|(?:^|[^a-z])(?:cookie|session)(?![a-z])|(?:api|access|private)[ -]?key|(?:public|ssh|client|auth|license|encryption|signing|service|user|account|customer)[ -]?key(?:id|value|file|name)?(?![a-z])|(?:access|verification|recovery|auth|login)[ -]?code(?![a-z])|(?:^|[^a-z])(?:key|id|otp|pwd|pin|jwt)(?![a-z])/i;
const identifierLabel = /(?:^|[^a-z])(?:key|id)(?:name|value|number|code)(?![a-z])|(?:user|account|client|customer|login)[ -]?id(?![a-z])|(?:^|[^a-z])id[a-z]+[0-9]/i;

function validWindowTerms(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 3 &&
    value.every((term) => typeof term === "string" && term.length <= 16 &&
      !sensitiveWindowTerm.test(term) && !identifierLabel.test(term) &&
      (windowTermName.test(term) || structuredWindowTerms.has(term))) &&
    new Set(value.map((term) => term.toLowerCase())).size === value.length;
}

/** Best-effort foreground title probe for an opted-in, live dictation. */
export async function captureWindowTerms(signal: AbortSignal): Promise<readonly string[]> {
  if (process.platform !== "darwin" || signal.aborted) return [];
  const helper = appHelper("dictation-target");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(400)]);
  if (!await supportsFlag(helper, windowTermsFlag, deadline) || deadline.aborted) return [];
  try {
    const proc = Bun.spawn([helper, windowTermsFlag], {
      stdin: "ignore", stdout: "pipe", stderr: "ignore",
      signal: deadline, killSignal: "SIGKILL", maxBuffer: 128,
    });
    const [code, output] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    if (code !== 0 || deadline.aborted || output.length > 128) return [];
    const terms: unknown = JSON.parse(output);
    return validWindowTerms(terms) ? terms : [];
  } catch {
    // Neither a subprocess error nor malformed JSON may expose a title.
    return [];
  }
}

type SpeechHelper = { binary: string; getTerms?: WindowTerms; local?: "speech-transcriber" | "legacy" };

// Read the app binary only once, even when live hints are enabled.
async function localDictationHelper(signal?: AbortSignal, getTerms?: WindowTerms): Promise<SpeechHelper | undefined> {
  if (process.platform !== "darwin" || signal?.aborted) return;
  const binary = appHelper(BINARY_NAME);
  const data = await readFile(binary, { signal }).catch(() => undefined);
  // SpeechTranscriber support alone says nothing about Standard's language
  // fallback. Require an explicit language check on every local retry.
  if (!data || signal?.aborted || !data.includes(fileLocaleFlag)) return;
  if (!data.includes(speechTranscriberFlag)) return { binary, local: "legacy" };
  return {
    binary, local: "speech-transcriber",
    getTerms: getTerms && data.includes(stdinFlag) ? getTerms : undefined,
  };
}

/** Use the same app-owned binary for model management and recognition. */
export async function speechTranscriberHelper(signal?: AbortSignal): Promise<string | undefined> {
  const helper = await localDictationHelper(signal);
  return helper?.local === "speech-transcriber" ? helper.binary : undefined;
}

async function speechHelper(allowBuild: boolean, context?: DictationContext, signal?: AbortSignal): Promise<SpeechHelper> {
  if (context?.speechTranscriber) {
    const helper = await localDictationHelper(signal, context.getTerms);
    signal?.throwIfAborted();
    if (!helper) throw new Error("On-device dictation unavailable");
    return helper;
  }
  if (context?.getTerms && process.platform === "darwin") {
    const binary = appHelper(BINARY_NAME);
    if (await supportsFlag(binary, stdinFlag, signal)) return { binary, getTerms: context.getTerms };
  }
  const binary = findBinaryPath(allowBuild);
  if (!binary) throw new Error("Native transcription binary not found");
  return { binary };
}

/** Swift ソースの相対パス（プロジェクトルートからの相対） */
const SWIFT_SOURCE_REL = path.join(
  "src",
  "native",
  "macos",
  "transcribe-audio.swift",
);

/**
 * ネイティブ文字起こしバイナリのパスを探す。
 * NativeSystemAudioCapture.findBinaryPath() と同じ探索戦略に加え、
 * macOS 開発環境ではバイナリが未ビルドなら Swift ソースから自動コンパイルする。
 *
 * 探索順序:
 *  1. 開発パス: build/native/transcribe-audio
 *  2. 本番パス: アプリバンドル内の native/transcribe-audio
 *  3. 自動ビルド: Swift ソースが存在すれば swiftc でコンパイル（macOS のみ）
 */
function findBinaryPath(allowBuild = true): string | null {
  // Development: project root / build / native
  const devPath = path.join(process.cwd(), "build", "native", BINARY_NAME);
  if (fs.existsSync(devPath)) return devPath;

  // Production: relative to the bun entry (inside app bundle).
  // import.meta.dir is Bun-specific and undefined outside a Bun runtime
  // (e.g. this file transformed by Vite for a test run); path.resolve()
  // throws on an undefined argument, so skip straight to the auto-build
  // fallback below rather than let that throw stand in for "binary not
  // found via this path".
  if (import.meta.dir) {
    const prodPath = path.resolve(
      import.meta.dir,
      "..",
      "native",
      BINARY_NAME,
    );
    if (fs.existsSync(prodPath)) return prodPath;
  }

  // Development auto-build: Swift ソースからオンデマンドでコンパイルする。
  // macOS 開発環境では swiftc が Xcode Command Line Tools で利用可能。
  // 初回のみ 2-3 秒かかるが、以降はビルド済みバイナリがキャッシュされる。
  return allowBuild ? tryBuildFromSource() : null;
}

/**
 * Swift ソースからバイナリをコンパイルする。
 * macOS + Swift ソースが存在する場合のみ実行。失敗時は null を返す。
 */
function tryBuildFromSource(): string | null {
  if (process.platform !== "darwin") return null;

  const srcPath = path.join(process.cwd(), SWIFT_SOURCE_REL);
  if (!fs.existsSync(srcPath)) return null;

  const outputDir = path.join(process.cwd(), "build", "native");
  const outputPath = path.join(outputDir, BINARY_NAME);

  fs.mkdirSync(outputDir, { recursive: true });

  console.log(
    "[NativeTranscription] Binary not found, auto-building from Swift source...",
  );

  const result = Bun.spawnSync(
    [
      "swiftc",
      "-O",
      "-o",
      outputPath,
      "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist",
      "-Xlinker", path.join(path.dirname(srcPath), "transcribe-info.plist"),
      "-framework",
      "Speech",
      "-framework",
      "AVFoundation",
      "-framework",
      "ApplicationServices",
      "-framework",
      "Foundation",
      srcPath,
    ],
    { stderr: "pipe" },
  );

  if (result.exitCode !== 0) {
    const stderr = new TextDecoder().decode(result.stderr);
    console.error("[NativeTranscription] Auto-build failed:", stderr);
    return null;
  }

  fs.chmodSync(outputPath, 0o755);
  console.log("[NativeTranscription] Auto-build succeeded:", outputPath);
  return outputPath;
}

/**
 * macOS ネイティブ文字起こしがこのプラットフォームで利用可能か。
 * 端末内限定の音声入力はアプリ同梱のヘルパーだけを使用する。
 * それ以外は開発時の自動ビルドも試す。
 */
export function isAvailable(requireAppHelper = false): boolean {
  return process.platform === "darwin" && (requireAppHelper ? fs.existsSync(appHelper(BINARY_NAME)) : findBinaryPath() !== null);
}

/**
 * ネイティブ文字起こしの権限チェック。
 * SFSpeechRecognizer の初回利用時はユーザーに許可を求める。
 */
export async function checkPermission(): Promise<{
  ok: boolean;
  reason?: string;
  hint?: string;
}> {
  const binaryPath = findBinaryPath();
  if (!binaryPath) {
    return { ok: false, reason: "Native transcription binary not found" };
  }

  const proc = Bun.spawn([binaryPath, "--check"], {
    stdout: "pipe",
    stderr: "pipe",
  });

  const decoder = new TextDecoder();
  let stderr = "";

  const stderrReader = (
    proc.stderr as ReadableStream<Uint8Array>
  ).getReader();
  try {
    for (;;) {
      const { value, done } = await stderrReader.read();
      if (done) break;
      stderr += decoder.decode(value, { stream: true });
    }
  } catch {
    /* stream closed */
  }

  await proc.exited;

  const lines = stderr.trim().split("\n");
  for (const line of lines.reverse()) {
    try {
      const msg = JSON.parse(line) as Record<string, unknown>;
      if (msg.check === "ok") return { ok: true };
      if (msg.check === "error") {
        return {
          ok: false,
          reason: String(msg.reason ?? "Unknown error"),
          hint: String(
            msg.hint ??
              "System Settings > Privacy & Security > Speech Recognition で権限を許可してください。",
          ),
        };
      }
    } catch {
      /* skip non-JSON */
    }
  }

  return {
    ok: false,
    reason: `Preflight check failed (exit code: ${proc.exitCode})`,
  };
}

/**
 * macOS ネイティブ音声認識で WAV ファイルを文字起こしする。
 *
 * @param audioFilePath 文字起こし対象の WAV ファイルパス
 * @param language BCP 47 言語コード (例: "ja-JP", "en-US")
 * @returns 文字起こしテキスト
 * @throws バイナリが見つからない・権限エラー・タイムアウト時にエラーをスロー
 */
export async function transcribe(
  audioFilePath: string,
  language: string,
  cached?: MeetingSpeechCache,
): Promise<string> {
  return transcribeAudio(audioFilePath, language, (file, locale, recognize) =>
    transcribeWav(file, locale, recognize, cached));
}

export async function transcribeDictation(
  audioFilePath: string,
  language: string,
  cached?: MeetingSpeechCache,
  retry?: MeetingRetry,
  context?: DictationContext & { savedPartial?: true },
) {
  // A partial transcript can outlive its timings. Keep a full pass on the
  // same local path as a gap repair, without live hints or cached speech.
  const repair = context?.savedPartial || retry !== undefined;
  const helper = repair && !context?.speechTranscriber
    ? await strictLocalStandard()
    : await speechHelper(true, repair ? { speechTranscriber: true } : context);
  return transcribeAudio(audioFilePath, language, (file, locale, recognize) =>
    transcribeDictationWav(file, locale, recognize, repair ? undefined : cached, retry), helper);
}

export async function transcribeMeeting(
  audioFilePath: string,
  language: string,
  cached?: MeetingSpeechCache,
  retry?: MeetingRetry,
) {
  return transcribeAudio(audioFilePath, language, (file, locale, recognize) =>
    transcribeMeetingWav(file, locale, recognize, cached, retry));
}

/** Preview a meeting or dictation without prompting or sending audio off the device. */
export async function pretranscribeMeetingPart(
  file: string, language: string, signal?: AbortSignal, context?: DictationContext,
): Promise<SpeechResult> {
  const helper = await speechHelper(false, context, signal);
  return recognizePart(helper, file, speechLocale(language, helper), "preview", signal);
}

export class FileSpeechError extends Error {
  constructor(readonly code: "recognition" | "access" | "language") {
    super(code);
  }
}

/** A saved recording must never reach a launch-directory helper or silently switch languages. */
async function strictLocalStandard(): Promise<SpeechHelper> {
  const binary = appHelper(BINARY_NAME);
  if (process.platform !== "darwin" || !await supportsFlag(binary, fileLocaleFlag)) {
    throw new FileSpeechError("recognition");
  }
  return { binary, local: "legacy" };
}

export async function localFileRecognizer(language: string) {
  const helper = await strictLocalStandard();
  return async (file: string) => {
    try {
      return await recognizeFile(helper, file, language, "file");
    } catch (error) {
      if (error instanceof NoSpeechError || error instanceof SpeechSectionError || error instanceof FileSpeechError) throw error;
      // Spawn and stream errors can include the private path.
      throw new FileSpeechError("recognition");
    }
  };
}

async function transcribeAudio<T>(
  audioFilePath: string,
  language: string,
  processWave: (wave: string, locale: string, recognize: (file: string) => Promise<SpeechResult>) => Promise<T>,
  selected?: SpeechHelper,
): Promise<T> {
  const helper = selected ?? await speechHelper(true);

  const bcp47Language = speechLocale(language, helper);

  const recognizeWave = (wave: string) => processWave(wave, bcp47Language, (file) =>
    recognizePart(helper, file, bcp47Language, "default"),
  );
  return path.extname(audioFilePath) === COMPACT_AUDIO_EXT
    ? decodeCompactAudio(audioFilePath, recognizeWave)
    : recognizeWave(audioFilePath);
}

function speechLocale(language: string, helper: SpeechHelper): string {
  if (!helper.local) return toBcp47(language);
  const locale = dictationModelLocale(language);
  if (!locale) throw new Error("On-device speech language unavailable");
  return locale;
}

class SpeechPermissionError extends Error {
  constructor() {
    super("Speech recognition permission is required. Check System Settings > Privacy & Security > Speech Recognition.");
  }
}

async function recognizePart(
  helper: SpeechHelper, file: string, language: string, mode: "default" | "preview", signal?: AbortSignal,
): Promise<SpeechResult> {
  if (!helper.local) return recognizeFile(helper, file, language, mode, signal);
  if (helper.local === "speech-transcriber") {
    const timeout = AbortSignal.timeout(speechTranscriberTimeoutMs);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const expires = Date.now() + speechTranscriberTimeoutMs;
    try {
      const result = await recognizeFile(helper, file, language, "speech-transcriber", deadline);
      // A reply on wake may beat an overdue timer. Never publish a late prefix.
      if (!deadline.aborted && Date.now() < expires) return result;
    } catch (error) {
      if (error instanceof SpeechPermissionError) throw error;
      // Unavailable model, timeout, or an unconfirmed result. Retry this exact
      // WAV once with Apple's original on-device recognizer.
    }
  }
  signal?.throwIfAborted();
  return recognizeFile(helper, file, language, "legacy-local", signal);
}

// SpeechChunks can accept legacy text-only results. The new helper always
// supplies file-relative word times, so a truncated list must never pass as one.
async function completeTiming(file: string, result: SpeechResult): Promise<boolean> {
  if (typeof result === "string" || !Array.isArray(result.words) || !result.words.length) return false;
  const { frames, rate } = await inspectPcmWave(file);
  const duration = frames / rate;
  let previousOffset = -1;
  let previousStart = 0;
  for (const word of result.words) {
    if (!Array.isArray(word) || word.length !== 3 || !word.every(Number.isFinite)) return false;
    const [offset, start, end] = word;
    if (!Number.isInteger(offset) || offset <= previousOffset || offset >= result.text.length ||
        (result.text.charCodeAt(offset) & 0xfc00) === 0xdc00 ||
        start < previousStart || start >= duration || end <= start || end > duration + 0.5) return false;
    previousOffset = offset;
    previousStart = start;
  }
  return result.words[0][1] === result.firstWord && result.words.at(-1)[2] === result.lastWordEnd;
}

async function recognizeFile(
  helper: SpeechHelper, file: string, language: string,
  mode: "default" | "preview" | "file" | "speech-transcriber" | "legacy-local", signal?: AbortSignal,
): Promise<SpeechResult> {
  signal?.throwIfAborted();
  const localOnly = mode !== "default";
  const localDictation = mode === "speech-transcriber" || mode === "legacy-local";
  const args = [helper.binary, localOnly ? `--local-only=${file}` : file, "--language", language];
  // The strict Standard protocol accepts only audio and language, never hints.
  const strictStandard = mode === "file" || mode === "legacy-local";
  if (strictStandard) args.push(fileLocaleFlag);
  if (mode === "speech-transcriber") args.push(speechTranscriberFlag);
  const terms = strictStandard ? undefined : helper.getTerms?.();
  const stdin = validWindowTerms(terms) ? Buffer.from(JSON.stringify(terms)) : undefined;
  if (stdin) args.push(stdinFlag);
  signal?.throwIfAborted();
  const proc = Bun.spawn(args, {
    stdin, stdout: "pipe", stderr: "pipe",
    ...(localOnly ? { signal, timeout: 30_000, killSignal: "SIGKILL" as const } : {}),
  });

  // Decode both streams independently and reject interrupted reads instead of
  // accepting a prefix as a complete transcription.
  const [, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  signal?.throwIfAborted();

  // stderr からエラーを確認。ネイティブバイナリは非 JSON の情報ログも
  // stderr に書きうるため、パース失敗行は無条件でスキップする。
  let result: SpeechResult = stdout.trim();
  let noSpeech: NoSpeechError | undefined;
  let taskFailure: SpeechSectionError | undefined;
  let completed = false;
  for (const rawLine of stderr.trim().split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (!msg || typeof msg !== "object") continue;
    const status = msg as Record<string, unknown>;
    if (localDictation) {
      if (status.reason === "speech-permission") throw new SpeechPermissionError();
      const failure = typeof status.error === "string" && status.status === undefined;
      const success = status.status === "completed" &&
        (mode === "speech-transcriber" ? status.engine === "speech-transcriber" : status.engine === undefined);
      const progress = status.status === "started" || success;
      if (completed || (status.onDevice !== undefined && status.onDevice !== true) ||
          !(failure || (progress && status.error === undefined && status.reason === undefined))) {
        throw new Error("Invalid on-device speech response");
      }
    }
    if (taskFailure && (status.error !== undefined || status.status === "completed")) {
      throw new Error("Native transcription failed");
    }
    if (typeof status.error === "string") {
      // 先行処理と録音後の認識では、端末内の認識だけが失敗したときに限り次の区間に進む。
      // Standard can be offline or lack the locale while SpeechTranscriber
      // can still recognize the next section. Other setup errors stay fatal.
      const fallbackUnavailable = mode === "legacy-local" && helper.local === "speech-transcriber" &&
        (status.reason === "language" || status.reason === "unavailable");
      const sectionFailed = status.reason === "recognition" && status.onDevice === true;
      if (mode !== "file" && !signal?.aborted && (sectionFailed || fallbackUnavailable) &&
          proc.exitCode === 1 && !completed && !noSpeech && stdout === "" && status.status === undefined) {
        taskFailure = new SpeechSectionError(stdin ? "Native transcription failed" : status.error);
        continue;
      }
      if (mode === "file") {
        if (status.reason === "speech-permission") throw new FileSpeechError("access");
        if (status.reason === "language") throw new FileSpeechError("language");
        if (status.onDevice !== true) throw new FileSpeechError("recognition");
        if (status.reason === "recognition" && proc.exitCode === 1 && !completed && !noSpeech && !stdout) {
          throw new SpeechSectionError();
        }
      }
      if (stdin && status.reason === "speech-permission") {
        throw new SpeechPermissionError();
      }
      if (status.reason !== "no-speech" || typeof status.onDevice !== "boolean" ||
          proc.exitCode !== 1 || stdout !== "" || noSpeech) {
        throw new Error(stdin || mode === "file" ? "Native transcription failed" : status.error);
      }
      // A later error or completion must still fail this request.
      noSpeech = new NoSpeechError(stdin || mode === "file" ? "No speech detected" : status.error, status.onDevice);
    }
    if (status.status === "completed") completed = true;
    if (status.status === "completed" && typeof status.firstWord === "number" &&
        typeof status.lastWordEnd === "number") {
      result = {
        text: stdout.trim(), firstWord: status.firstWord, lastWordEnd: status.lastWordEnd,
        words: status.words,
      };
    }
  }

  // The per-request deadline can kill the helper between writing text and reporting completion.
  if ((mode === "file" || mode === "legacy-local") && proc.signalCode === "SIGKILL") throw new SpeechSectionError();
  if (taskFailure) throw taskFailure;
  if (noSpeech && !completed) throw noSpeech;
  if (mode === "file" && (!completed || !stdout.trim())) throw new FileSpeechError("recognition");
  if (proc.exitCode !== 0) {
    throw new Error(
      `Native transcription failed (exit code: ${proc.exitCode})`,
    );
  }
  if (localDictation && (!completed || !stdout.trim() || proc.signalCode ||
      (mode === "speech-transcriber" && !await completeTiming(file, result)))) {
    throw new Error("Incomplete on-device speech response");
  }

  return result;
}

/**
 * ISO 639-1 言語コード (例: "ja") を BCP 47 ロケール (例: "ja-JP") に変換する。
 * SFSpeechRecognizer が BCP 47 形式を期待するため。
 * すでに BCP 47 形式の場合はそのまま返す。
 */
export function toBcp47(language: string): string {
  if (language.includes("-") || language.includes("_")) {
    return language;
  }
  // よく使われる言語コードの変換マップ
  const map: Record<string, string> = {
    ja: "ja-JP",
    en: "en-US",
    zh: "zh-CN",
    ko: "ko-KR",
    fr: "fr-FR",
    de: "de-DE",
    es: "es-ES",
    it: "it-IT",
    pt: "pt-BR",
    ru: "ru-RU",
  };
  return map[language] ?? `${language}-${language.toUpperCase()}`;
}
