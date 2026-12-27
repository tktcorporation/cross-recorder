import { PLAYBACK_SECONDS, type PlaybackInfo } from "../../shared/libraryAudio.js";
import type { TrackKind } from "../../shared/types.js";
import type { LibraryAudio } from "./LibraryAudio.js";

const IDLE_MS = 3 * 60_000;

type Session<T> = {
  recordingId: string;
  result: T | Error | null;
  timer?: ReturnType<typeof setTimeout>;
};

type Download = { filePath: string };

function status<T>(session: Session<T> | undefined) {
  if (!session) throw new Error("Library session expired.");
  if (session.result instanceof Error) throw session.result;
  return session.result;
}

// Opening compact audio and encoding MP3 can outlive a single RPC request.
// Keep file handles in Bun and expose only a short-lived ID to the renderer.
export class LibrarySessions {
  private players = new Map<string, Session<LibraryAudio>>();
  private downloads = new Map<string, Session<Download>>();

  constructor(
    private open: (recordingId: string) => Promise<LibraryAudio>,
    private encode: (recordingId: string) => Promise<Download>,
  ) {}

  busy(recordingId: string) {
    for (const session of this.players.values()) {
      if (session.recordingId === recordingId && !(session.result instanceof Error)) return true;
    }
    return this.activeExport(recordingId) !== undefined;
  }

  hasActiveExport() {
    for (const session of this.downloads.values()) {
      if (session.result === null) return true;
    }
    return false;
  }

  activeExport(recordingId: string) {
    for (const [id, session] of this.downloads) {
      if (session.recordingId === recordingId && !session.result) return id;
    }
    return undefined;
  }

  private renew(id: string, session: Session<LibraryAudio>) {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => this.release(id), IDLE_MS).unref();
  }

  openPlayback(recordingId: string) {
    const id = crypto.randomUUID();
    const session: Session<LibraryAudio> = { recordingId, result: null };
    this.players.set(id, session);
    this.renew(id, session);
    void this.open(recordingId).then(
      (audio) => {
        if (this.players.has(id)) session.result = audio;
        else this.closeAudio(audio); // Cancelled while preparing.
      },
      (cause) => { session.result = new Error("Could not open recording.", { cause }); },
    );
    return { id };
  }

  private player(id: string) {
    const session = this.players.get(id);
    if (session) this.renew(id, session);
    return status(session);
  }

  playbackStatus(id: string): PlaybackInfo | null {
    const audio = this.player(id);
    if (!audio) return null;
    return {
      tracks: audio.tracks.map(({ trackKind, channels, rate, frames, peaks }) => ({
        trackKind, channels, rate, frames, peaks,
      })),
      failed: audio.failed,
    };
  }

  async readPlayback(id: string, kind: TrackKind, start: number) {
    const track = this.player(id)?.tracks.find((item) => item.trackKind === kind);
    if (!track || !Number.isSafeInteger(start) || start < 0 || start > track.frames) {
      throw new Error("Invalid playback range.");
    }
    const frames = Math.min(track.rate * PLAYBACK_SECONDS, track.frames - start);
    if (!frames) return { data: "" };
    const pcm = await track.read(start, frames).catch((cause) => {
      throw new Error("Could not read recording.", { cause });
    });
    if (pcm.length !== frames * track.channels * 2) throw new Error("Incomplete playback data.");
    return { data: pcm.toString("base64") };
  }

  private closeAudio(audio: LibraryAudio) {
    void audio.close().catch(() => console.warn("[Library] Could not close playback audio."));
  }

  release(id: string) {
    const session = this.players.get(id);
    if (!session) return;
    this.players.delete(id);
    clearTimeout(session.timer);
    if (session.result && !(session.result instanceof Error)) this.closeAudio(session.result);
  }

  startMp3(recordingId: string) {
    const active = this.activeExport(recordingId);
    if (active) return { id: active };
    const id = crypto.randomUUID();
    const session: Session<Download> = { recordingId, result: null };
    this.downloads.set(id, session);
    const finish = (result: Download | Error) => {
      if (!this.downloads.has(id)) return;
      session.result = result;
      session.timer = setTimeout(() => this.downloads.delete(id), IDLE_MS).unref();
    };
    void this.encode(recordingId).then(finish, (cause) => finish(new Error("Could not export MP3.", { cause })));
    return { id };
  }

  mp3Status(id: string) {
    return status(this.downloads.get(id));
  }

  dispose() {
    for (const id of this.players.keys()) this.release(id);
    for (const session of this.downloads.values()) clearTimeout(session.timer);
    this.downloads.clear();
  }
}
