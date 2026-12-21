import { constants } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { APP_DATA_DIR, RECORDINGS_DIR } from "../../shared/constants.js";
import type { TrackKind } from "../../shared/types.js";
import { resolvePlaybackPath } from "./AudioStorage.js";
import { COMPACT_AUDIO_EXT, decodeCompactAudio } from "./MacAudioCodec.js";
import { readExactly, readPcmWave } from "./PcmWave.js";
import { readMetadataFile } from "./RecordingManager.js";

type Source = { trackKind: TrackKind; filePath: string };
type Track = {
  trackKind: TrackKind;
  channels: number;
  rate: number;
  frames: number;
  peaks?: number[];
  read: (startFrame: number, frames: number) => Promise<Buffer>;
};

export type LibraryAudio = {
  tracks: Track[];
  failed: TrackKind[];
  close: () => Promise<void>;
};

const root = join(homedir(), APP_DATA_DIR, RECORDINGS_DIR);

async function sourcePath(source: Source, directory: string) {
  const { filePath, trackKind } = source;
  if (dirname(filePath) !== directory) {
    throw new Error("Invalid recording path");
  }
  const file = resolvePlaybackPath(filePath);
  if (dirname(file) !== directory || (directory !== root &&
      !new RegExp(`^${trackKind}[.](wav|(?:[a-f0-9-]{36}[.])?m4a)$`).test(basename(file)))) {
    throw new Error("Invalid recording track");
  }
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1) {
    throw new Error("Unsafe recording file");
  }
  if (extname(file) !== COMPACT_AUDIO_EXT && extname(file) !== ".wav") {
    throw new Error("Unsupported recording format");
  }
  return file;
}

async function openTrack(source: Source, directory: string) {
  const path = await sourcePath(source, directory);
  let opened: FileHandle | undefined;
  async function openWave(wave: string) {
    opened = await open(wave, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    return opened;
  }
  try {
    // macOS keeps the descriptor readable after the decoder unlinks its temporary WAV.
    const file = extname(path) === COMPACT_AUDIO_EXT
      ? await decodeCompactAudio(path, openWave)
      : await openWave(path);
    const { rate, channels, frames, frame, offset } = await readPcmWave(file);
    const track: Track = {
      trackKind: source.trackKind, channels, rate, frames,
      async read(start, count) {
        if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(count) ||
            count < 0 || count > rate * 10) {
          throw new RangeError("Invalid audio frame range");
        }
        if (start >= frames || !count) return Buffer.alloc(0);
        return readExactly(file, offset + start * frame, Math.min(count, frames - start) * frame);
      },
    };
    return { track, close: () => file.close() };
  } catch (cause) {
    await opened?.close();
    throw cause;
  }
}

// Sample at most 20 ms per bin, using the same timeline even when one source ends early.
async function overview(track: Track, duration: number) {
  const bins = 256;
  const width = duration * track.rate / bins;
  const limit = Math.ceil(track.rate * 0.02);
  const peaks = Array<number>(bins).fill(0);
  for (let i = 0; i < bins; i++) {
    const start = Math.ceil(i * width);
    if (start >= track.frames) break;
    const count = Math.min(limit, Math.ceil((i + 1) * width) - start);
    if (!count) continue;
    const data = await track.read(start, count);
    let peak = 0;
    for (let j = 0; j < data.length; j += 2) {
      peak = Math.max(peak, Math.abs(data.readInt16LE(j)));
    }
    peaks[i] = peak / 32768;
  }
  return peaks;
}

export async function openLibraryAudio(recordingId: string): Promise<LibraryAudio> {
  const row = readMetadataFile().find((entry) => entry.id === recordingId);
  if (!row || row.audioStorage === "expired" || row.audioStorage === "expiring") {
    throw new Error("Recording audio unavailable");
  }
  const directory = row.tracks?.length ? row.filePath : root;
  if (dirname(row.filePath) !== root || basename(row.filePath) !== row.fileName ||
      join(root, row.fileName) !== row.filePath || !(await lstat(dirname(root))).isDirectory() ||
      !(await lstat(root)).isDirectory() || !(await lstat(directory)).isDirectory()) {
    throw new Error("Invalid recording directory");
  }
  const sources: Source[] = row.tracks?.length ? row.tracks : [{ trackKind: "mic", filePath: row.filePath }];
  const kinds = new Set<TrackKind>(["mic", "system"]);
  if (!sources.every((source) => kinds.delete(source.trackKind))) throw new Error("Invalid recording tracks");

  const results = await Promise.all(sources.map((source) =>
    openTrack(source, directory).catch((cause: unknown) => ({ failed: source.trackKind, cause })),
  ));
  const opened = results.flatMap((result) => "track" in result ? [result] : []);
  const errors = results.flatMap((result) => "failed" in result ? [result] : []);
  if (!opened.length) throw new AggregateError(errors.map((error) => error.cause), "No playable audio");
  const tracks = opened.map(({ track }) => track);
  const duration = Math.max(...tracks.map(({ frames, rate }) => frames / rate));
  await Promise.all(tracks.map(async (track) => {
    track.peaks = await overview(track, duration).catch(() => undefined);
  }));
  return {
    tracks,
    failed: errors.map(({ failed }) => failed),
    async close() { await Promise.all(opened.map(({ close }) => close())); },
  };
}
