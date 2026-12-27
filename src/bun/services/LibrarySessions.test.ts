import { afterEach, expect, it, vi } from "vitest";
import type { LibraryAudio } from "./LibraryAudio.js";
import { LibrarySessions } from "./LibrarySessions.js";

function setup() {
  const opening = Promise.withResolvers<LibraryAudio>();
  const download = Promise.withResolvers<{ filePath: string }>();
  const encode = vi.fn(() => download.promise);
  const library = new LibrarySessions(() => opening.promise, encode);
  const close = vi.fn(async () => {});
  const read = vi.fn(async (_start: number, frames: number) => Buffer.alloc(frames * 4, 3));
  const track = { trackKind: "system" as const, channels: 2, rate: 48000, frames: 120000, peaks: [0.5, 1] };
  const audio: LibraryAudio = { tracks: [{ ...track, read }], failed: ["mic"], close };
  return { library, opening, download, audio, close, read, track, encode };
}

afterEach(() => { vi.useRealTimers(); });

it("polls for metadata and reads at most two seconds of PCM per request", async () => {
  const { library, opening, audio, read, track, close } = setup();
  const { id } = library.openPlayback("rec");
  expect(library.busy("rec")).toBe(true);
  expect(library.playbackStatus(id)).toBeNull();
  expect(library.hasActiveExport()).toBe(false);
  opening.resolve(audio);
  await opening.promise;
  expect(library.playbackStatus(id)).toEqual({ tracks: [track], failed: ["mic"] });
  for (const start of [-1, NaN, 1.2, 120001]) {
    await expect(library.readPlayback(id, "system", start)).rejects.toThrow("range");
  }
  await expect(library.readPlayback(id, "mic", 0)).rejects.toThrow("range");
  await library.readPlayback(id, "system", 200);
  expect(await library.readPlayback(id, "system", 119999)).toEqual({ data: "AwMDAw==" });
  expect(await library.readPlayback(id, "system", 120000)).toEqual({ data: "" });
  expect(read.mock.calls).toEqual([[200, 96000], [119999, 1]]);
  library.release(id);
  library.dispose();
  expect(close).toHaveBeenCalledTimes(1);
  expect(library.busy("rec")).toBe(false);
  expect(() => library.playbackStatus(id)).toThrow("expired");
});

it("closes readers that finish opening after cancellation or shutdown", async () => {
  const { library, opening, audio, close } = setup();
  const { id } = library.openPlayback("first");
  library.release(id);
  library.openPlayback("second");
  library.dispose();
  opening.resolve(audio);
  await opening.promise;
  expect(close).toHaveBeenCalledTimes(2);
});

it("renews paused players and closes abandoned ones", async () => {
  vi.useFakeTimers();
  const { library, opening, audio, close } = setup();
  const paused = library.openPlayback("rec");
  const abandoned = library.openPlayback("rec");
  opening.resolve(audio);
  await opening.promise;
  vi.advanceTimersByTime(120000);
  library.playbackStatus(paused.id);
  vi.advanceTimersByTime(120000);
  expect(close).toHaveBeenCalledTimes(1);
  await expect(library.readPlayback(abandoned.id, "system", 0)).rejects.toThrow("Library session expired.");
  expect(library.busy("rec")).toBe(true);
  vi.advanceTimersByTime(60000);
  expect(close).toHaveBeenCalledTimes(2);
  expect(library.busy("rec")).toBe(false);
});

it("shares an active export and retains its result briefly without blocking audio retention", async () => {
  vi.useFakeTimers();
  const { library, download, encode } = setup();
  const { id } = library.startMp3("rec");
  expect(library.startMp3("rec")).toEqual({ id });
  expect(encode).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(600000);
  expect(library.busy("rec")).toBe(true);
  expect(library.mp3Status(id)).toBeNull();
  expect(library.hasActiveExport()).toBe(true);
  download.resolve({ filePath: "clip.mp3" });
  await download.promise;
  expect(library.busy("rec")).toBe(false);
  expect(library.mp3Status(id)).toEqual({ filePath: "clip.mp3" });
  expect(library.hasActiveExport()).toBe(false);
  vi.advanceTimersByTime(180000);
  expect(() => library.mp3Status(id)).toThrow("expired");
});

it("reports background failures through polling without exposing paths", async () => {
  const { library, opening, download } = setup();
  const player = library.openPlayback("rec");
  const exportJob = library.startMp3("rec");
  opening.reject(new Error("/private/audio.wav"));
  download.reject(new Error("/private/clip.mp3"));
  await Promise.resolve();
  expect(library.busy("rec")).toBe(false);
  expect(() => library.playbackStatus(player.id)).toThrow(/^Could not open recording\.$/);
  expect(() => library.mp3Status(exportJob.id)).toThrow(/^Could not export MP3\.$/);
  expect(library.hasActiveExport()).toBe(false);
  library.dispose();
});
