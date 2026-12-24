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

export function readMetadataFile(): RecordingMetadata[] {
  if (!fs.existsSync(metadataPath)) {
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
  fs.mkdirSync(recordingsDir, { recursive: true });
  // Keep the old index readable until the entire replacement is on disk.
  const temporaryPath = `${metadataPath}.${crypto.randomUUID()}.tmp`;
  // oxlint-disable-next-line effect/prefer-effect-over-trycatch -- synchronous cleanup only, callers map errors to FileWriteError
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(recordings), { flag: "wx" });
    if (durable) syncPath(temporaryPath);
    fs.renameSync(temporaryPath, metadataPath);
    if (durable) syncPath(recordingsDir);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

export function getRecordings() {
  return Effect.tryPromise({
    try: async () => {
      return readMetadataFile();
    },
    catch: (error) =>
      new FileReadError({
        path: metadataPath,
        reason: String(error),
      }),
  });
}

export function addRecording(metadata: RecordingMetadata) {
  return Effect.tryPromise({
    try: async () => {
      const recordings = readMetadataFile();
      recordings.push(metadata);
      // The initial dictation save also commits the microphone transcription marker.
      writeMetadataFile(recordings, metadata.formattedDictationPending === true);
    },
    catch: (error) =>
      new FileWriteError({
        path: metadataPath,
        reason: String(error),
      }),
  });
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
    recordings[index] = { ...recordings[index]!, ...update };
    yield* Effect.try({
      try: () => writeMetadataFile(recordings, durable),
      catch: (error) =>
        new FileWriteError({ path: metadataPath, reason: String(error) }),
    });
    return recordings[index]!;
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
