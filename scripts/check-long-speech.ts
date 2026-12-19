// Run from the project root. See scripts/fixtures/README.md.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transcribe } from "../src/bun/services/NativeTranscription.js";
import { createWavHeader } from "../src/mainview/audio/WavEncoder.js";

const fixture = join(import.meta.dir, "fixtures", "long-ja");
const expected = readFileSync(fixture + ".txt", "utf8").trim().split("\n");
const markers = [
  "東京駅", "バス", "芝生", "売店", "時計", "カレー",
  "図書館", "天気", "写真", "自由時間", "電車", "青い空",
];

const pauses = process.argv[2] === "--pauses";
const transcriptPath = process.argv[pauses ? 3 : 2];
const bytesPerSecond = 16_000 * 2;

function normalize(text: string) {
  return text.normalize("NFKC").replace(/[\s\p{P}]/gu, "");
}

function check(text: string) {
  const actual = normalize(text);
  let pos = 0;
  assert.equal(expected.length, markers.length);
  const count = pauses ? 3 : markers.length;
  for (const [i, marker] of markers.slice(0, count).entries()) {
    assert(expected[i]?.includes(marker));
    const found = actual.indexOf(marker, pos);
    assert(found >= 0, `Missing or out of order at line ${i + 1}: ${marker}`);
    assert.equal(actual.lastIndexOf(marker), found, `Repeated marker at line ${i + 1}: ${marker}`);
    pos = found + marker.length;
  }
  const ratio = actual.length / normalize(expected.slice(0, count).join("")).length;
  assert(ratio >= 0.9 && ratio <= 1.1, `Unexpected transcript length: ${Math.round(ratio * 100)}%`);
  console.log(`All ${count} markers in order. Length ratio: ${Math.round(ratio * 100)}%.`);
}

// Quiet boundaries between the first three lines of long-ja.m4a, in ms.
// Add a pause after each line, including the last, in a single 36.21 s request.
function withPauses(pcm: Buffer) {
  const pause = Buffer.alloc(2 * bytesPerSecond);
  let start = 0;
  const parts = [10_320, 20_470, 30_210].flatMap((ms) => {
    const end = ms * bytesPerSecond / 1000;
    const line = pcm.subarray(start, end);
    start = end;
    return [line, pause];
  });
  return Buffer.concat(parts);
}

// afconvert can add metadata chunks. Use the recorder's canonical 44-byte header.
function recordingWav(wav: Buffer) {
  for (let offset = 12; offset + 8 <= wav.length;) {
    const dataSize = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (wav.toString("ascii", offset, offset + 4) === "data") {
      const duration = dataSize / bytesPerSecond;
      assert(duration >= 119 && duration <= 121 && start + dataSize <= wav.length, "Check fixture duration");
      const pcm = wav.subarray(start, start + dataSize);
      const samples = pauses ? withPauses(pcm) : pcm;
      const header = createWavHeader({ sampleRate: 16_000, channels: 1, bitDepth: 16, dataSize: samples.length });
      return Buffer.concat([Buffer.from(header), samples]);
    }
    offset = start + dataSize + (dataSize % 2);
  }
  assert.fail("No PCM data in decoded file");
}

if (transcriptPath) {
  check(readFileSync(transcriptPath, "utf8"));
} else {
  assert.equal(process.platform, "darwin", "Native speech recognition requires macOS");
  const dir = mkdtempSync(join(tmpdir(), "long-speech-"));
  try {
    const file = join(dir, "mic.wav");
    execFileSync("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", fixture + ".m4a", file]);
    writeFileSync(file, recordingWav(readFileSync(file)));
    // The direct helper check must not be rescued by the app's missing-edge retry.
    const text = pauses
      ? execFileSync(join(import.meta.dir, "../build/native/transcribe-audio"), [file, "--language", "ja-JP"], { encoding: "utf8" })
      : await transcribe(file, "ja");
    console.log(text);
    check(text);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
