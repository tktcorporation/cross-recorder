import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RecordingMetadata } from "@shared/types.js";
import { useTrackPlayback } from "./useTrackPlayback.js";

const { effects, request } = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  request: {
    openPlayback: vi.fn(),
    closePlayback: vi.fn(),
    playbackStatus: vi.fn(),
    readPlayback: vi.fn(),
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
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  request.openPlayback.mockResolvedValue({ id: "player" });
  request.closePlayback.mockResolvedValue(undefined);
  request.playbackStatus.mockResolvedValue(null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(audioStorage?: RecordingMetadata["audioStorage"]) {
  const controls = useTrackPlayback({ id: "session", audioStorage } as RecordingMetadata, false);
  const cleanups = effects.map((run) => run());
  return Object.assign(() => cleanups.forEach((cleanup) => cleanup?.()), controls);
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
  expect(request.playbackStatus).toHaveBeenCalledTimes(2);
  expect(request.playbackStatus).toHaveBeenLastCalledWith({ id: "player" });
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

it("shares one reopen across both tracks and retries a failed range only once", async () => {
  request.openPlayback.mockResolvedValueOnce({ id: "expired" }).mockResolvedValue({ id: "new" });
  request.playbackStatus.mockResolvedValue({
    tracks: ["mic", "system"].map((trackKind) => ({ trackKind, channels: 1, rate: 8000, frames: 80_000 })),
    failed: [],
  });
  request.readPlayback.mockRejectedValue(new Error("Unavailable"));
  const player = mount();
  await vi.advanceTimersByTimeAsync(1);
  player.seek(0.75);
  player.playPause();
  await vi.advanceTimersByTimeAsync(1000);
  expect(request.openPlayback).toHaveBeenCalledTimes(2);
  expect(request.readPlayback.mock.calls).toEqual(["expired", "new"].flatMap((id) =>
    ["mic", "system"].map((trackKind) => [{ id, trackKind, startFrame: 60_000 }]),
  ));
  expect(request.closePlayback.mock.calls).toEqual([[{ id: "expired" }], [{ id: "new" }]]);
  player();
});

it("plays both tracks from a transcript timestamp and follows a new timestamp while loading", async () => {
  request.playbackStatus.mockResolvedValue({
    tracks: ["mic", "system"].map((trackKind) => ({ trackKind, channels: 1, rate: 8000, frames: 80_000 })),
    failed: [],
  });
  request.readPlayback.mockResolvedValue({ data: "" });
  const player = mount();
  await vi.advanceTimersByTimeAsync(1);
  player.seek(0.75);
  player.playFrom(10);
  await vi.advanceTimersByTimeAsync(1);
  expect(request.readPlayback).not.toHaveBeenCalled();

  player.playFrom(2.125);
  player.playFrom(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(request.readPlayback.mock.calls).toEqual([17_000, 0].flatMap((startFrame) =>
    ["mic", "system"].map((trackKind) => [{ id: "player", trackKind, startFrame }]),
  ));
  player();
});
