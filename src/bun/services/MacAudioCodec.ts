import { execFile } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { inspectPcmWave } from "./PcmWave.js";

export const COMPACT_AUDIO_EXT = ".m4a";
const convert = promisify(execFile);
const MAX_CODEC_TIME_MS = 30 * 60 * 1000;

async function afconvert(input: string, output: string, args: string[]) {
  await convert("/usr/bin/afconvert", [...args, input, output], {
    timeout: MAX_CODEC_TIME_MS,
    maxBuffer: 64 * 1024,
  });
}

export async function decodeCompactAudio<T>(input: string, useWave: (file: string) => Promise<T>) {
  // Private and temporary; no PCM copy is placed next to the saved recording.
  const temporary = await mkdtemp(join(tmpdir(), "cross-recorder-decode-"));
  const wave = join(temporary, "decoded.wav");
  try {
    await afconvert(input, wave, ["-f", "WAVE", "-d", "LEI16"]);
    return await useWave(wave);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export type AudioCodec = (input: string, output: string, channels: number) => Promise<number>;

/** Encode one discrete source, then verify that it decodes completely and actually saves space. */
export const encodeCompactAudio: AudioCodec = async (input, output, channels) => {
  const source = await inspectPcmWave(input);
  if (source.channels !== channels) throw new Error("Original audio channel count changed");
  await afconvert(input, output, ["-f", "m4af", "-d", "aac", "-b", channels === 1 ? "64000" : "128000"]);
  const size = (await stat(output)).size;
  if (size <= 0 || size >= source.size) throw new Error("Converted audio does not save space");
  await decodeCompactAudio(output, async (wave) => {
    const decoded = await inspectPcmWave(wave);
    // M4A gapless metadata should trim encoder priming and padding. Do not
    // replace the original if decoding changed the timeline or channel layout.
    if (decoded.rate !== source.rate || decoded.channels !== channels || decoded.frames !== source.frames) {
      throw new Error("Converted audio format or frame count did not round-trip");
    }
  });
  return size;
};
