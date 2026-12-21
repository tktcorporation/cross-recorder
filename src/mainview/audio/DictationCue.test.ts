import { afterEach, expect, it, vi } from "vitest";
import { playDictationCue } from "./DictationCue.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("discards suspended playback before a later gesture can start it", async () => {
  vi.useFakeTimers();
  const close = vi.fn();
  const createBuffer = vi.fn();
  vi.stubGlobal("AudioContext", class {
    state = "running";
    close = close;
    createBuffer = createBuffer;
    resume() { return new Promise<void>((resolve) => setTimeout(resolve, 300)); }
  });
  playDictationCue("start");
  await vi.advanceTimersByTimeAsync(150);
  expect(close).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(300);
  expect(createBuffer).not.toHaveBeenCalled();
});
