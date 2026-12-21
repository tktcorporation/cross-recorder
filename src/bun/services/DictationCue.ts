import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { CUE_SAMPLE_RATE, dictationCueSamples, type DictationCue } from "../../shared/dictationCue.js";
import { pcmWaveHeader } from "./PcmWave.js";

export function dictationCueWave(cue: DictationCue) {
  const samples = dictationCueSamples(cue);
  const pcm = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, i) => pcm.writeInt16LE(Math.round(sample * 32767), i * 2));
  return Buffer.concat([pcmWaveHeader(1, CUE_SAMPLE_RATE, pcm.length), pcm]);
}

// The WebView may be hidden when dictation is triggered by a global shortcut.
async function playNative(cue: DictationCue) {
  const directory = await mkdtemp(join(tmpdir(), "cross-recorder-cue-"));
  try {
    const path = join(directory, "cue.wav");
    await writeFile(path, dictationCueWave(cue), { flag: "wx", mode: 0o600 });
    await promisify(execFile)("/usr/bin/afplay", [path], { timeout: 2000 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function playDictationCue(cue: DictationCue): void {
  if (process.platform !== "darwin") return;
  void playNative(cue).catch(() => console.warn("Could not play dictation cue"));
}
