import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { APP_DATA_DIR, RECORDINGS_DIR } from "../../shared/constants.js";
import { openLibraryAudio } from "./LibraryAudio.js";
import * as wave from "./PcmWave.js";
import { pcmWaveHeader } from "./PcmWave.js";

const home = await vi.hoisted(async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const os = await vi.importActual<typeof import("node:os")>("node:os");
  const path = await vi.importActual<typeof import("node:path")>("node:path");
  return fs.mkdtempSync(path.join(os.tmpdir(), "library-audio-"));
});
vi.mock("node:os", () => ({ homedir: () => home }));
vi.mock("./MacAudioCodec.js", () => ({
  COMPACT_AUDIO_EXT: ".m4a",
  encodeCompactAudio: vi.fn(),
  async decodeCompactAudio<T>(input: string, useWave: (file: string) => Promise<T>) {
    fs.copyFileSync(input, decoded);
    try {
      return await useWave(decoded);
    } finally {
      fs.unlinkSync(decoded);
    }
  },
}));

const root = join(home, APP_DATA_DIR, RECORDINGS_DIR);
const directory = join(root, "meeting");
const decoded = join(home, "decoded.wav");
const mic = join(directory, "mic.wav");
const system = join(directory, "system.wav");
const pcm = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
function index(overrides = {}) {
  fs.writeFileSync(join(root, "recordings.json"), JSON.stringify([{
    id: "id", fileName: "meeting", filePath: directory,
    tracks: [{ trackKind: "mic", filePath: mic }, { trackKind: "system", filePath: system }],
    ...overrides,
  }]));
}
beforeEach(() => {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(mic, Buffer.concat([pcmWaveHeader(1, 16000, pcm.length), pcm]));
  fs.writeFileSync(system, Buffer.concat([pcmWaveHeader(2, 48000, pcm.length), pcm]));
  index();
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

it("reads bounded frame ranges independently, including seeks and EOF", async () => {
  const audio = await openLibraryAudio("id");
  const [voice, desktop] = audio.tracks;
  if (!voice || !desktop) throw new Error("Missing track");
  expect(audio.failed).toEqual([]);
  expect(voice).toMatchObject({ frames: 4, channels: 1, rate: 16000 });
  expect(desktop).toMatchObject({ frames: 2, channels: 2, rate: 48000 });
  expect(await desktop.read(1, 3)).toEqual(pcm.subarray(4));
  expect(await desktop.read(0, 1)).toEqual(pcm.subarray(0, 4));
  expect(await voice.read(1, 2)).toEqual(pcm.subarray(2, 6));
  expect(await voice.read(5, 1)).toHaveLength(0);
  await expect(voice.read(0, 160001)).rejects.toThrow(RangeError);
  await expect(voice.read(-1, 1)).rejects.toThrow(RangeError);
  await expect(voice.read(0.1, 1)).rejects.toThrow(RangeError);
  await audio.close();
  await expect(voice.read(0, 1)).rejects.toThrow();
});

it("reads legacy single files as mic audio", async () => {
  const filePath = join(root, "old.wav");
  fs.renameSync(system, filePath);
  index({ filePath, fileName: "old.wav", tracks: undefined });
  const audio = await openLibraryAudio("id");
  expect(audio.tracks).toMatchObject([{ trackKind: "mic", channels: 2 }]);
  await audio.close();
});

it.skipIf(process.platform === "win32")("reads unlinked decoder output until close and reports a damaged source", async () => {
  const compact = join(directory, `system.${crypto.randomUUID()}.m4a`);
  fs.renameSync(system, compact);
  fs.writeFileSync(mic, "invalid");
  index({ audioStorage: "compact", tracks: [{ trackKind: "mic", filePath: mic }, { trackKind: "system", filePath: compact }] });
  const audio = await openLibraryAudio("id");
  expect(audio.failed).toEqual(["mic"]);
  expect(fs.existsSync(decoded)).toBe(false);
  expect(await audio.tracks[0]?.read(1, 1)).toEqual(pcm.subarray(4));
  await Promise.all([audio.close(), audio.close()]);
  await expect(audio.tracks[0]?.read(1, 1)).rejects.toThrow();
});

it("rejects expired, unknown and missing recordings", async () => {
  await expect(openLibraryAudio("unknown")).rejects.toThrow();
  index({ audioStorage: "expired" });
  await expect(openLibraryAudio("id")).rejects.toThrow();
  index();
  fs.unlinkSync(mic);
  fs.unlinkSync(system);
  await expect(openLibraryAudio("id")).rejects.toThrow("No playable audio");
});

it.skipIf(process.platform === "win32")("rejects symlinks to otherwise playable audio", async () => {
  const external = join(home, "outside.wav");
  fs.renameSync(mic, external);
  fs.symlinkSync(external, mic);
  fs.unlinkSync(system);
  await expect(openLibraryAudio("id")).rejects.toThrow("No playable audio");
});

it.skipIf(process.platform === "win32")("follows the metadata commit if compaction removes a WAV during opening", async () => {
  index({ tracks: [{ trackKind: "mic", filePath: mic }] });
  const opening = openLibraryAudio("id");
  const compact = join(directory, `mic.${crypto.randomUUID()}.m4a`);
  fs.renameSync(mic, compact);
  index({ audioStorage: "compact", tracks: [{ trackKind: "mic", filePath: compact }] });
  const audio = await opening;
  expect(await audio.tracks[0]?.read(0, 4)).toEqual(pcm);
  await audio.close();
  expect(fs.existsSync(decoded)).toBe(false);
});

it("does not follow parent directory references in metadata", async () => {
  const parent = root + "/..";
  fs.renameSync(mic, join(parent, "mic.wav"));
  index({ fileName: "..", filePath: parent, tracks: [{ trackKind: "mic", filePath: parent + "/mic.wav" }] });
  await expect(openLibraryAudio("id")).rejects.toThrow("Invalid recording directory");
});

it("previews both channels on the longest timeline before playback", async () => {
  const voice = Buffer.alloc(16000 * 2);
  voice.writeInt16LE(16384, voice.length - 2);
  const desktop = Buffer.alloc(24000 * 4);
  desktop.writeInt16LE(-32768, desktop.length - 2);
  fs.writeFileSync(mic, Buffer.concat([pcmWaveHeader(1, 16000, voice.length), voice]));
  fs.writeFileSync(system, Buffer.concat([pcmWaveHeader(2, 48000, desktop.length), desktop]));
  const audio = await openLibraryAudio("id");
  expect(audio.tracks[0]?.peaks?.at(-1)).toBe(0.5);
  expect(audio.tracks[1]?.peaks?.[127]).toBe(1);
  expect(audio.tracks[1]?.peaks?.slice(128)).toEqual(Array(128).fill(0));
  await audio.close();
});

it("keeps playable audio when a preview read fails", async () => {
  index({ tracks: [{ trackKind: "mic", filePath: mic }] });
  const read = vi.spyOn(wave, "readExactly").mockRejectedValueOnce(new Error("Preview unavailable"));
  const audio = await openLibraryAudio("id");
  read.mockRestore();
  expect(audio.tracks[0]?.peaks).toBeUndefined();
  expect(await audio.tracks[0]?.read(0, 4)).toEqual(pcm);
  await audio.close();
});
