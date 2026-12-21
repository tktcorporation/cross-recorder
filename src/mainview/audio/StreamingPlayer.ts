import { PLAYBACK_SECONDS, type PlaybackInfo } from "@shared/libraryAudio.js";
import type { TrackKind } from "@shared/types.js";

type Track = PlaybackInfo["tracks"][number];

function decode(ctx: AudioContext, track: Track, start: number, encoded: string): AudioBuffer {
  const { channels, rate } = track;
  const frames = Math.min(rate * PLAYBACK_SECONDS, track.frames - start);
  const pcm = atob(encoded);
  if (pcm.length !== frames * channels * 2) throw new Error("Unexpected playback block size");

  const buffer = ctx.createBuffer(channels, frames, rate);
  for (let channel = 0; channel < channels; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let i = 0, pos = channel * 2; i < frames; i++, pos += channels * 2) {
      const sample = pcm.charCodeAt(pos) | (pcm.charCodeAt(pos + 1) << 8);
      samples[i] = ((sample << 16) >> 16) / 32768;
    }
  }
  return buffer;
}

/** One playing block and one prefetch, regardless of recording length. */
export class StreamingPlayer {
  readonly duration: number;
  onEnded: (() => void) | null = null;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private state: "paused" | "playing" | "disposed" = "paused";
  private speed = 1;
  private generation = 0;
  private loading = false;
  private queued = 0;
  private offset = 0;
  private scheduledUntil = 0;
  private contextEnd = 0;

  constructor(
    private readonly ctx: AudioContext,
    private readonly info: PlaybackInfo,
    private readonly read: (kind: TrackKind, startFrame: number) => Promise<string>,
    private readonly onError: (error: unknown) => void,
    private readonly onBlock: (kind: TrackKind, startFrame: number, buffer: AudioBuffer) => void,
  ) {
    this.duration = Math.max(0, ...info.tracks.map((t) => t.frames / t.rate));
  }

  get playing(): boolean {
    return this.state === "playing";
  }

  get currentTime(): number {
    if (!this.playing) return this.offset;
    const remaining = Math.max(0, this.contextEnd - this.ctx.currentTime);
    return Math.max(this.offset, this.scheduledUntil - remaining * this.speed);
  }

  get rate(): number {
    return this.speed;
  }

  setRate(rate: number): void {
    if (!Number.isFinite(rate) || rate <= 0 || rate === this.speed) return;
    const position = this.currentTime;
    this.speed = rate;
    if (this.playing) this.play(position);
  }

  skip(seconds: number): void {
    this.seek(this.currentTime + seconds);
  }

  seek(time: number): void {
    if (!Number.isFinite(time)) return;
    if (this.playing) this.play(time);
    else this.offset = Math.max(0, Math.min(time, this.duration));
  }

  play(fromOffset = this.offset): void {
    if (!this.duration || this.state === "disposed" || !Number.isFinite(fromOffset)) return;
    this.pause();
    this.offset = Math.max(0, Math.min(fromOffset, this.duration));
    if (this.offset === this.duration) {
      this.onEnded?.();
      return;
    }

    this.state = "playing";
    this.scheduledUntil = this.offset;
    this.contextEnd = 0;
    const generation = this.generation;
    // Resume inside the user gesture, before waiting for RPC.
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch((error) => this.fail(generation, error));
    }
    this.fill();
  }

  pause(): void {
    if (!this.playing) return;
    this.offset = this.currentTime;
    this.state = "paused";
    this.generation++;
    this.queued = 0;
    for (const source of this.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
  }

  dispose(): void {
    this.pause();
    this.state = "disposed";
    this.onEnded = null;
  }

  private fail(generation: number, error: unknown): void {
    if (generation !== this.generation) return;
    this.pause();
    this.onError(error);
  }

  private fill(): void {
    // Coalesce repeated seeks while a previous RPC is still in flight.
    if (!this.playing || this.loading || this.queued >= 2) return;
    if (this.scheduledUntil >= this.duration) {
      if (!this.queued) {
        this.pause();
        this.offset = this.duration;
        this.onEnded?.();
      }
      return;
    }
    const generation = this.generation;
    this.loading = true;
    void this.load(generation, this.scheduledUntil)
      .catch((error) => this.fail(generation, error))
      .finally(() => {
        this.loading = false;
        this.fill();
      });
  }

  private async load(generation: number, offset: number): Promise<void> {
    const active = this.info.tracks
      .map((track) => ({ track, start: Math.round(offset * track.rate) }))
      .filter(({ track, start }) => start < track.frames);
    const data = await Promise.all(active.map(({ track, start }) => this.read(track.trackKind, start)));
    if (generation !== this.generation) return;
    if (!active.length) {
      this.scheduledUntil = this.duration;
      return;
    }

    const nodes = active.map(({ track, start }, i) => {
      const buffer = decode(this.ctx, track, start, data[i]!);
      this.onBlock(track.trackKind, start, buffer);
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = this.speed;
      return source;
    });
    if (generation !== this.generation) return;
    for (const source of nodes) source.connect(this.ctx.destination);

    // After a stall re-anchor the clock at the first unheard frame.
    const now = this.ctx.currentTime;
    if (now >= this.contextEnd) this.offset = offset;
    const when = Math.max(now, this.contextEnd);
    this.scheduledUntil = Math.min(this.duration, offset + PLAYBACK_SECONDS);
    this.contextEnd = when + (this.scheduledUntil - offset) / this.speed;
    this.queued++;
    let remaining = nodes.length;
    for (const source of nodes) {
      source.onended = () => {
        if (generation !== this.generation || !this.sources.delete(source)) return;
        source.disconnect();
        if (--remaining === 0) {
          this.queued--;
          this.fill();
        }
      };
      source.start(when);
      this.sources.add(source);
    }
  }
}
