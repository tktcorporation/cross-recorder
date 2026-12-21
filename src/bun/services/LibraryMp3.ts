import { Mp3Encoder } from "@breezystack/lamejs";
import { setImmediate } from "node:timers/promises";
import { EXPORT_MP3_BITRATE } from "../../shared/constants.js";
import { saveMp3Download } from "./FileService.js";
import { openLibraryAudio } from "./LibraryAudio.js";
import { readMetadataFile } from "./RecordingManager.js";

const MP3_FRAME = 1152;
const READ_FRAMES = 16 * MP3_FRAME;

function saturate(sample: number) {
  return Math.max(-32768, Math.min(32767, sample));
}

export async function exportLibraryMp3(recordingId: string): Promise<{ filePath: string }> {
  const recording = readMetadataFile().find((row) => row.id === recordingId);
  if (!recording) throw new Error("Recording not found");

  return saveMp3Download(recording.fileName, async (file) => {
    const audio = await openLibraryAudio(recordingId);
    try {
      const { tracks, failed } = audio;
      if (failed.length) throw new Error(`Unavailable audio tracks: ${failed.join(", ")}`);
      const rate = tracks[0]?.rate;
      if (!rate) throw new Error("No audio tracks to export");
      if (rate < 8000) throw new Error("Unsupported audio sample rate");
      if (tracks.some((track) => track.rate !== rate)) throw new Error("Audio sample rates differ");

      const channels = Math.max(...tracks.map((track) => track.channels));
      const length = Math.max(...tracks.map((track) => track.frames));
      const encoder = new Mp3Encoder(channels, rate, EXPORT_MP3_BITRATE);
      let lastYield = performance.now();
      for (let start = 0; start < length; start += READ_FRAMES) {
        const count = Math.min(READ_FRAMES, length - start);
        const left = new Int16Array(count);
        const right = channels === 2 ? new Int16Array(count) : undefined;
        // Both sources start at frame zero. Mono feeds both sides and shorter tracks end in silence.
        for (const track of tracks) {
          const data = await track.read(start, count);
          const stride = 2 * track.channels;
          const frames = Math.max(0, Math.min(count, track.frames - start));
          if (data.length !== frames * stride) throw new Error(`Incomplete ${track.trackKind} audio`);
          for (let i = 0; i < frames; i++) {
            left[i] = saturate((left[i] ?? 0) + data.readInt16LE(i * stride));
            if (right) right[i] = saturate((right[i] ?? 0) + data.readInt16LE(i * stride + stride - 2));
          }
        }

        const blocks: Uint8Array[] = [];
        for (let i = 0; i < count; i += MP3_FRAME) {
          const end = i + MP3_FRAME;
          const block = encoder.encodeBuffer(left.subarray(i, end), right?.subarray(i, end));
          // lamejs returns signed Int8Arrays despite its Uint8Array declaration.
          blocks.push(Buffer.from(block));
          // Let capture callbacks drain even when encoding is slower than disk I/O.
          if (performance.now() - lastYield >= 8) {
            await setImmediate();
            lastYield = performance.now();
          }
        }
        await file.writeFile(Buffer.concat(blocks));
      }
      await file.writeFile(Buffer.from(encoder.flush()));
    } finally {
      await audio.close();
    }
  });
}
