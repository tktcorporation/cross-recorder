import { Effect } from "effect";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  APP_DATA_DIR,
  RECORDINGS_DIR,
} from "../../shared/constants.js";
import { FileReadError, FileWriteError, RecordingNotFoundError } from "../../shared/errors.js";
import type { RecordingMetadata } from "../../shared/types.js";

const recordingsDir = path.join(os.homedir(), APP_DATA_DIR, RECORDINGS_DIR);
const metadataPath = path.join(recordingsDir, "recordings.json");

// Only the just-appended microphone dictation can use this shortcut. Keep
// one immutable serialized index, never caller-owned metadata or parsed rows.
const maxSnapshotBytes = 16 * 1024 * 1024;
let recent: { id: string; bytes: Buffer; start: number; expiry: ReturnType<typeof setTimeout> } | undefined;

function forgetRecent() {
  if (!recent) return;
  clearTimeout(recent.expiry);
  recent = undefined;
}

export function readMetadataFile(): RecordingMetadata[] {
  if (!fs.existsSync(metadataPath)) {
    forgetRecent();
    return [];
  }
  const raw = fs.readFileSync(metadataPath, "utf-8");
  return JSON.parse(raw) as RecordingMetadata[];
}

function syncPath(file: string) {
  const fd = fs.openSync(file, "r");
  // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- synchronous descriptor cleanup
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function writeMetadataFile(recordings: RecordingMetadata[], durable = false): void {
  writeIndex(JSON.stringify(recordings), durable);
}

function writeIndex(data: string | Buffer, durable: boolean) {
  forgetRecent();
  fs.mkdirSync(recordingsDir, { recursive: true });
  // Keep the old index readable until the entire replacement is on disk.
  const temporaryPath = `${metadataPath}.${crypto.randomUUID()}.tmp`;
  // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- synchronous cleanup only, callers map errors to FileWriteError
  try {
    fs.writeFileSync(temporaryPath, data, { flag: "wx" });
    if (durable) syncPath(temporaryPath);
    fs.renameSync(temporaryPath, metadataPath);
    if (durable) syncPath(recordingsDir);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

export function getRecordings() {
  return Effect.tryPromise({
    try: async () => readMetadataFile(),
    catch: readFailure,
  });
}

export function addRecording(metadata: RecordingMetadata) {
  return Effect.tryPromise({
    try: async () => {
      const recordings = readMetadataFile();
      const durable = metadata.formattedDictationPending === true;
      recordings.push(metadata);
      const json = JSON.stringify(recordings);
      // Keep the normal first-match rule if the id already exists. Very
      // small indexes are cheaper to parse than to keep around.
      if (!durable || !metadata.pendingTranscripts?.mic || metadata.meeting || metadata.incompleteAudio ||
          metadata.audioStorage !== "wav" || metadata.tracks.length !== 1 || metadata.tracks[0]?.trackKind !== "mic" ||
          json.length < 256 * 1024 || json.length > maxSnapshotBytes || Buffer.byteLength(json) > maxSnapshotBytes ||
          recordings.findIndex(row => row?.id === metadata.id || !row) !== recordings.length - 1) {
        return writeIndex(json, durable);
      }
      // Only the exact compact JSON suffix produced here can be reused.
      const bytes = Buffer.from(json);
      const tail = Buffer.from(JSON.stringify(metadata) + "]");
      const start = bytes.length - tail.length;
      writeIndex(bytes, true);
      if (start > 0 && bytes.subarray(start).equals(tail)) {
        const expiry = setTimeout(forgetRecent, 30_000);
        expiry.unref();
        recent = { id: metadata.id, bytes, start, expiry };
      }
    },
    catch: (error) =>
      new FileWriteError({
        path: metadataPath,
        reason: String(error),
      }),
  });
}

// Re-read from disk on both lookup and update. Byte equality lets us
// decode only the last row, even if an edit kept the file size and mtime.
function selectRecording(id: string) {
  function fromRows(rows: RecordingMetadata[]) {
    const index = rows.findIndex(row => row.id === id);
    const row = rows[index];
    if (!row) return;
    return {
      row,
      save(next: RecordingMetadata, durable: boolean) {
        rows[index] = next;
        writeMetadataFile(rows, durable);
      },
    };
  }
  const saved = recent;
  if (!saved || saved.id !== id || !fs.existsSync(metadataPath)) return fromRows(readMetadataFile());
  const current = fs.readFileSync(metadataPath);
  if (!current.equals(saved.bytes)) {
    forgetRecent();
    return fromRows(JSON.parse(current.toString("utf8")));
  }
  const row: RecordingMetadata = JSON.parse(current.toString("utf8", saved.start, current.length - 1));
  return {
    row,
    save(next: RecordingMetadata, durable: boolean) {
      // Copy the verified prefix including the opening [ or the final comma.
      const tail = Buffer.from(JSON.stringify(next) + "]");
      writeIndex(Buffer.concat([current.subarray(0, saved.start), tail]), durable);
    },
  };
}

export function getRecording(id: string) {
  return Effect.tryPromise({
    try: async () => selectRecording(id)?.row,
    catch: readFailure,
  });
}

function readFailure(error: unknown) {
  forgetRecent();
  return new FileReadError({ path: metadataPath, reason: String(error) });
}

/**
 * 既存の録音メタデータを部分更新する。
 * 文字起こし結果の保存など、録音作成後にメタデータを追記する場合に使用。
 */
export function updateRecording(
  recordingId: string,
  update: Partial<RecordingMetadata>,
  durable = false,
) {
  return Effect.gen(function* () {
    const selected = yield* Effect.try({
      try: () => selectRecording(recordingId),
      catch: readFailure,
    });
    if (!selected) {
      return yield* Effect.fail(
        new RecordingNotFoundError({ recordingId }),
      );
    }
    const next = { ...selected.row, ...update };
    yield* Effect.try({
      try: () => selected.save(next, durable),
      catch: (error) =>
        new FileWriteError({ path: metadataPath, reason: String(error) }),
    });
    return next;
  });
}

export function deleteRecording(recordingId: string) {
  return Effect.gen(function* () {
    const recordings = yield* Effect.try({
      try: () => readMetadataFile(),
      catch: (error) =>
        new FileReadError({ path: metadataPath, reason: String(error) }),
    });
    const index = recordings.findIndex((r) => r.id === recordingId);
    if (index === -1) {
      return yield* Effect.fail(
        new RecordingNotFoundError({ recordingId }),
      );
    }

    const recording = recordings[index]!;

    yield* Effect.try({
      try: () => {
        if (recording.tracks && recording.tracks.length > 0) {
          // New multi-track format: delete directory recursively
          const dirPath = recording.filePath;
          if (fs.existsSync(dirPath)) {
            fs.rmSync(dirPath, { recursive: true });
          }
        } else {
          // Old single-file format
          if (fs.existsSync(recording.filePath)) {
            fs.unlinkSync(recording.filePath);
          }
        }

        // Remove from metadata
        recordings.splice(index, 1);
        writeMetadataFile(recordings);
      },
      catch: (error) =>
        new FileWriteError({ path: metadataPath, reason: String(error) }),
    });

    return { success: true as const };
  });
}
