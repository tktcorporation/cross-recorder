import "./browser-sandbox";
import { PLAYBACK_SECONDS } from "@shared/libraryAudio.js";
import type { FloatingRPC } from "@shared/floating.js";
import type { CrossRecorderRPC } from "@shared/rpc-schema.js";
import { DEFAULT_PASTE_LAST } from "@shared/shortcuts.js";
import type { DesktopControls, RecordingMetadata, TranscriptionConfig } from "@shared/types.js";
import { createWavHeader } from "../../src/mainview/audio/WavEncoder";
import { bytesToBase64 } from "../../src/mainview/audio/AudioExporter";
import { desktop, overlay } from "./fixtures";

type Requests = CrossRecorderRPC["bun"]["requests"] & FloatingRPC["bun"]["requests"];
type RequestFixtures = {
  [K in keyof Requests]?: (params: Requests[K]["params"]) => Promise<Requests[K]["response"]>;
};
type Messages = CrossRecorderRPC["bun"]["messages"] & FloatingRPC["bun"]["messages"];
type MessageFixtures = { [K in keyof Messages]?: (params: Messages[K]) => void };

let recordings: RecordingMetadata[] = [];
export const unexpectedRpc: string[] = [];

type AudioState = "ready" | "loading" | "missing-system" | "unavailable" | "exporting" | "export-error" | "transcribing";
let audio: AudioState = "ready";
let desktopLibrary = false;
let controls: DesktopControls = desktop;
const defaultSpeech: TranscriptionConfig = { apiKey: "", apiBaseUrl: "", model: "", language: "en", useNative: true };
export let savedSpeech = defaultSpeech;
let requestOverrides: RequestFixtures = {};

export function resetRpc(
  history: RecordingMetadata[] = [],
  mode: "browser" | "desktop" = "browser",
  state: AudioState = "ready",
  overrides: RequestFixtures = {},
) {
  requestOverrides = overrides;
  audio = state;
  savedSpeech = defaultSpeech;
  desktopLibrary = mode === "desktop";
  controls = desktopLibrary ? {
    ...desktop, shortcutAvailable: true, shortcutEnabled: true,
    pasteLastAccelerator: DEFAULT_PASTE_LAST, pasteLastShortcutAvailable: true, pasteLastShortcutEnabled: false,
  } : desktop;
  recordings = structuredClone(history);
  unexpectedRpc.length = 0;
}

// Give the real decoder and waveform renderer deterministic, synthetic PCM.
function sampleAudio(durationMs: number, system: boolean) {
  const sampleRate = 8000;
  const dataSize = durationMs * sampleRate / 1000 * 2;
  const wav = new Uint8Array(44 + dataSize);
  wav.set(new Uint8Array(createWavHeader({ channels: 1, bitDepth: 16, sampleRate, dataSize })));
  const samples = new Int16Array(wav.buffer, 44);
  for (let i = 0; i < samples.length; i++) {
    const t = i / sampleRate;
    const envelope = Math.sin(t * 2.4 + (system ? 1.5 : 0)) * Math.cos(t * 7);
    samples[i] = 12000 * envelope * Math.sin(t * 440 * Math.PI);
  }
  return { data: bytesToBase64(wav), mimeType: "audio/wav" };
}

const requests: RequestFixtures = {
  async getPlatform() {
    if (desktopLibrary) return { platform: "darwin", nativeSystemAudioAvailable: true };
    return { platform: "browser-preview", nativeSystemAudioAvailable: false };
  },
  async getDesktopControls() {
    return controls;
  },
  async getFileTranscription() {
    return { revision: 0, phase: "idle" };
  },
  async getPermissionStatus() {
    return { microphone: "granted", accessibility: "granted", speech: "granted", screen: "granted" };
  },
  async setGlobalShortcut({ enabled }) {
    controls = {
      ...controls,
      shortcutEnabled: enabled,
      ...(!enabled && { meetingShortcutEnabled: false, pasteLastShortcutEnabled: false }),
    };
    return controls;
  },
  async setGlobeShortcut({ enabled, ...keys }) {
    controls = { ...controls, ...keys, globeEnabled: enabled, globeAvailable: true };
    return controls;
  },
  async setPasteLastShortcut({ enabled }) {
    controls = { ...controls, pasteLastShortcutEnabled: enabled };
    return controls;
  },
  async setShortcutKey({ target, accelerator }) {
    const field = target === "recording" ? "accelerator" : target === "meeting" ? "meetingAccelerator" : "pasteLastAccelerator";
    controls = { ...controls, [field]: accelerator };
    return controls;
  },
  async getTranscriptionConfig() {
    return { ...savedSpeech, nativeAvailable: true };
  },
  async setTranscriptionConfig(config) {
    savedSpeech = { ...config };
    return { success: true };
  },
  async openPlayback({ recordingId }) {
    return { id: recordingId };
  },
  async playbackStatus({ id }) {
    if (audio === "loading") return null;
    const item = recordings.find((entry) => entry.id === id);
    if (!item || audio === "unavailable") throw new Error("Missing synthetic audio");
    return {
      tracks: item.tracks
        .filter(({ trackKind }) => audio !== "missing-system" || trackKind !== "system")
        .map(({ trackKind, channels }) => ({
          trackKind, channels, rate: 8000, frames: item.durationMs * 8,
          peaks: Array.from({ length: 256 }, (_, i) =>
            Math.abs(Math.sin(i * 0.17 + (trackKind === "system" ? 1.5 : 0)) * Math.cos(i * 1.42))),
        })),
      failed: audio === "missing-system" ? ["system"] : [],
    };
  },
  async readPlayback({ id, trackKind, startFrame }) {
    const item = recordings.find((entry) => entry.id === id);
    const track = item?.tracks.find((source) => source.trackKind === trackKind);
    if (!item || !track) throw new Error("Missing synthetic audio");
    const frames = Math.min(PLAYBACK_SECONDS * 8000, item.durationMs * 8 - startFrame);
    return { data: bytesToBase64(new Uint8Array(frames * track.channels * 2)) };
  },
  async closePlayback() {},
  async saveMeetingMinutes() {
    if (audio === "export-error") throw new Error("Synthetic export failure");
    return { success: true, filePath: "/fixture/minutes.txt" };
  },
  async startMp3({ recordingId }) {
    return { id: recordingId };
  },
  async mp3Status() {
    if (audio === "exporting") return null;
    if (audio === "export-error") throw new Error("Synthetic export failure");
    return { filePath: "/fixture/rehearsal.mp3" };
  },
  async getPlaybackData({ filePath }) {
    const item = recordings.find((entry) => entry.tracks.some((track) => track.filePath === filePath));
    if (!item) throw new Error("Missing synthetic track");
    return sampleAudio(item.durationMs, filePath.endsWith("system.wav"));
  },
  async transcribeRecording({ trackKind }) {
    if (audio === "transcribing") return { status: "transcribing", trackKind };
    return { status: "error", trackKind, error: "Speech recognition is temporarily unavailable." };
  },
  async getRecordings() {
    return structuredClone(recordings);
  },
  async getAppVersion() {
    return { version: "0.0.0-fixture", channel: "dev" };
  },
  async copyDictationText() {
    return { success: desktopLibrary };
  },
  async ready() {
    return { ...overlay };
  },
};

const messages: MessageFixtures = {
  dictationCue: () => {},
  floatingState: () => {},
  keepRecordingAudioAvailable: () => {},
  residentInputs: () => {},
};

function unsupported(kind: string, method: PropertyKey) {
  const label = `${kind}.${String(method)}`;
  unexpectedRpc.push(label);
  return new Error(`No visual fixture for ${label}`);
}

// expose for renderer end-to-end checks, including calls caught by the application
Object.defineProperty(window, "__crossRecorderUnexpectedRpc", { value: unexpectedRpc });

type Schema = {
  bun: { requests: Record<string, { params: unknown; response: unknown }>; messages: object };
  webview: { requests: Record<string, { params: unknown; response: unknown }>; messages: object };
};
type Methods<Protocol extends Schema> = {
  request: {
    [K in keyof Protocol["bun"]["requests"]]: (
      params: Protocol["bun"]["requests"][K]["params"],
    ) => Promise<Protocol["bun"]["requests"][K]["response"]>;
  };
  send: { [K in keyof Protocol["bun"]["messages"]]: (params: Protocol["bun"]["messages"][K]) => void };
};
type Options<Protocol extends Schema> = {
  handlers: {
    requests: { [K in keyof Protocol["webview"]["requests"]]: (
      params: Protocol["webview"]["requests"][K]["params"],
    ) => Promise<Protocol["webview"]["requests"][K]["response"]> };
    messages: { [K in keyof Protocol["webview"]["messages"]]: (params: Protocol["webview"]["messages"][K]) => void };
  };
  maxRequestTime?: number;
};

export class Electroview {
  constructor(_options: { rpc: object }) {}

  static defineRPC<Protocol extends Schema>(_options: Options<Protocol>): Methods<Protocol> {
    return {
      request: new Proxy(requests, {
        get(target, name) {
          if (Object.hasOwn(requestOverrides, name)) return Reflect.get(requestOverrides, name);
          return Object.hasOwn(target, name) ? Reflect.get(target, name)
            : async () => { throw unsupported("request", name); };
        },
      }),
      send: new Proxy(messages, {
        get(target, name) {
          return Object.hasOwn(target, name) ? Reflect.get(target, name)
            : () => { throw unsupported("send", name); };
        },
      }),
    } as unknown as Methods<Protocol>;
  }
}

export default { Electroview };
