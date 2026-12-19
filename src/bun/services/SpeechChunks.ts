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

// Search 200 ms windows near an even division of the remaining recording.
// Balanced cuts avoid very short final requests when speech ends just after a cut.
function cutAtPause(pcm: Buffer, remaining: number, rate: number, frame: number) {
  if (pcm.length === remaining) return remaining;
  const second = rate * frame;
  const target = Math.min(40 * second, remaining / Math.ceil(remaining / (MAX_SECONDS * second)));
  const window = Math.max(1, Math.floor(rate / 5)) * frame;
  const start = Math.floor((target - 4 * second) / frame) * frame;
  const end = Math.min(pcm.length, target + 4 * second);
  let best = Math.floor(target / frame) * frame;
  let quietest = Infinity;
  for (let pos = start; pos + window <= end; pos += window) {
    let energy = 0;
    for (let i = pos; i < pos + window; i += 2) energy += pcm.readInt16LE(i) ** 2;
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
  recognize: (part: string) => Promise<string>,
): Promise<string> {
  const input = await open(file, "r");
  let dir: string | undefined;
  try {
    const header = await readExactly(input, 0, WAV_HEADER_SIZE);
    const { rate, frame, bytes } = parseHeader(header, (await input.stat()).size);
    const limit = MAX_SECONDS * rate * frame;
    const results: string[] = [];
    if (bytes > limit) dir = await mkdtemp(join(tmpdir(), "cross-recorder-speech-"));
    let offset = 0;
    while (offset < bytes) {
      const remaining = bytes - offset;
      let length = remaining;
      let part = file;
      if (dir) {
        const pcm = await readExactly(input, WAV_HEADER_SIZE + offset, Math.min(remaining, limit));
        length = cutAtPause(pcm, remaining, rate, frame);
        const slice = pcm.subarray(0, length);
        // Only skip exact digital silence. Quieter speakers must still be recognized.
        if (slice.every((byte) => byte === 0)) {
          offset += length;
          continue;
        }
        header.writeUInt32LE(length + 36, 4);
        header.writeUInt32LE(length, 40);
        part = join(dir, `${offset}.wav`);
        await writeFile(part, Buffer.concat([header, slice]), { mode: 0o600 });
      }
      const text = (await recognize(part)).trim();
      if (!text) throw new Error(`No speech recognized at ${Math.floor(offset / (rate * frame))}s. Retry in Library.`);
      results.push(text);
      if (dir) await unlink(part);
      offset += length;
    }
    if (!results.length) throw new Error("No speech recognized in this recording.");
    return results.join(/^(ja|zh)(?:[-_]|$)/i.test(language) ? "" : " ");
  } finally {
    await Promise.all([input.close(), dir && rm(dir, { recursive: true, force: true })]);
  }
}
