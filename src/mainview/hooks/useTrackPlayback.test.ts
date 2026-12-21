import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RecordingMetadata } from "@shared/types.js";
import { useTrackPlayback } from "./useTrackPlayback.js";

const { effects, request } = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  request: {
    openPlayback: vi.fn(),
    closePlayback: vi.fn(),
    playbackStatus: vi.fn(),
    keepRecordingAudioAvailable: vi.fn(),
    getPlaybackData: vi.fn(),
  },
}));

vi.mock("./useRpc.js", () => ({ useRpc: () => ({ request }) }));
vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void | (() => void)) => { effects.push(effect); },
  useMemo: (factory: () => unknown) => factory(),
  useState: (initial: unknown) => [initial, vi.fn()],
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  effects.length = 0;
  vi.stubGlobal("AudioContext", class { close() {} });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  request.openPlayback.mockResolvedValue({ id: "player" });
  request.closePlayback.mockResolvedValue(undefined);
  request.playbackStatus.mockResolvedValue(null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(audioStorage?: RecordingMetadata["audioStorage"]) {
  useTrackPlayback({ id: "session", audioStorage } as RecordingMetadata, false);
  const cleanups = effects.map((run) => run());
  return () => cleanups.forEach((cleanup) => cleanup?.());
}

it("releases a session that opens after the card is closed", async () => {
  const close = mount();
  close();
  await vi.advanceTimersByTimeAsync(1000);
  expect(request.closePlayback).toHaveBeenCalledWith({ id: "player" });
  expect(request.playbackStatus).not.toHaveBeenCalled();
});

it("stops polling compact audio when the card is closed during preparation", async () => {
  const close = mount("compact");
  await vi.advanceTimersByTimeAsync(260);
  expect(request.playbackStatus).toHaveBeenCalledTimes(2);
  close();
  await vi.advanceTimersByTimeAsync(1000);
  expect(request.playbackStatus).toHaveBeenCalledTimes(2);
  expect(request.closePlayback).toHaveBeenCalledTimes(1);
});

it("renews paused legacy playback without requesting whole files", async () => {
  request.playbackStatus.mockResolvedValue({
    tracks: [{ trackKind: "mic", channels: 1, rate: 8000, frames: 8000 }], failed: [],
  });
  const close = mount();
  await vi.advanceTimersByTimeAsync(30_001);
  close();
  await vi.advanceTimersByTimeAsync(30_001);
  expect(request.keepRecordingAudioAvailable).toHaveBeenCalledTimes(2);
  expect(request.getPlaybackData).not.toHaveBeenCalled();
  expect(request.closePlayback).toHaveBeenCalledTimes(1);
});

it.each(["expiring", "expired"] as const)("never opens %s audio", async (storage) => {
  const close = mount(storage);
  await vi.advanceTimersByTimeAsync(1000);
  close();
  expect(request.openPlayback).not.toHaveBeenCalled();
  expect(request.keepRecordingAudioAvailable).not.toHaveBeenCalled();
});
