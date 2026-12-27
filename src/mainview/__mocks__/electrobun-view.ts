/**
 * Vite dev server only. Keep recordings in this page's memory so the preview
 * exercises the real capture and playback paths without writing to disk.
 */
import { DEFAULT_RECORDING, DEFAULT_MEETING, normalizeShortcut } from "@shared/shortcuts.js";
import type { CrossRecorderRPC } from "@shared/rpc-schema.js";
import type { RecordingMetadata, TrackKind } from "@shared/types.js";
import { createWavHeader } from "../audio/WavEncoder.js";

type Requests = CrossRecorderRPC["bun"]["requests"];
type PreviewHandlers = {
  [K in keyof Requests]?: (params: Requests[K]["params"]) => Promise<Requests[K]["response"]>;
};
type PreviewTrack = { trackKind: TrackKind; channels: number; pcm: string[] };

const sessions = new Map<string, PreviewTrack[]>();
const recordings = new Map<string, RecordingMetadata>();
const files = new Map<string, string>();

const shortcuts = { recording: DEFAULT_RECORDING, meeting: DEFAULT_MEETING };
const previewControls = () => ({
  accelerator: shortcuts.recording,
  meetingAccelerator: shortcuts.meeting,
  meetingShortcutEnabled: false,
  meetingShortcutAvailable: false,
  shortcutAvailable: false,
  shortcutEnabled: false,
});

const requests: PreviewHandlers = {
  async copyDictationText({ text }) {
    await navigator.clipboard.writeText(text);
    return { success: true };
  },
  async revealRunningApp() {
    return { success: false };
  },
  async requestAccessibilityAccess() {
    return { success: false };
  },
  async requestDictationAccess() {
    return { success: false };
  },
  async getPermissionStatus() {
    return {};
  },
  async openPermissionSettings() {
    return { success: false };
  },
  async getDesktopControls() {
    return previewControls();
  },

  async setMeetingShortcut() {
    return previewControls();
  },

  async setPasteLastShortcut() {
    return previewControls();
  },

  async setShortcutKey({ target, accelerator }) {
    if (target === "pasteLast") return previewControls();
    const chord = normalizeShortcut(accelerator, globalThis.navigator?.platform?.startsWith("Mac") ?? false);
    if (!chord) throw new Error("Invalid shortcut. Choose a different key combination.");
    if (chord === shortcuts[target === "meeting" ? "recording" : "meeting"]) {
      throw new Error("Recording and meeting shortcuts must be different.");
    }
    shortcuts[target] = chord;
    return previewControls();
  },

  async setGlobalShortcut() {
    return previewControls();
  },

  async startRecordingSession({ sessionId, tracks }) {
    sessions.set(sessionId, tracks.map((track) => ({ ...track, pcm: [] })));
    return { success: true, filePath: sessionId };
  },

  async saveRecordingChunk({ sessionId, trackKind, pcmData }) {
    const track = sessions.get(sessionId)?.find((t) => t.trackKind === trackKind);
    if (!track) return { success: false, chunkSizeBytes: 0 };
    // Each chunk has its own base64 padding. Join only after decoding.
    const bytes = atob(pcmData);
    track.pcm.push(bytes);
    return { success: true, chunkSizeBytes: bytes.length };
  },

  async cancelRecording({ sessionId }) {
    return { success: sessions.delete(sessionId) };
  },

  async finalizeRecording({ sessionId, config, meeting }) {
    const session = sessions.get(sessionId);
    if (!session) throw new Error("Unknown preview session");

    let durationMs = 0;
    const { sampleRate, bitDepth } = config;
    const tracks = session.map(({ trackKind, channels, pcm }) => {
      const data = pcm.join("");
      const header = createWavHeader({ sampleRate, channels, bitDepth, dataSize: data.length });
      const fileName = `${trackKind}.wav`;
      const filePath = `${sessionId}/${fileName}`;
      files.set(filePath, btoa(String.fromCharCode(...new Uint8Array(header)) + data));
      const byteRate = sampleRate * channels * (bitDepth / 8);
      durationMs = Math.max(durationMs, Math.round(data.length * 1000 / byteRate));
      return { trackKind, channels, fileName, filePath, fileSizeBytes: header.byteLength + data.length };
    });

    const createdAt = new Date().toISOString();
    const recording = {
      id: sessionId,
      ...(meeting && { meeting }),
      fileName: createdAt.slice(0, 19).replace(/[:T]/g, "-"),
      filePath: sessionId,
      createdAt,
      tracks,
      config,
      durationMs,
      fileSizeBytes: tracks.reduce((sum, track) => sum + track.fileSizeBytes, 0),
    };
    recordings.set(sessionId, recording);
    sessions.delete(sessionId);
    return recording;
  },

  async getRecordings() {
    return [...recordings.values()].reverse();
  },

  async getPlaybackData({ filePath }) {
    const data = files.get(filePath);
    if (!data) throw new Error("Unknown preview track");
    return { data, mimeType: "audio/wav" };
  },

  async deleteRecording({ recordingId }) {
    const recording = recordings.get(recordingId);
    if (!recording) return { success: false };
    for (const track of recording.tracks) files.delete(track.filePath);
    return { success: recordings.delete(recordingId) };
  },
};

const fallback = async () => ({
  platform: "browser-preview",
  nativeSystemAudioAvailable: false,
  success: true,
  recordings: [],
  data: "",
  mimeType: "",
  version: "0.0.0-preview · Session only",
  channel: "dev",
  updateAvailable: false,
});

const rpcMock = {
  request: new Proxy(requests, {
    get: (target, key) => Reflect.get(target, key) ?? fallback,
  }),
  send: new Proxy({ quitApp: () => {} }, {
    get: (target, key) => Reflect.get(target, key) ?? fallback,
  }),
};

export class Electroview {
  static defineRPC() {
    return rpcMock;
  }
  constructor() {}
}

export default { Electroview };
