import { describe, expect, it, vi } from "vitest";
import type { PlaybackInfo } from "@shared/libraryAudio.js";
import type { TrackKind } from "@shared/types.js";
import { StreamingPlayer } from "./StreamingPlayer.js";

const mic = { trackKind: "mic", channels: 1, rate: 4, frames: 3600 * 4 } as const;
const system = { trackKind: "system", channels: 2, rate: 8, frames: 10 } as const;
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setup(tracks: PlaybackInfo["tracks"] = [mic]) {
  const createBufferSource = () => ({
    start: vi.fn(),
    stop: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    playbackRate: { value: 1 },
    onended: null as (() => void) | null,
  });
  const sources: ReturnType<typeof createBufferSource>[] = [];
  const ctx = {
    currentTime: 10,
    state: "suspended",
    resume: vi.fn(async () => { ctx.state = "running"; }),
    createBufferSource() {
      const source = createBufferSource();
      sources.push(source);
      return source;
    },
    createBuffer(channels: number, frames: number) {
      const data = Array.from({ length: channels }, () => new Float32Array(frames));
      return { getChannelData: (i: number) => data[i] };
    },
  };
  const read = vi.fn(async (kind: TrackKind, start: number) => {
    const { channels, rate, frames } = tracks.find((t) => t.trackKind === kind)!;
    const count = channels * Math.min(2 * rate, frames - start);
    return btoa("\x00\x80\x00\x40".repeat(count).slice(0, count * 2));
  });
  const error = vi.fn();
  const block = vi.fn();
  const player = new StreamingPlayer(ctx as unknown as AudioContext, { tracks, failed: [] }, read, error, block);
  const ended = vi.fn();
  player.onEnded = ended;
  return { player, ctx, sources, read, block, error, ended };
}

describe("StreamingPlayer", () => {
  it("starts tracks together, deinterleaves signed PCM16 and bounds lookahead for an hour", async () => {
    const { player, ctx, sources, read, block } = setup([mic, system]);
    expect(player.duration).toBe(3600);
    player.play();
    expect(ctx.resume).toHaveBeenCalledOnce();
    await flush();
    expect(read.mock.calls).toEqual([["mic", 0], ["system", 0], ["mic", 8]]);
    const stereo = block.mock.calls[1]![2];
    expect(stereo.getChannelData(0)[0]).toBe(-1);
    expect(stereo.getChannelData(1)[0]).toBe(0.5);
    expect(sources.map((s) => s.start.mock.calls[0]![0])).toEqual([10, 10, 12]);
    sources[1]!.onended!();
    expect(read).toHaveBeenCalledTimes(3);
    ctx.currentTime = 12;
    sources[0]!.onended!();
    await flush();
    expect(read).toHaveBeenCalledTimes(4);
    expect(read).toHaveBeenLastCalledWith("mic", 16);
    expect(sources[0]!.disconnect).toHaveBeenCalledOnce();
    player.dispose();
  });

  it("freezes the playhead through a slow read and ends once after the partial tail", async () => {
    const { player, ctx, sources, read, ended } = setup([{ ...mic, frames: 10 }]);
    let finish!: (data: string) => void;
    read.mockResolvedValueOnce(btoa("0".repeat(16)))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    player.play();
    await flush();
    ctx.currentTime = 20;
    sources[0]!.onended!();
    expect(player.currentTime).toBe(2);
    expect(player.playing).toBe(true);
    finish(btoa("0000"));
    await flush();
    expect(sources[1]!.start).toHaveBeenCalledWith(20);
    ctx.currentTime = 20.25;
    expect(player.currentTime).toBe(2.25);
    ctx.currentTime = 20.5;
    const end = sources[1]!.onended!;
    end();
    end();
    expect(ended).toHaveBeenCalledOnce();
    expect(player.playing).toBe(false);
    expect(player.currentTime).toBe(2.5);
  });

  it("restarts at the audible frame on rate change, skip, pause and resume", async () => {
    const { player, ctx, sources, read, ended } = setup();
    player.play(5);
    await flush();
    const stale = sources[0]!.onended!;
    ctx.currentTime = 11;
    player.setRate(2);
    stale();
    await flush();
    expect(sources[0]!.stop).toHaveBeenCalledOnce();
    expect(sources[1]!.stop).toHaveBeenCalledOnce();
    expect(read.mock.calls[2]).toEqual(["mic", 24]);
    expect(sources[2]!.playbackRate.value).toBe(2);
    expect(sources[3]!.start).toHaveBeenCalledWith(12);
    ctx.currentTime = 11.5;
    expect(player.currentTime).toBe(7);
    player.skip(-3);
    await flush();
    expect(read.mock.calls[4]).toEqual(["mic", 16]);
    player.pause();
    ctx.currentTime = 50;
    expect(player.currentTime).toBe(4);
    player.play();
    await flush();
    expect(read.mock.calls[6]).toEqual(["mic", 16]);
    expect(ended).not.toHaveBeenCalled();
    player.seek(Infinity);
    player.seek(3601);
    expect(ended).toHaveBeenCalledOnce();
    expect(player.currentTime).toBe(3600);
  });

  it("coalesces seeks, ignores stale failures and discards reads after disposal", async () => {
    const { player, read, error, block } = setup();
    read.mockRejectedValueOnce(new Error("stale"));
    player.play();
    player.seek(5);
    player.seek(3);
    await flush();
    expect(read.mock.calls).toEqual([["mic", 0], ["mic", 12], ["mic", 20]]);
    player.seek(2);
    player.dispose();
    await flush();
    expect(block).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
  });

  it("stops and reports a malformed block", async () => {
    const { player, read, error, sources } = setup();
    read.mockResolvedValueOnce("");
    player.play();
    await flush();
    expect(player.playing).toBe(false);
    expect(error).toHaveBeenCalledOnce();
    expect(sources).toHaveLength(0);
  });

  it("reports a rejected resume and ignores its outstanding read", async () => {
    const { player, ctx, error, block } = setup();
    const rejection = new Error("resume failed");
    ctx.resume.mockRejectedValueOnce(rejection);
    player.play();
    await flush();
    expect(player.playing).toBe(false);
    expect(error).toHaveBeenCalledWith(rejection);
    expect(block).not.toHaveBeenCalled();
  });
});
