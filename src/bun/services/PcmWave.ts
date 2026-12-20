import { open, type FileHandle } from "node:fs/promises";
import { WAV_HEADER_SIZE } from "../../shared/constants.js";

export async function readExactly(file: FileHandle, position: number, size: number) {
  const data = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await file.read(data, offset, size - offset, position + offset);
    if (!bytesRead) throw new Error("Incomplete WAV recording");
    offset += bytesRead;
  }
  return data;
}

/** Read integer PCM16 mono/stereo in RIFF, including ancillary chunks written by macOS. */
export async function readPcmWave(file: FileHandle) {
  const size = (await file.stat()).size;
  const riff = await readExactly(file, 0, 12);
  if (riff.toString("ascii", 0, 4) !== "RIFF" ||
      riff.toString("ascii", 8, 12) !== "WAVE" || riff.readUInt32LE(4) + 8 !== size) {
    throw new Error("Unsupported or incomplete WAV recording");
  }

  let format: { rate: number; channels: number; frame: number } | undefined;
  let data: { bytes: number; offset: number } | undefined;
  // A finite scan also bounds malformed input with many zero-length chunks.
  for (let offset = 12, count = 0; offset < size; count++) {
    if (count >= 128 || offset + 8 > size) throw new Error("Invalid WAV chunk table");
    const chunk = await readExactly(file, offset, 8);
    const name = chunk.toString("ascii", 0, 4);
    const bytes = chunk.readUInt32LE(4);
    const start = offset + 8;
    offset = start + bytes + (bytes % 2);
    if (offset > size) throw new Error("Incomplete WAV chunk");
    if (name === "fmt ") {
      if (format || bytes < 16) throw new Error("Invalid WAV format chunk");
      const fmt = await readExactly(file, start, Math.min(bytes, 40));
      const type = fmt.readUInt16LE(0);
      const channels = fmt.readUInt16LE(2);
      const rate = fmt.readUInt32LE(4);
      const frame = fmt.readUInt16LE(12);
      const extensiblePcm = type === 0xfffe && bytes >= 40 && fmt.readUInt16LE(16) >= 22 &&
        fmt.readUInt16LE(18) === 16 &&
        fmt.toString("hex", 24, 40) === "0100000000001000800000aa00389b71";
      if ((type !== 1 && !extensiblePcm) || !rate || rate > 192_000 ||
          (channels !== 1 && channels !== 2) || frame !== channels * 2 ||
          fmt.readUInt32LE(8) !== rate * frame || fmt.readUInt16LE(14) !== 16) {
        throw new Error("Unsupported WAV sample format");
      }
      format = { rate, channels, frame };
    }
    if (name === "data") {
      if (data || !bytes) throw new Error("Invalid WAV audio chunk");
      data = { bytes, offset: start };
    }
  }
  if (!format || !data || data.bytes % format.frame) throw new Error("Invalid WAV audio data");
  return { ...format, ...data, frames: data.bytes / format.frame, size };
}

export async function inspectPcmWave(filePath: string) {
  const file = await open(filePath, "r");
  try {
    return await readPcmWave(file);
  } finally {
    await file.close();
  }
}

export function pcmWaveHeader(channels: number, rate: number, bytes: number) {
  const header = Buffer.alloc(WAV_HEADER_SIZE);
  header.write("RIFF", 0);
  header.writeUInt32LE(bytes + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(bytes, 40);
  return header;
}
