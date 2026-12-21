import { afterAll, afterEach, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { copyFile, link } from "node:fs/promises";
import { saveMp3Download } from "./FileService.js";
import { DOWNLOADS_DIR } from "../../shared/constants.js";
import { encodeMp3 } from "../../mainview/audio/AudioExporter.js";
import { openLibraryAudio } from "./LibraryAudio.js";
import { exportLibraryMp3 } from "./LibraryMp3.js";

const home = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  return mkdtempSync(join(tmpdir(), "library-mp3-"));
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, link: vi.fn(actual.link), copyFile: vi.fn(actual.copyFile) };
});
vi.mock("node:os", () => ({ homedir: () => home }));
vi.mock("./LibraryAudio.js", () => ({ openLibraryAudio: vi.fn() }));
vi.mock("./RecordingManager.js", () => ({
  readMetadataFile: () => [{ id: "id", fileName: "my/meeting" }],
}));

const downloads = join(home, DOWNLOADS_DIR);
afterEach(() => rmSync(downloads, { recursive: true, force: true }));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function track(trackKind: "mic" | "system", frames: number, samples: number[]) {
  const frame = Buffer.alloc(samples.length * 2);
  samples.forEach((value, channel) => frame.writeInt16LE(value, channel * 2));
  return {
    trackKind, frames, rate: 48000, channels: samples.length,
    read: vi.fn(async (start: number, count: number) =>
      Buffer.alloc(Math.max(0, Math.min(frames - start, count)) * frame.length, frame)),
  };
}

it("streams aligned mono and stereo, clips peaks and preserves the longer tail", async () => {
  mkdirSync(downloads);
  const existing = join(downloads, "my_meeting.mp3");
  writeFileSync(existing, "keep");
  const length = 40001;
  const mic = track("mic", 19000, [-16000]);
  const system = track("system", length, [-20000, -1000]);
  const close = vi.fn(async () => {});
  vi.mocked(openLibraryAudio).mockResolvedValueOnce({ tracks: [mic, system], failed: [], close });

  const { filePath } = await exportLibraryMp3("id");
  expect(close).toHaveBeenCalledOnce();
  expect(system.read.mock.calls.length).toBeGreaterThan(1);
  expect(filePath).toBe(join(downloads, "my_meeting (1).mp3"));
  expect(readFileSync(existing, "utf8")).toBe("keep");
  const expected = encodeMp3({
    length, numberOfChannels: 2, sampleRate: 48000,
    getChannelData: (channel) => new Float32Array(length)
      .fill((channel ? -1000 : -20000) / 32768)
      .fill((channel ? -17000 : -32768) / 32768, 0, mic.frames),
  });
  expect(readFileSync(filePath).equals(expected)).toBe(true);
});

it("refuses a partial mix and closes surviving tracks", async () => {
  const close = vi.fn(async () => {});
  vi.mocked(openLibraryAudio).mockResolvedValueOnce({
    tracks: [track("mic", 100, [0])], failed: ["system"], close,
  });
  await expect(exportLibraryMp3("id")).rejects.toThrow("system");
  expect(close).toHaveBeenCalledOnce();
  expect(readdirSync(downloads)).toEqual([]);
});

it("discards temporary MP3 data after a later read fails on a long recording", async () => {
  const mic = track("mic", 48000 * 3600, [0]);
  mic.read.mockImplementation(async (start, count) => {
    if (start) throw new Error("read failed");
    expect(count).toBeLessThanOrEqual(48000 * 10);
    return Buffer.alloc(count * 2);
  });
  const close = vi.fn(async () => {});
  vi.mocked(openLibraryAudio).mockResolvedValueOnce({ tracks: [mic], failed: [], close });
  await expect(exportLibraryMp3("id")).rejects.toThrow("read failed");
  expect(close).toHaveBeenCalledOnce();
  expect(readdirSync(downloads)).toEqual([]);
});

it("copies exclusively when Downloads lacks hard links, retrying name collisions", async () => {
  mkdirSync(downloads);
  const existing = join(downloads, "meeting.mp3");
  writeFileSync(existing, "keep");
  const unsupported = Object.assign(new Error("Unsupported"), { code: "ENOTSUP" });
  vi.mocked(link).mockRejectedValueOnce(unsupported).mockRejectedValueOnce(unsupported);
  const { filePath } = await saveMp3Download("meeting", (file) => file.writeFile("new"));
  expect(filePath).toBe(join(downloads, "meeting (1).mp3"));
  expect(readFileSync(existing, "utf8")).toBe("keep");
  expect(readFileSync(filePath, "utf8")).toBe("new");
  expect(readdirSync(downloads)).toHaveLength(2);
});

it("removes staging data when the exclusive copy fails", async () => {
  vi.mocked(link).mockRejectedValueOnce(Object.assign(new Error("Unsupported"), { code: "EPERM" }));
  vi.mocked(copyFile).mockRejectedValueOnce(new Error("Disk full"));
  await expect(saveMp3Download("meeting", (file) => file.writeFile("new"))).rejects.toThrow("Disk full");
  expect(readdirSync(downloads)).toEqual([]);
});
