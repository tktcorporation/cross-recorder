import * as fs from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { APP_DATA_DIR, RECORDINGS_DIR } from "../../shared/constants.js";
import type { AudioFileIdentity, RecordingMetadata, TrackInfo } from "../../shared/types.js";
import { COMPACT_AUDIO_EXT, encodeCompactAudio, type AudioCodec } from "./MacAudioCodec.js";
import { readMetadataFile, writeMetadataFile } from "./RecordingManager.js";

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const RECENT_TRANSCRIPTION_MS = 60 * 60 * 1000;
const root = join(homedir(), APP_DATA_DIR, RECORDINGS_DIR);

function regularFile(file: string) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  return info?.isFile() && info.nlink === 1 ? info : undefined;
}

export function fileIdentity(file: string): AudioFileIdentity | undefined {
  const stat = regularFile(file);
  if (!stat) return;
  const { dev, ino, size, mtimeMs, ctimeMs } = stat;
  return { dev, ino, size, mtimeMs, ctimeMs };
}

function sameFile(file: string, expected: AudioFileIdentity | undefined) {
  if (!expected) return false;
  return sameIdentity(fileIdentity(file), expected);
}

export function sameIdentity(current?: AudioFileIdentity, expected?: AudioFileIdentity) {
  if (!current || !expected) return false;
  return current.dev === expected.dev && current.ino === expected.ino &&
    current.size === expected.size && current.mtimeMs === expected.mtimeMs && current.ctimeMs === expected.ctimeMs;
}

function syncPath(file: string) {
  const fd = fs.openSync(file, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function eligibleDirectory(recording: RecordingMetadata, directory: string) {
  return dirname(recording.filePath) === directory &&
    basename(recording.filePath) === recording.fileName &&
    fs.lstatSync(recording.filePath, { throwIfNoEntry: false })?.isDirectory() &&
    fs.realpathSync(recording.filePath) === join(fs.realpathSync(directory), recording.fileName);
}

function hasExpectedTracks(recording: RecordingMetadata, extension: string) {
  const { micEnabled, systemAudioEnabled } = recording.config;
  const expected = new Set([...(micEnabled ? ["mic"] : []), ...(systemAudioEnabled ? ["system"] : [])]);
  return recording.tracks.length > 0 && recording.tracks.length === expected.size &&
    recording.tracks.every((track) => expected.delete(track.trackKind) &&
      track.fileName === track.trackKind + extension &&
      dirname(track.filePath) === recording.filePath &&
      (extension === COMPACT_AUDIO_EXT
        ? new RegExp(`^${track.trackKind}\\.[a-f0-9-]{36}\\.m4a$`).test(basename(track.filePath))
        : basename(track.filePath) === track.fileName));
}

function cleanOriginals(recording: RecordingMetadata) {
  if (!hasExpectedTracks(recording, COMPACT_AUDIO_EXT) ||
      !recording.tracks.every((track) => sameFile(track.filePath, recording.audioCompaction?.[track.trackKind]?.compact))) return;
  let removed = false;
  for (const track of recording.tracks) {
    const wav = join(recording.filePath, track.trackKind + ".wav");
    if (sameFile(wav, recording.audioCompaction?.[track.trackKind]?.source)) {
      fs.unlinkSync(wav);
      removed = true;
    }
  }
  if (removed) syncPath(recording.filePath);
}

type StorageDependencies = {
  directory: string;
  read: () => RecordingMetadata[];
  save: (rows: RecordingMetadata[]) => void;
  encode: AudioCodec;
  busy: (id: string) => boolean;
  inUse?: (id: string) => boolean;
  publish: (row: RecordingMetadata) => void;
  onFailure: () => void;
  now?: () => number;
};

/** One worker. A failed or interrupted conversion never discards the source. */
export function createAudioStorage(deps: StorageDependencies) {
  let active: Promise<void> | undefined;
  let requested = false;
  const attempted = new Set<string>();

  async function processRow(recording: RecordingMetadata) {
    if (recording.incompleteAudio || !recording.audioStorage || deps.busy(recording.id) ||
        !eligibleDirectory(recording, deps.directory)) return;
    if (recording.audioStorage === "expiring") {
      finishExpiry(recording);
      return;
    }
    if (recording.audioStorage === "compact") {
      // The previous run may have stopped after the metadata commit before unlinking WAVs.
      cleanOriginals(recording);
      startExpiry(recording);
      return;
    }
    if (attempted.has(recording.id) || !hasExpectedTracks(recording, ".wav") ||
        !recording.tracks.every((track) => regularFile(track.filePath)?.size === track.fileSizeBytes)) return;
    attempted.add(recording.id);

    // An exclusive private stage avoids touching reused or substituted paths.
    const stageDir = fs.mkdtempSync(join(recording.filePath, ".compaction-"));
    const stageDirIdentity = fs.lstatSync(stageDir);
    const stageOwned = () => {
      if (!eligibleDirectory(recording, deps.directory)) return false;
      const current = fs.lstatSync(stageDir, { throwIfNoEntry: false });
      return current?.isDirectory() && current.dev === stageDirIdentity.dev && current.ino === stageDirIdentity.ino;
    };
    const encoded: Array<{ stage: string; original: TrackInfo; source: AudioFileIdentity; checked: AudioFileIdentity }> = [];
    const created = new Map<string, AudioFileIdentity>();
    try {
      for (const track of recording.tracks) {
        const source = fileIdentity(track.filePath);
        if (source?.size !== track.fileSizeBytes || !stageOwned()) return;
        const stage = join(stageDir, track.trackKind + COMPACT_AUDIO_EXT);
        const size = await deps.encode(track.filePath, stage, track.channels);
        const checked = fileIdentity(stage);
        if (!stageOwned() || !sameFile(track.filePath, source) ||
            checked?.size !== size || size <= 0 || size >= track.fileSizeBytes) return;
        syncPath(stage);
        encoded.push({ stage, original: track, source, checked });
      }

      // Do not overwrite transcription changes or resurrect a deleted recording.
      // All file and metadata commits below are sync so other in-process jobs
      // cannot start using the old WAV between this check and its removal.
      const rows = deps.read();
      const index = rows.findIndex((item) => item.id === recording.id);
      const latest = rows[index];
      if (!latest || latest.audioStorage !== "wav" || latest.incompleteAudio ||
          !hasExpectedTracks(latest, ".wav") ||
          JSON.stringify(latest.tracks) !== JSON.stringify(recording.tracks) ||
          !eligibleDirectory(latest, deps.directory)) return;
      if (deps.busy(recording.id)) {
        attempted.delete(recording.id);
        return;
      }
      if (!stageOwned() || !encoded.every(({ stage, original, source, checked }) =>
        sameFile(stage, checked) && sameFile(original.filePath, source))) return;
      const tracks: TrackInfo[] = [];
      const audioCompaction: NonNullable<RecordingMetadata["audioCompaction"]> = {};
      const nonce = crypto.randomUUID();
      for (const { stage, original, source, checked } of encoded) {
        const fileName = original.trackKind + COMPACT_AUDIO_EXT;
        const filePath = join(recording.filePath, original.trackKind + "." + nonce + COMPACT_AUDIO_EXT);
        // link() fails without replacing anything if an existing file occupies the name.
        fs.linkSync(stage, filePath);
        fs.unlinkSync(stage);
        const compact = fileIdentity(filePath);
        if (!compact || compact.ino !== checked.ino || compact.dev !== checked.dev ||
            compact.size !== checked.size || compact.mtimeMs !== checked.mtimeMs) return;
        created.set(filePath, compact);
        tracks.push({ ...original, fileName, filePath, fileSizeBytes: compact.size });
        audioCompaction[original.trackKind] = { compact, source };
      }
      syncPath(recording.filePath);
      const compact: RecordingMetadata = {
        ...latest,
        audioStorage: "compact",
        tracks,
        audioCompaction,
        fileSizeBytes: tracks.reduce((sum, track) => sum + track.fileSizeBytes, 0),
      };
      rows[index] = compact;
      deps.save(rows);
      deps.publish(compact);
      cleanOriginals(compact);
      attempted.delete(recording.id);
    } finally {
      if (stageOwned()) {
        for (const track of recording.tracks) {
          const file = join(stageDir, track.trackKind + COMPACT_AUDIO_EXT);
          if (regularFile(file)) fs.unlinkSync(file);
        }
        if (!fs.readdirSync(stageDir).length) fs.rmdirSync(stageDir);
      }
      if (created.size && eligibleDirectory(recording, deps.directory)) {
        // A failed sync can occur after the metadata rename. Never discard
        // candidates that the on-disk index now references.
        const referenced = new Set(deps.read().flatMap((row) => row.tracks.map((track) => track.filePath)));
        for (const [file, identity] of created) {
          if (!referenced.has(file) && sameFile(file, identity)) fs.unlinkSync(file);
        }
      }
    }
  }

  function updateExpiry(expected: RecordingMetadata, row: RecordingMetadata) {
    const rows = deps.read();
    const index = rows.findIndex((item) => item.id === row.id);
    // A previous encode can yield long enough for a new transcript or notes to be saved.
    // Leave changed rows for the next pass before touching their audio or metadata.
    if (!isDeepStrictEqual(rows[index], expected)) return false;
    if (row.audioStorage === "expired") {
      if (!hasExpectedTracks(expected, COMPACT_AUDIO_EXT)) return false;
      for (const track of expected.tracks) {
        const current = fs.lstatSync(track.filePath, { throwIfNoEntry: false });
        if (current && !sameFile(track.filePath, expected.audioCompaction?.[track.trackKind]?.compact)) return false;
      }
      for (const track of expected.tracks) {
        if (regularFile(track.filePath)) fs.unlinkSync(track.filePath);
      }
      syncPath(expected.filePath);
    }
    rows[index] = row;
    deps.save(rows);
    deps.publish(row);
    return true;
  }

  function startExpiry(recording: RecordingMetadata) {
    const now = deps.now?.() ?? Date.now();
    const createdAt = Date.parse(recording.createdAt);
    const lastTranscript = Date.parse(recording.lastTranscriptAt ?? "");
    if (recording.formattedDictationPending || deps.inUse?.(recording.id) ||
        !Number.isFinite(createdAt) || now - createdAt < RETENTION_MS ||
        !Number.isFinite(lastTranscript) || now - lastTranscript < RECENT_TRANSCRIPTION_MS ||
        !hasExpectedTracks(recording, COMPACT_AUDIO_EXT) ||
        !recording.tracks.every((track) => {
          const source = track.trackKind;
          return recording.transcripts?.[source]?.trim() && !recording.pendingTranscripts?.[source] &&
            sameFile(track.filePath, recording.audioCompaction?.[source]?.compact) &&
            !fs.lstatSync(join(recording.filePath, source + ".wav"), { throwIfNoEntry: false });
        })) return;
    const expiring: RecordingMetadata = { ...recording, audioStorage: "expiring" };
    if (updateExpiry(recording, expiring)) finishExpiry(expiring);
  }

  function finishExpiry(recording: RecordingMetadata) {
    updateExpiry(recording, { ...recording, audioStorage: "expired", fileSizeBytes: 0 });
  }

  function schedule() {
    // One pending macOS encoder at a time; the normal capture operation is never blocked.
    requested = true;
    active ??= Promise.resolve().then(async () => {
      for (; requested;) {
        requested = false;
        for (const row of deps.read()) {
          // Transcript-only history needs neither directory checks nor a worker turn.
          if (row?.audioStorage === "expired") continue;
          await processRow(row).catch(deps.onFailure);
        }
      }
    }).catch(deps.onFailure).finally(() => { active = undefined; });
    return active;
  }

  return { schedule };
}

export function createMacAudioStorage(
  busy: StorageDependencies["busy"],
  publish: StorageDependencies["publish"],
  inUse: StorageDependencies["inUse"],
) {
  return createAudioStorage({
    directory: root,
    read: readMetadataFile,
    save: (rows) => writeMetadataFile(rows, true),
    encode: encodeCompactAudio,
    busy,
    inUse,
    publish,
    // No capture paths, user data or child-process output in maintenance logs.
    onFailure: () => console.warn("[AudioStorage] Automatic compression could not complete; kept the original audio."),
  });
}

/** A player opened just before the commit can still ask for its original WAV path. */
export function resolvePlaybackPath(file: string) {
  if (!file.endsWith(".wav") || fs.existsSync(file)) return file;
  const compact = readMetadataFile().find((row) => row.audioStorage === "compact" && row.filePath === dirname(file));
  const track = compact?.tracks.find((item) => file === join(compact.filePath, item.trackKind + ".wav"));
  return track?.filePath ?? file;
}
