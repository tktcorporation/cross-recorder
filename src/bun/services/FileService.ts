import { Effect } from "effect";
import * as fs from "node:fs";
import { copyFile, link, mkdir, open, unlink, type FileHandle } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  APP_DATA_DIR,
  DOWNLOADS_DIR,
  RECORDINGS_DIR,
  WAV_HEADER_SIZE,
} from "../../shared/constants.js";
import {
  FileWriteError,
  FileReadError,
  ShellCommandError,
} from "../../shared/errors.js";
import type {
  ExportFormat,
  RecordingConfig,
  RecordingMetadata,
  TrackKind,
  TrackInfo,
} from "../../shared/types.js";

type TrackState = {
  fd: number;
  filePath: string;
  bytesWritten: number;
  channels: number;
  sizeLimitReached: boolean;
};

type SessionState = {
  sessionDir: string;
  tracks: Map<TrackKind, TrackState>;
  config: RecordingConfig;
  lastHeaderCheckpointAt: number;
  maxDataSize: number;
};

export type WriteChunkResult = {
  success: true;
  chunkSizeBytes: number;
  /** True only for the write that first exhausts this track's WAV capacity. */
  limitReached: boolean;
};

const sessions = new Map<string, SessionState>();

export function hasActiveRecording(): boolean {
  return sessions.size > 0;
}

const recordingsDir = path.join(
  os.homedir(),
  APP_DATA_DIR,
  RECORDINGS_DIR,
);

/**
 * WAV の data チャンクサイズ・RIFF チャンクサイズは 32bit unsigned で書き込まれる
 * (writeWavHeader 参照)。RIFF 側は 36 + dataSize を書くため、dataSize の上限は
 * 0xFFFFFFFF - 36。48kHz/16bit/stereo で約6.2時間、mono で約12.4時間に相当する。
 * 超過すると Buffer.writeUInt32LE が RangeError を投げ、finalizeRecording の
 * ヘッダー書き込みループが中断して録音全体が失われるため、書き込み側であらかじめ
 * この上限でトラックへの書き込みを打ち切る。
 */
export const MAX_WAV_DATA_SIZE = 0xffffffff - 36;

/**
 * クラッシュ・強制終了時のデータ保護のため、この間隔でヘッダーの data サイズを
 * 実際の書き込み済みバイト数へ書き直す。プロセスが finalizeRecording の前に
 * 不意に終了しても、直近この時間分の録音しか失われない。
 */
export const HEADER_CHECKPOINT_INTERVAL_MS = 2000;

function alignedDataSizeLimit(maxDataSize: number, frameSize: number): number {
  return maxDataSize - (maxDataSize % frameSize);
}

/**
 * buffer のうち track に書き込める範囲（バイト数）を 32bit サイズ上限でクランプする。
 * 上限を frameSize (channels * bytesPerSample) の倍数に切り捨て、累計サイズが
 * 完全なサンプルフレームで終わるようにする。native stdout がフレーム途中で
 * chunk を分割しても、上限より手前のデータはそのまま保存する。
 */
export function clampChunkForTrack(
  bytesWritten: number,
  chunkLength: number,
  maxSize: number = MAX_WAV_DATA_SIZE,
  frameSize: number = 1,
): number {
  const remaining = alignedDataSizeLimit(maxSize, frameSize) - bytesWritten;
  if (remaining <= 0) return 0;
  return Math.min(chunkLength, remaining);
}

export function isCheckpointDue(
  lastCheckpointAt: number,
  now: number,
  intervalMs: number = HEADER_CHECKPOINT_INTERVAL_MS,
): boolean {
  return now - lastCheckpointAt >= intervalMs;
}

// A successful write can still be short. Advance both offsets together so
// the next write resumes at exactly the first missing byte.
function writeFully(fd: number, buffer: Buffer, position: number): void {
  let offset = 0;
  while (offset < buffer.length) {
    const written = fs.writeSync(fd, buffer, offset, buffer.length - offset, position + offset);
    if (written === 0) throw new Error("WAV write made no progress");
    offset += written;
  }
}

function writeWavHeader(
  fd: number,
  channels: number,
  sampleRate: number,
  bitDepth: number,
  dataSize: number,
): void {
  const buf = Buffer.alloc(WAV_HEADER_SIZE);
  const byteRate = sampleRate * channels * (bitDepth / 8);
  const blockAlign = channels * (bitDepth / 8);

  // RIFF header
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);

  // fmt sub-chunk
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // sub-chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitDepth, 34);

  // data sub-chunk
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);

  writeFully(fd, buf, 0);
}

// Preserve the setup error and continue closing the other tracks even if
// one cleanup step fails. No PCM is accepted until the session is published.
function rollbackStart(sessionDir: string, tracks: Map<TrackKind, TrackState>) {
  const attempt = (operation: () => void) => {
    // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- synchronous cleanup must not mask the original failure
    try {
      operation();
    } catch {
      // Leave anything we cannot safely remove for recovery.
    }
  };
  for (const { fd, filePath } of tracks.values()) {
    let owned = false;
    attempt(() => {
      const opened = fs.fstatSync(fd);
      const current = fs.lstatSync(filePath);
      owned = opened.dev === current.dev && opened.ino === current.ino && current.size <= WAV_HEADER_SIZE;
    });
    attempt(() => fs.closeSync(fd));
    if (owned) attempt(() => fs.unlinkSync(filePath));
  }
  attempt(() => fs.rmdirSync(sessionDir));
}

function openTracks(
  sessionId: string,
  sessionDir: string,
  config: RecordingConfig,
  tracks: Array<{ trackKind: TrackKind; channels: number }>,
) {
  if (sessions.has(sessionId)) throw new Error("Recording session already active");
  const trackMap = new Map<TrackKind, TrackState>();
  // Never reuse a folder left by a failed save. Roll back only after
  // this start has successfully claimed its own new directory.
  fs.mkdirSync(sessionDir);
  // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- close partial tracks before returning a failed start
  try {
    for (const { trackKind, channels } of tracks) {
      if (trackMap.has(trackKind)) throw new Error("Duplicate recording track");
      const filePath = path.join(sessionDir, `${trackKind}.wav`);
      const fd = fs.openSync(filePath, "wx");
      trackMap.set(trackKind, { fd, filePath, bytesWritten: 0, channels, sizeLimitReached: false });
      writeWavHeader(fd, channels, config.sampleRate, config.bitDepth, 0);
    }
  } catch (error) {
    rollbackStart(sessionDir, trackMap);
    throw error;
  }
  return trackMap;
}

export function startSession(
  sessionId: string,
  config: RecordingConfig,
  tracks: Array<{ trackKind: TrackKind; channels: number }>,
  options: { maxDataSize?: number } = {},
) {
  // Internal injection lets tests exercise the actual filesystem boundary
  // with a few bytes; it is deliberately absent from the RPC/config schema.
  const maxDataSize = options.maxDataSize ?? MAX_WAV_DATA_SIZE;
  if (
    !Number.isSafeInteger(maxDataSize) ||
    maxDataSize < 0 ||
    maxDataSize > MAX_WAV_DATA_SIZE
  ) {
    return Effect.fail(
      new FileWriteError({
        path: path.join(recordingsDir, sessionId),
        reason: "Invalid WAV data size limit",
      }),
    );
  }
  return Effect.tryPromise({
    try: async () => {
      fs.mkdirSync(recordingsDir, { recursive: true });

      const sessionDir = path.join(recordingsDir, sessionId);
      const trackMap = openTracks(sessionId, sessionDir, config, tracks);
      sessions.set(sessionId, {
        sessionDir,
        tracks: trackMap,
        config,
        lastHeaderCheckpointAt: Date.now(),
        maxDataSize,
      });

      return { success: true as const, filePath: sessionDir };
    },
    catch: (error) =>
      new FileWriteError({
        path: path.join(recordingsDir, sessionId),
        reason: String(error),
      }),
  });
}

/**
 * セッション内の全トラックのヘッダーを現在の bytesWritten で書き直す。
 * finalizeRecording の最終ヘッダー書き込みもこの関数を使うことで、
 * ヘッダーが常に session.config（起動時に固定された設定）のみを参照する
 * ようにし、複数箇所で config の値がずれる余地をなくしている。
 */
function checkpointHeaders(session: SessionState): void {
  for (const track of session.tracks.values()) {
    writeWavHeader(
      track.fd,
      track.channels,
      session.config.sampleRate,
      session.config.bitDepth,
      track.bytesWritten,
    );
  }
}

function checkpointHeadersIfDue(session: SessionState, now: number): void {
  if (!isCheckpointDue(session.lastHeaderCheckpointAt, now)) return;
  session.lastHeaderCheckpointAt = now;
  checkpointHeaders(session);
}

function writeChunkToTrack(
  sessionId: string,
  trackKind: TrackKind,
  buffer: Buffer,
): WriteChunkResult {
  const session = sessions.get(sessionId);
  if (!session) throw new Error(`Session not found: ${sessionId}`);

  const track = session.tracks.get(trackKind);
  if (!track) throw new Error(`Track not found: ${trackKind} in session ${sessionId}`);

  // An empty read never consumes the one-time notification. Once limited, a
  // track is terminal even if the next native fragment would be smaller.
  if (buffer.length === 0 || track.sizeLimitReached) {
    return { success: true, chunkSizeBytes: 0, limitReached: false };
  }

  const frameSize = track.channels * (session.config.bitDepth / 8);
  const writable = clampChunkForTrack(
    track.bytesWritten,
    buffer.length,
    session.maxDataSize,
    frameSize,
  );
  const toWrite = writable < buffer.length ? buffer.subarray(0, writable) : buffer;
  // 明示的に書き込み位置を指定する。fd の暗黙カーソルは位置指定なしの
  // write でのみ進み、writeWavHeader の位置指定 (position=0) 書き込みでは
  // 進まない。位置指定なしで書くと常にファイル先頭 (カーソル=0) から書き
  // 始めてしまい、ヘッダーを録音データで上書きしてしまうため、ヘッダー分の
  // オフセットと累計書き込み済みバイト数から書き込み位置を毎回計算する。
  writeFully(track.fd, toWrite, WAV_HEADER_SIZE + track.bytesWritten);
  track.bytesWritten += toWrite.length;

  checkpointHeadersIfDue(session, Date.now());

  const alignedLimit = alignedDataSizeLimit(session.maxDataSize, frameSize);
  const limitReached = track.bytesWritten >= alignedLimit;
  if (limitReached) {
    track.sizeLimitReached = true;
    console.warn(
      `[FileService] Track "${trackKind}" reached the WAV format's 32-bit size limit ` +
        `(${session.maxDataSize} bytes); further audio for this track will not be recorded ` +
        `(session ${sessionId}). Other tracks keep recording normally.`,
    );
  }
  return { success: true, chunkSizeBytes: toWrite.length, limitReached };
}

/** Synchronous write for NativeSystemAudioCapture callback. */
export function writeChunkSync(
  sessionId: string,
  trackKind: TrackKind,
  buffer: Buffer,
): WriteChunkResult {
  return writeChunkToTrack(sessionId, trackKind, buffer);
}

/** Effect-wrapped write for RPC handler (accepts Buffer, not base64). */
export function writeChunk(sessionId: string, trackKind: TrackKind, buffer: Buffer) {
  return Effect.try({
    try: () => writeChunkToTrack(sessionId, trackKind, buffer),
    catch: (error) =>
      new FileWriteError({
        path: sessions.get(sessionId)?.sessionDir ?? sessionId,
        reason: String(error),
      }),
  });
}

// Detach before any fallible work. A late cancel must never close a reused
// descriptor or delete the only recoverable audio after a failed finalize.
function closeSession(sessionId: string, session: SessionState, finalize: boolean) {
  sessions.delete(sessionId);
  const errors: unknown[] = [];
  // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- synchronous cleanup must attempt every descriptor
  try {
    if (finalize) checkpointHeaders(session);
  } catch (error) {
    errors.push(error);
  }
  for (const track of session.tracks.values()) {
    // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- never retry close, even after an error
    try {
      fs.closeSync(track.fd);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw errors[0];
}

export function finalizeRecording(
  sessionId: string,
  _config: RecordingConfig,
  _totalChunks: Record<TrackKind, number>,
) {
  return Effect.gen(function* () {
    const session = sessions.get(sessionId);
    if (!session) {
      return yield* Effect.fail(
        new FileWriteError({
          path: sessionId,
          reason: `Session not found: ${sessionId}`,
        }),
      );
    }

    return yield* Effect.try({
      try: () => {
        closeSession(sessionId, session, true);

        // Rename session directory to timestamp-based name
        const now = new Date();
        const timestamp = now
          .toISOString()
          .replace(/T/, "_")
          .replace(/:/g, "-")
          .replace(/\.\d{3}Z$/, "");
        // Two short recordings may end within the same second.
        const fileName = fs.existsSync(path.join(recordingsDir, timestamp))
          ? `${timestamp}_${crypto.randomUUID()}`
          : timestamp;
        const newDirPath = path.join(recordingsDir, fileName);
        fs.renameSync(session.sessionDir, newDirPath);

        // A shorter stereo track may contain more bytes than a longer mono track.
        const { config } = session;
        let maxFrames = 0;
        let totalSizeBytes = 0;

        const tracksInfo: TrackInfo[] = [];
        for (const [trackKind, track] of session.tracks.entries()) {
          const newTrackPath = path.join(newDirPath, `${trackKind}.wav`);
          const stat = fs.statSync(newTrackPath);
          totalSizeBytes += stat.size;

          tracksInfo.push({
            trackKind,
            fileName: `${trackKind}.wav`,
            filePath: newTrackPath,
            channels: track.channels,
            fileSizeBytes: stat.size,
          });

          const frameSize = track.channels * (config.bitDepth / 8);
          maxFrames = Math.max(maxFrames, Math.floor(track.bytesWritten / frameSize));
        }

        const durationMs = Math.round((maxFrames / config.sampleRate) * 1000);

        const metadata: RecordingMetadata = {
          id: sessionId,
          fileName,
          filePath: newDirPath,
          tracks: tracksInfo,
          createdAt: now.toISOString(),
          durationMs,
          fileSizeBytes: totalSizeBytes,
          config,
        };

        return metadata;
      },
      catch: (error) =>
        new FileWriteError({
          path: session.sessionDir,
          reason: String(error),
        }),
    });
  });
}

export function getPlaybackData(filePath: string) {
  return Effect.tryPromise({
    try: async () => {
      const fileBuffer = fs.readFileSync(filePath);
      const base64 = fileBuffer.toString("base64");
      return { data: base64, mimeType: path.extname(filePath) === ".m4a" ? "audio/mp4" : "audio/wav" };
    },
    catch: (error) =>
      new FileReadError({
        path: filePath,
        reason: String(error),
      }),
  });
}

export function openFileLocation(filePath: string) {
  return Effect.tryPromise({
    try: async () => {
      const platform = process.platform;
      if (platform === "darwin") {
        Bun.spawn(["open", "-R", filePath]);
      } else if (platform === "win32") {
        Bun.spawn(["explorer", "/select,", filePath]);
      } else {
        const dir = filePath.substring(0, filePath.lastIndexOf("/"));
        Bun.spawn(["xdg-open", dir]);
      }
    },
    catch: (error) =>
      new ShellCommandError({
        command: "openFileLocation",
        reason: String(error),
      }),
  });
}

const downloadsDir = path.join(os.homedir(), DOWNLOADS_DIR);

/**
 * ファイル名として安全な文字列に整える。
 * パス区切りと OS で禁止される文字、制御文字のみ除去し、
 * 録音名のタイムスタンプに含まれるハイフン・アンダースコアは保持する。
 */
function sanitizeBaseName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const base = name.replace(/[/\\]/g, "_").replace(/[<>:"|?*\u0000-\u001f]/g, "");
  return base.trim() === "" ? "export" : base;
}

async function publishDownload(temporary: string, filePath: string) {
  // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- classify hard-link support errors only
  try {
    await link(temporary, filePath);
  } catch (error) {
    // exFAT and some network shares cannot create hard links. Leave collision
    // handling to the caller and never unlink a destination another writer owns.
    const code = (error as NodeJS.ErrnoException).code;
    if (!code || !["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM", "EXDEV"].includes(code)) throw error;
    await copyFile(temporary, filePath, fs.constants.COPYFILE_EXCL);
  }
}

/** Publish complete MP3s without overwriting another download, even on a name race. */
export function saveMp3Download(baseName: string, encode: (file: FileHandle) => Promise<void>) {
  return saveDownload(baseName, "mp3", encode);
}

export function saveMinutesDownload(baseName: string, text: string) {
  return saveDownload(baseName, "txt", file => file.writeFile(text, "utf8"));
}

async function saveDownload(
  baseName: string,
  extension: "mp3" | "txt",
  encode: (file: FileHandle) => Promise<void>,
): Promise<{ filePath: string }> {
  const name = sanitizeBaseName(baseName);
  await mkdir(downloadsDir, { recursive: true });
  const temporary = path.join(downloadsDir, `.${crypto.randomUUID()}.tmp`);
  const file = await open(temporary, "wx", 0o600);
  // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- remove the staging file on all exits
  try {
    // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- close before publishing or unlinking
    try {
      await encode(file);
    } finally {
      await file.close();
    }
    for (let i = 0; ; i++) {
      const suffix = i ? ` (${i})` : "";
      const filePath = path.join(downloadsDir, `${name}${suffix}.${extension}`);
      // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- retry only name collisions
      try {
        await publishDownload(temporary, filePath);
        return { filePath };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
  } finally {
    await unlink(temporary);
  }
}

export function saveExport(
  baseName: string,
  format: ExportFormat,
  buffer: Buffer,
) {
  // lamejs emits raw MPEG Layer III frames. Reject mislabeled WAV data as well.
  if (format !== "mp3" || buffer.length < 4 || (buffer.readUInt16BE(0) & 0xffe6) !== 0xffe2) {
    return Effect.fail(new FileWriteError({ path: downloadsDir, reason: "Expected an MP3 download" }));
  }
  return Effect.tryPromise({
    try: () => saveMp3Download(baseName, (file) => file.writeFile(buffer)),
    catch: (error) =>
      new FileWriteError({
        path: downloadsDir,
        reason: String(error),
      }),
  });
}

export function cancelSession(sessionId: string) {
  return Effect.tryPromise({
    try: async () => {
      const session = sessions.get(sessionId);
      if (!session) {
        return { success: true as const };
      }

      closeSession(sessionId, session, false);

      // Delete session directory recursively
      if (fs.existsSync(session.sessionDir)) {
        fs.rmSync(session.sessionDir, { recursive: true });
      }

      return { success: true as const };
    },
    catch: (error) =>
      new FileWriteError({
        path: path.join(recordingsDir, sessionId),
        reason: String(error),
      }),
  });
}
