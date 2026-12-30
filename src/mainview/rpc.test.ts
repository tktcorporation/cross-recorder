import { afterEach, describe, expect, it, vi } from "vitest";
import type { CrossRecorderRPC } from "@shared/rpc-schema.js";

const transport = vi.hoisted(() => ({ dispatchEvent: vi.fn() }));
vi.mock("electrobun/view", () => {
  class Electroview {
    static defineRPC(options: object) { return options; }
  }
  return { default: { Electroview }, Electroview };
});

import { rpc } from "./rpc.js";
import { useRecordingStore } from "./stores/recordingStore.js";

type Messages = CrossRecorderRPC["webview"]["messages"];
type Handlers = { [K in keyof Messages]: (detail: Messages[K]) => void };
const options = rpc as unknown as { maxRequestTime: number; handlers: {
  messages: Handlers;
  requests: { chooseResidentMicrophone: (params: CrossRecorderRPC["webview"]["requests"]["chooseResidentMicrophone"]["params"]) => Promise<null> };
} };
const messages = options.handlers.messages;

describe("native RPC window events", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it("keeps the renderer connected through native startup and cleanup", () => {
    expect(options.maxRequestTime).toBeGreaterThan(10_000 + 3_000);
  });

  it("acknowledges a menu request only after the profile choice settles", async () => {
    const pending = Promise.withResolvers<boolean>();
    const acknowledged = vi.fn();
    vi.stubGlobal("window", transport);
    transport.dispatchEvent.mockImplementationOnce(() => {
      useRecordingStore.setState({ pendingMicChoice: pending.promise });
    });
    const result = options.handlers.requests.chooseResidentMicrophone({ revision: "test", profile: "voice", index: 1 })
      .then(acknowledged);
    await Promise.resolve();
    expect(acknowledged).not.toHaveBeenCalled();
    useRecordingStore.setState({ pendingMicChoice: null });
    pending.resolve(true);
    await result;
    expect(acknowledged).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("native セッション識別子と受信状態を window 境界まで保持する", async () => {
    vi.stubGlobal("window", transport);
    vi.stubGlobal("CustomEvent", class {
      constructor(public type: string, public options: { detail: object }) {}
      get detail() { return this.options.detail; }
    });
    messages.showRecorder({});
    messages.refreshResidentMicrophones({});
    await options.handlers.requests.chooseResidentMicrophone({ revision: "menu", profile: "meeting", index: 2 });
    messages.residentLanguageChanged({ language: "ja" });
    messages.showHistory({});
    messages.fileTranscriptionStatus({ phase: "working", revision: 3 });
    messages.promoteMeeting({});
    messages.toggleRecording({});
    messages.nativeMicLevel({ sessionId: "current-session", level: 0.7 });
    messages.nativeMicReceiveState({ sessionId: "live", status: "gap" });
    messages.nativeMicError({ sessionId: "old-session", reason: "EOF" });
    messages.nativeSystemAudioError({ sessionId: "old-session", reason: "EOF" });
    messages.nativeSystemAudioReceiveState({ sessionId: "current-session", status: "gap" });
    messages.nativeSystemAudioReceiveState({ sessionId: "current-session", status: "receiving" });
    messages.nativeSystemAudioLevel({ sessionId: "old-session", level: 0.8 });
    expect(transport.dispatchEvent.mock.calls.map(([event]) => ({ type: event.type, detail: event.detail }))).toEqual([
      { type: "show-recorder", detail: {} },
      { type: "refresh-resident-microphones", detail: {} },
      { type: "choose-resident-microphone", detail: { revision: "menu", profile: "meeting", index: 2 } },
      { type: "resident-language-changed", detail: { language: "ja" } },
      { type: "show-history", detail: {} },
      { type: "file-transcription-status", detail: { phase: "working", revision: 3 } },
      { type: "promote-meeting", detail: {} },
      { type: "toggle-recording", detail: {} },
      { type: "native-mic-level", detail: { sessionId: "current-session", level: 0.7 } },
      { type: "native-mic-receive-state", detail: { sessionId: "live", status: "gap" } },
      { type: "native-mic-error", detail: { sessionId: "old-session", reason: "EOF" } },
      { type: "native-system-audio-error", detail: { sessionId: "old-session", reason: "EOF" } },
      { type: "native-system-audio-receive-state", detail: { sessionId: "current-session", status: "gap" } },
      { type: "native-system-audio-receive-state", detail: { sessionId: "current-session", status: "receiving" } },
      { type: "native-system-audio-level", detail: { sessionId: "old-session", level: 0.8 } },
    ]);
  });
});
