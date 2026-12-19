import { mkdtemp, open, rm, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WAV_HEADER_SIZE } from "../../shared/constants.js";

// Keep each Speech.framework request below a minute, including some room
// to move a boundary to a pause. No overlap: repeated words are meaningful.
const MAX_SECONDS = 45;

async function readExactly(file: FileHandle, position: number, size: number) {
  const data = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await file.read(data, offset, size - offset, position + offset);
    if (!bytesRead) throw new Error("Incomplete WAV recording");
    offset += bytesRead;
  }
  return data;
}

// FileService writes a 44-byte RIFF header and interleaved signed PCM16.
// Refuse to guess offsets or silently ignore bytes of a damaged recording.
function parseHeader(header: Buffer, size: number) {
  const rate = header.readUInt32LE(24);
  const frame = header.readUInt16LE(32);
  const bytes = header.readUInt32LE(40);
  if (header.toString("ascii", 0, 4) !== "RIFF" || header.toString("ascii", 8, 16) !== "WAVEfmt " ||
      header.readUInt32LE(16) !== 16 || header.readUInt16LE(20) !== 1 ||
      header.readUInt16LE(34) !== 16 || header.toString("ascii", 36, 40) !== "data" ||
      !rate || rate > 192_000 || (frame !== 2 && frame !== 4) || frame !== 2 * header.readUInt16LE(22) ||
      !bytes || bytes % frame || bytes + WAV_HEADER_SIZE !== size || header.readUInt32LE(4) !== size - 8) {
    throw new Error("Unsupported or incomplete WAV recording");
  }
  return { bytes, frame, rate };
}

// Older helpers do not include timings.
export type SpeechResult = string | { text: string; firstWord: number; lastWordEnd: number };

// Skip only near-digital silence (peak below -80 dBFS in PCM16). A single
// sample above this floor on either channel keeps the whole section, so
// long pauses cannot dilute a quiet phrase as they could with average power.
function nearSilence(pcm: Buffer) {
  for (let i = 0; i < pcm.length; i += 2) {
    if (Math.abs(pcm.readInt16LE(i)) >= 4) return false;
  }
  return true;
}

function meanSquare(pcm: Buffer, start: number, end: number) {
  let energy = 0;
  for (let i = start; i < end; i += 2) energy += pcm.readInt16LE(i) ** 2;
  return energy / ((end - start) / 2);
}

// Apple can return a final result for only the last phrase. A long gap alone
// is normal. Require at least two seconds of audio within 6 dB of the words,
// above a -50 dBFS floor. Exclude a margin for imprecise word timestamps.
function missingEdge(pcm: Buffer, result: SpeechResult, rate: number, frame: number) {
  if (typeof result === "string") return false;
  const { firstWord, lastWordEnd } = result;
  const duration = pcm.length / (rate * frame);
  if (!(firstWord >= 0 && lastWordEnd > firstWord && lastWordEnd <= duration + 0.5)) return false;
  if (firstWord < 8 && duration - lastWordEnd < 8) return false;
  const start = Math.floor(firstWord * rate) * frame;
  const end = Math.min(pcm.length, Math.ceil(lastWordEnd * rate) * frame);
  if (start >= end) return false;
  const threshold = Math.max(104 ** 2, meanSquare(pcm, start, end) / 4);
  const window = Math.max(1, Math.floor(rate / 5)) * frame;
  function sustained(from: number, to: number) {
    let loud = 0;
    for (let pos = from; pos + window <= to; pos += window) {
      if (meanSquare(pcm, pos, pos + window) >= threshold) loud += window;
      if (loud >= 2 * rate * frame) return true;
    }
    return false;
  }
  return (firstWord >= 8 && sustained(0, start - 2 * window)) ||
    (duration - lastWordEnd >= 8 && sustained(end + 2 * window, pcm.length));
}

// Search 200 ms windows around a balanced cut, leaving room on both sides.
function cutAtPause(pcm: Buffer, target: number, rate: number, frame: number) {
  const radius = Math.min(4 * rate * frame, target / 3);
  const window = Math.max(1, Math.floor(rate / 5)) * frame;
  const start = Math.floor((target - radius) / frame) * frame;
  const end = Math.min(pcm.length, target + radius);
  let best = Math.floor(target / frame) * frame;
  let quietest = Infinity;
  for (let pos = start; pos + window <= end; pos += window) {
    const energy = meanSquare(pcm, pos, pos + window);
    const midpoint = pos + Math.floor(window / frame / 2) * frame;
    if (energy < quietest || (energy === quietest && Math.abs(midpoint - target) < Math.abs(best - target))) {
      quietest = energy;
      best = midpoint;
    }
  }
  return best;
}

export async function transcribeWav(
  file: string,
  language: string,
  recognize: (part: string) => Promise<SpeechResult>,
): Promise<string> {
  const input = await open(file, "r");
  let dir: string | undefined;
  try {
    const header = await readExactly(input, 0, WAV_HEADER_SIZE);
    const { rate, frame, bytes } = parseHeader(header, (await input.stat()).size);
    const limit = MAX_SECONDS * rate * frame;
    const results: string[] = [];
    async function processPart(pcm: Buffer, offset: number, retry: boolean): Promise<void> {
      if (nearSilence(pcm)) return;
      let part = file;
      if (pcm.length !== bytes) {
        dir ??= await mkdtemp(join(tmpdir(), "cross-recorder-speech-"));
        header.writeUInt32LE(pcm.length + 36, 4);
        header.writeUInt32LE(pcm.length, 40);
        part = join(dir, `${offset}.wav`);
        await writeFile(part, Buffer.concat([header, pcm]), { mode: 0o600 });
      }
      const result = await recognize(part);
      if (part !== file) await unlink(part);
      const text = (typeof result === "string" ? result : result.text).trim();
      const at = Math.floor(offset / (rate * frame));
      if (!text) throw new Error(`No speech recognized at ${at}s. Retry in Library.`);
      if (!missingEdge(pcm, result, rate, frame)) {
        results.push(text);
        return;
      }
      // Replace the suspect result entirely. Never append its tail twice.
      if (retry) throw new Error(`Incomplete speech recognition at ${at}s. Retry in Library.`);
      const cut = cutAtPause(pcm, pcm.length / 2, rate, frame);
      await processPart(pcm.subarray(0, cut), offset, true);
      await processPart(pcm.subarray(cut), offset + cut, true);
    }

    let offset = 0;
    while (offset < bytes) {
      const remaining = bytes - offset;
      const pcm = await readExactly(input, WAV_HEADER_SIZE + offset, Math.min(remaining, limit));
      const target = Math.min(40 * rate * frame, remaining / Math.ceil(remaining / limit));
      const length = remaining <= limit ? remaining : cutAtPause(pcm, target, rate, frame);
      await processPart(pcm.subarray(0, length), offset, false);
      offset += length;
    }
    if (!results.length) throw new Error("No speech recognized in this recording.");
    return results.join(/^(ja|zh)(?:[-_]|$)/i.test(language) ? "" : " ");
  } finally {
    await Promise.all([input.close(), dir && rm(dir, { recursive: true, force: true })]);
  }
}
