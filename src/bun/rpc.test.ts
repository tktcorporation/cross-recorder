import { beforeEach, describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import { FileWriteError } from "../shared/errors.js";
import { WAV_HEADER_SIZE } from "../shared/constants.js";
import type { CrossRecorderRPC, ResidentInputs } from "../shared/rpc-schema.js";
import { languages } from "../shared/speechLanguages.js";

const mocks = vi.hoisted(() => ({
  request: { chooseResidentMicrophone: vi.fn() },
  send: {
    refreshResidentMicrophones: vi.fn(),
    residentLanguageChanged: vi.fn(),
    fileTranscriptionStatus: vi.fn(),
    toggleRecording: vi.fn(),
    dictationResult: vi.fn(),
    transcriptionStatus: vi.fn(),
    recordingTrackLimitReached: vi.fn(),
    nativeMicLevel: vi.fn(),
    nativeMicError: vi.fn(),
    nativeMicReceiveState: vi.fn(),
    nativeSystemAudioLevel: vi.fn(),
    nativeSystemAudioError: vi.fn(),
    nativeSystemAudioReceiveState: vi.fn(),
  },
  clipboardWriteText: vi.fn(),
  clipboardReadText: vi.fn(),
  quit: vi.fn(() => true),
  applyUpdate: vi.fn(),
  openFileDialog: vi.fn(),
  transcribeLocalFile: vi.fn(),
  playDictationCue: vi.fn(),
  revealRunningApp: vi.fn(),
  getPermissionStatus: vi.fn(),
  requestDictationAccess: vi.fn(),
  requestAccessibilityAccess: vi.fn(),
  openExternal: vi.fn(),
  hasActiveRecording: vi.fn(),
  isTranscribing: vi.fn(() => false),
  startSession: vi.fn(),
  saveExport: vi.fn(),
  exportLibraryMp3: vi.fn(),
  writeChunk: vi.fn(),
  writeChunkSync: vi.fn(),
  cancelSession: vi.fn(),
  finalizeRecording: vi.fn(),
  addRecording: vi.fn(),
  updateRecording: vi.fn(),
  audioMaintenance: vi.fn(),
  storageBusy: undefined as undefined | ((id: string) => boolean),
  loadConfig: vi.fn(),
  saveConfig: vi.fn(),
  captureWindowTerms: vi.fn(),
  preview: { start: vi.fn(), quiesce: vi.fn(), finish: vi.fn(), discard: vi.fn(), take: vi.fn(), has: vi.fn(), promote: vi.fn() },
  resetReceipt: vi.fn(),
  startCapture: vi.fn(),
  stopCapture: vi.fn(),
  isDraining: vi.fn(),
}));

vi.mock("electrobun/main", () => ({
  Utils: {
    clipboardWriteText: mocks.clipboardWriteText, clipboardReadText: mocks.clipboardReadText,
    quit: mocks.quit, openExternal: mocks.openExternal,
    openFileDialog: mocks.openFileDialog,
  },
  BrowserView: {
    defineRPC: (options: object) => ({ ...options, send: mocks.send, request: mocks.request }),
  },
}));
vi.mock("./services/LibraryMp3.js", () => ({ exportLibraryMp3: mocks.exportLibraryMp3 }));
vi.mock("./services/LocalAudioFile.js", async (original) => ({
  ...await original<typeof import("./services/LocalAudioFile.js")>(), transcribeLocalFile: mocks.transcribeLocalFile,
}));
vi.mock("./services/DictationCue.js", () => ({ playDictationCue: mocks.playDictationCue }));
vi.mock("./services/AudioStorage.js", () => ({
  createMacAudioStorage: (busy: (id: string) => boolean) => {
    mocks.storageBusy = busy;
    return { schedule: mocks.audioMaintenance };
  },
  resolvePlaybackPath: (file: string) => file,
}));
vi.mock("./services/RunningApp.js", () => ({ revealRunningApp: mocks.revealRunningApp }));
vi.mock("./services/PermissionStatus.js", () => ({
  getPermissionStatus: mocks.getPermissionStatus,
  requestDictationAccess: mocks.requestDictationAccess,
  requestAccessibilityAccess: mocks.requestAccessibilityAccess,
}));
vi.mock("./services/FileService.js", () => ({
  hasActiveRecording: mocks.hasActiveRecording,
  startSession: mocks.startSession,
  saveExport: mocks.saveExport,
  writeChunk: mocks.writeChunk,
  writeChunkSync: mocks.writeChunkSync,
  cancelSession: mocks.cancelSession,
  finalizeRecording: mocks.finalizeRecording,
}));
vi.mock("./services/NativeSystemAudioCapture.js", () => ({
  NativeSystemAudioCapture: class {
    resetReceipt = mocks.resetReceipt;
    start = mocks.startCapture;
    stopIfActive = mocks.stopCapture;
    isDraining = mocks.isDraining;
  },
}));
vi.mock("./services/RecordingManager.js", () => ({
  addRecording: (row: unknown) => mocks.addRecording(row) ?? Effect.void,
  updateRecording: (id: string, update: object, durable: boolean) => {
    return mocks.updateRecording(id, update, durable) ?? Effect.void;
  },
}));
vi.mock("./services/MeetingPreview.js", () => ({ createMeetingPreview: () => mocks.preview }));
vi.mock("./services/NativeTranscription.js", () => ({
  pretranscribeMeetingPart: vi.fn(), captureWindowTerms: mocks.captureWindowTerms,
}));
vi.mock("./services/TranscriptionService.js", () => ({
  isTranscribing: mocks.isTranscribing, startTranscription: vi.fn(), loadConfig: mocks.loadConfig, saveConfig: mocks.saveConfig,
}));
vi.mock("./services/UpdateService.js", () => ({ applyUpdate: mocks.applyUpdate }));

import {
  rpc, canPromoteMeeting, setFloatingPublisher, desktopControls, onRecordingShortcut, disposeDictation,
  loadDictationSettings, openFileTranscription, fileTranscription,
  canQuitNatively, quitWhenIdle, residentStatus, chooseResidentInput, pasteFromMenu, onPasteLastShortcut,
} from "./rpc.js";
import { dictation, DictationService } from "./services/DictationService.js";
import * as localFillers from "./services/LocalFillers.js";
import { startTranscription } from "./services/TranscriptionService.js";
import { pinPlatform, restorePlatform, withPlatform } from "./services/testHelpers/platformMock.js";

// The mock exposes the real handler functions registered with Electrobun.
type BunRequests = CrossRecorderRPC["bun"]["requests"];
type RequestHandlers = {
  [K in keyof BunRequests]: (params: BunRequests[K]["params"]) => Promise<BunRequests[K]["response"]>;
};
const requests = (rpc as unknown as { handlers: { requests: RequestHandlers } }).handlers.requests;

it("checks only a named local filler model and rejects text or unknown models", async ({ onTestFinished }) => {
  const probe = vi.spyOn(localFillers, "fillerModelStatus").mockResolvedValue("unavailable");
  onTestFinished(() => probe.mockRestore());
  for (const invalid of [null, "cloud", ["apple"], { model: "ollama", text: "private sample" }]) {
    // @ts-expect-error Simulate untrusted parameters at the RPC boundary.
    expect(await requests.getFillerModelStatus(invalid)).toBe("unavailable");
  }
  expect(probe).not.toHaveBeenCalled();
  probe.mockResolvedValueOnce("ready");
  expect(await requests.getFillerModelStatus("apple")).toBe("ready");
  expect(await requests.getFillerModelStatus("ollama")).toBe("unavailable");
  expect(probe.mock.calls).toEqual([["apple"], ["ollama"]]);
});

it("protects an MP3 export without blocking an unrelated Paste Last shortcut", async ({ onTestFinished }) => {
  const controls = vi.spyOn(desktopControls, "getState").mockReturnValue({
    ...desktopControls.getState(), pasteLastShortcutEnabled: true,
  });
  const eligible = vi.spyOn(dictation, "canPasteLast").mockReturnValue(true);
  const paste = vi.spyOn(dictation, "pasteLast").mockImplementation(() => {});
  onTestFinished(() => {
    controls.mockRestore();
    eligible.mockRestore();
    paste.mockRestore();
  });
  const download = Promise.withResolvers<{ filePath: string }>();
  mocks.exportLibraryMp3.mockReturnValueOnce(download.promise);
  const params = { recordingId: "rec" };
  const job = await requests.startMp3(params);
  expect(await requests.mp3Status(job)).toBeNull();
  expect(withPlatform("darwin", quitWhenIdle)).toBe(false);
  await expect(requests.deleteRecording(params)).rejects.toThrow("Wait for the MP3 export");
  withPlatform("darwin", () => {
    expect(residentStatus()).toMatchObject({ status: "exporting", canQuit: false, canPaste: true });
    onPasteLastShortcut();
    pasteFromMenu(123);
    mocks.hasActiveRecording.mockReturnValueOnce(true);
    onPasteLastShortcut();
    mocks.isTranscribing.mockReturnValueOnce(true);
    pasteFromMenu(123);
    expect(paste.mock.calls).toEqual([[], [123]]);
  });
  download.resolve({ filePath: "clip.mp3" });
  await download.promise;
  expect(await requests.mp3Status(job)).toEqual({ filePath: "clip.mp3" });
  expect(withPlatform("darwin", canQuitNatively)).toBe(true);
});

it("rejects a legacy WAV request before saving a download", async () => {
  // @ts-expect-error Simulate an earlier renderer at the RPC boundary.
  await expect(requests.exportRecording({ fileName: "clip", format: "wav", data: "UklGRg==" }))
    .rejects.toThrow("Only MP3");
  expect(mocks.saveExport).not.toHaveBeenCalled();
});

it("accepts only known macOS dictation cues", () => {
  const { dictationCue } = (rpc as unknown as {
    handlers: { messages: { dictationCue: (message: unknown) => void } };
  }).handlers.messages;
  withPlatform("linux", () => dictationCue({ cue: "start" }));
  withPlatform("darwin", () => {
    dictationCue(null);
    dictationCue({ cue: "/tmp/private.wav" });
    dictationCue({ cue: "start" });
    dictationCue({ cue: "complete" });
  });
  expect(mocks.playDictationCue.mock.calls).toEqual([["start"], ["complete"]]);
});

it("dispatches quit from the main window without waiting for a shutdown reply", () => {
  const { messages } = (rpc as unknown as {
    handlers: { messages: { quitApp: (params: CrossRecorderRPC["bun"]["messages"]["quitApp"]) => void } };
  }).handlers;
  expect(requests).not.toHaveProperty("quitApp");
  expect(messages.quitApp({})).toBeUndefined();
  expect(mocks.quit).toHaveBeenCalledExactlyOnceWith();
});

it.each(["mic", "system"] as const)("forbids API fallback on Library %s retries when Mac recognition is unavailable", async (trackKind) => {
  const pending = { status: "transcribing", trackKind } as const;
  vi.mocked(startTranscription).mockReturnValueOnce(pending);
  expect(await requests.transcribeRecording({ recordingId: "saved", trackKind })).toEqual(pending);
  expect(startTranscription).toHaveBeenLastCalledWith(
    "saved", trackKind, expect.any(Function), { allowNativeFallback: false, takePreview: expect.any(Function) },
  );
});

it("never forwards renderer paths to Finder or the accessibility helper", async () => {
  const forged = { path: "/tmp/another.app" } as unknown as Record<string, never>;
  mocks.revealRunningApp.mockResolvedValueOnce(true);
  mocks.requestAccessibilityAccess.mockResolvedValueOnce(true);
  expect(await withPlatform("darwin", () => requests.revealRunningApp(forged))).toEqual({ success: true });
  expect(await withPlatform("darwin", () => requests.requestAccessibilityAccess(forged))).toEqual({ success: true });
  expect(mocks.revealRunningApp).toHaveBeenCalledExactlyOnceWith();
  expect(mocks.requestAccessibilityAccess).toHaveBeenCalledExactlyOnceWith();
});

it("suppresses the accessibility prompt outside macOS and during capture", async () => {
  mocks.requestAccessibilityAccess.mockClear();
  expect(await withPlatform("linux", () => requests.requestAccessibilityAccess({}))).toEqual({ success: false });
  mocks.hasActiveRecording.mockReturnValueOnce(true);
  expect(await withPlatform("darwin", () => requests.requestAccessibilityAccess({}))).toEqual({ success: false });
  expect(mocks.requestAccessibilityAccess).not.toHaveBeenCalled();
});

const { residentInputs } = (rpc as unknown as {
  handlers: { messages: { residentInputs: (state: ResidentInputs) => void } };
}).handlers.messages;
const menuInputs: ResidentInputs = {
  profile: "meeting", revision: crypto.randomUUID(), editable: true,
  microphones: ["System Default", "USB: Mic"], selected: -1,
};

describe("resident actions", () => {
  const { messages } = (rpc as unknown as { handlers: { messages: {
    quitApp: () => void;
    floatingState: (state: CrossRecorderRPC["bun"]["messages"]["floatingState"]) => void;
  } } }).handlers;

  beforeEach(() => {
    const platform = pinPlatform("darwin");
    vi.clearAllMocks();
    return () => {
      disposeDictation();
      setFloatingPublisher(undefined);
      mocks.hasActiveRecording.mockReset();
      mocks.isTranscribing.mockReset();
      restorePlatform(platform);
    };
  });

  describe("input choices", () => {
    const config = {
      apiKey: "synthetic-key", apiBaseUrl: "https://example.invalid", model: "private",
      windowTerms: true, speechTranscriber: true, useNative: true, language: "en-GB",
    };
    const microphone = { action: "select-microphone", id: 1, index: 1 } as const;
    const language = { action: "select-language", id: 1, index: 1 } as const;

    beforeEach(() => {
      residentInputs(menuInputs);
      mocks.loadConfig.mockReturnValue(Effect.succeed(config));
      mocks.saveConfig.mockReturnValue(Effect.void);
      return () => {
        residentInputs({ ...menuInputs, editable: false });
        mocks.loadConfig.mockReturnValueOnce(Effect.fail("unavailable"));
        loadDictationSettings();
        mocks.loadConfig.mockReset();
        mocks.saveConfig.mockReset();
      };
    });

    it("shows only labels and sends a microphone choice back to the owning renderer revision", async () => {
      expect(residentStatus().inputs).toBeUndefined();
      expect(mocks.loadConfig).not.toHaveBeenCalled();
      expect(residentStatus(1).inputs).toEqual({
        profile: "meeting", microphones: { labels: menuInputs.microphones, selected: -1 },
        languages: { labels: [...languages.map(([, name]) => name), "Custom language"], selected: languages.length },
      });
      expect(mocks.request.chooseResidentMicrophone).not.toHaveBeenCalled();
      await chooseResidentInput(microphone);
      await chooseResidentInput(language);
      expect(mocks.request.chooseResidentMicrophone).toHaveBeenCalledExactlyOnceWith({ revision: menuInputs.revision, profile: menuInputs.profile, index: 1 }, { maxRequestTime: 8_000 });
      expect(mocks.saveConfig).not.toHaveBeenCalled();
      expect(mocks.startCapture).not.toHaveBeenCalled();
      expect(mocks.requestDictationAccess).not.toHaveBeenCalled();
      expect(mocks.clipboardReadText).not.toHaveBeenCalled();
      expect(mocks.clipboardWriteText).not.toHaveBeenCalled();
    });

    it("wakes a suspended Mac owner for discovery and again for a menu click without reopening it", async () => {
      const watchShortcut = vi.fn();
      const reopen = vi.fn();
      setFloatingPublisher({ publish: vi.fn(), publishLevel: vi.fn(), watchShortcut, reopen });
      residentStatus();
      expect(watchShortcut).not.toHaveBeenCalled();
      residentStatus(1);
      await Promise.resolve();
      expect(watchShortcut).toHaveBeenCalledTimes(1);
      expect(watchShortcut).toHaveBeenCalledBefore(mocks.send.refreshResidentMicrophones);
      watchShortcut.mockClear();
      await chooseResidentInput(microphone);
      expect(watchShortcut).toHaveBeenCalledBefore(mocks.request.chooseResidentMicrophone);
      expect(reopen).not.toHaveBeenCalled();
      expect(mocks.send.toggleRecording).not.toHaveBeenCalled();
    });

    it("refreshes only on an idle action menu and keeps the checked custom language private", async () => {
      residentStatus();
      mocks.hasActiveRecording.mockReturnValueOnce(true);
      residentStatus(1);
      await Promise.resolve();
      expect(mocks.send.refreshResidentMicrophones).not.toHaveBeenCalled();
      const options = residentStatus(2).inputs?.languages;
      expect(JSON.stringify(options)).not.toContain(config.language);
      await chooseResidentInput({ ...language, id: 2, index: languages.length });
      expect(mocks.send.refreshResidentMicrophones).toHaveBeenCalledExactlyOnceWith({});
      expect(mocks.saveConfig).not.toHaveBeenCalled();
    });

    it.each([true, false])("blocks shutdown until a menu microphone settles (reply=%s)", async reply => {
      const pending = Promise.withResolvers<null>();
      mocks.request.chooseResidentMicrophone.mockReturnValueOnce(pending.promise);
      residentStatus(1);
      const settled = chooseResidentInput(microphone);
      // Even a shortcut sent in the same turn must follow the selection.
      expect(mocks.request.chooseResidentMicrophone).toHaveBeenCalledOnce();
      expect(residentStatus().canQuit).toBe(false);
      expect(canQuitNatively()).toBe(false);
      expect(quitWhenIdle()).toBe(false);
      expect(await requests.applyUpdate({})).toMatchObject({ success: false });
      expect(mocks.applyUpdate).not.toHaveBeenCalled();
      if (reply) {
        pending.resolve(null);
        await settled;
      } else {
        pending.reject(new Error("no reply"));
        await expect(settled).rejects.toThrow("no reply");
      }
      expect(residentStatus().canQuit).toBe(true);
      expect(canQuitNatively()).toBe(true);
    });

    it("forwards a second click on the checked microphone", async () => {
      residentInputs({ ...menuInputs, selected: 0 });
      residentStatus(1);
      await chooseResidentInput(microphone);
      residentStatus(2);
      await chooseResidentInput({ ...microphone, id: 2, index: 0 });
      expect(mocks.request.chooseResidentMicrophone.mock.calls).toEqual([
        [{ revision: menuInputs.revision, profile: menuInputs.profile, index: 1 }, { maxRequestTime: 8_000 }], [{ revision: menuInputs.revision, profile: menuInputs.profile, index: 0 }, { maxRequestTime: 8_000 }],
      ]);
    });

    it.each([true, false])("preserves the engine, opt-in and API settings for useNative=%s", async useNative => {
      const saved = { ...config, useNative, language: "ja" };
      mocks.loadConfig.mockReturnValue(Effect.succeed(saved));
      const options = residentStatus(1).inputs?.languages;
      expect(options?.selected).toBe(0);
      expect(options?.labels.includes("Detect automatically")).toBe(!useNative);
      await chooseResidentInput({ ...language, index: languages.length });
      if (useNative) {
        expect(mocks.saveConfig).not.toHaveBeenCalled();
        residentStatus(2);
        await chooseResidentInput({ ...language, id: 2 });
      }
      expect(mocks.saveConfig).toHaveBeenCalledExactlyOnceWith({ ...saved, language: useNative ? "en" : "" });
      expect(mocks.send.residentLanguageChanged).toHaveBeenCalledExactlyOnceWith({ language: useNative ? "en" : "" });
      expect(mocks.request.chooseResidentMicrophone).not.toHaveBeenCalled();
      expect(mocks.requestDictationAccess).not.toHaveBeenCalled();
      expect(mocks.captureWindowTerms).not.toHaveBeenCalled();
      expect(mocks.clipboardWriteText).not.toHaveBeenCalled();
    });

    it("keeps the language choice valid across a microphone refresh, but not a profile switch", async () => {
      residentStatus(1);
      residentInputs({ ...menuInputs, revision: crypto.randomUUID(), microphones: ["System Default"] });
      await chooseResidentInput(language);
      expect(mocks.saveConfig).toHaveBeenCalledExactlyOnceWith({ ...config, language: "en" });
      residentStatus(2);
      residentInputs({ ...menuInputs, profile: "voice", revision: crypto.randomUUID() });
      residentInputs(menuInputs);
      await chooseResidentInput({ ...language, id: 2 });
      expect(mocks.saveConfig).toHaveBeenCalledOnce();
    });

    it("reports a click on a removed input against its original list without reviving that list", async () => {
      residentStatus(1);
      residentInputs({ ...menuInputs, revision: crypto.randomUUID(), microphones: ["System Default"] });
      await chooseResidentInput(microphone);
      expect(mocks.request.chooseResidentMicrophone).toHaveBeenCalledExactlyOnceWith(
        { revision: menuInputs.revision, profile: menuInputs.profile, index: 1 }, { maxRequestTime: 8_000 },
      );
      await chooseResidentInput(microphone);
      expect(mocks.request.chooseResidentMicrophone).toHaveBeenCalledOnce();
    });

    it("rejects Settings drafts and any changed saved speech setting", async () => {
      residentStatus(2);
      residentInputs({ ...menuInputs, editable: false });
      await chooseResidentInput({ ...language, id: 2 });
      expect(residentStatus(3).inputs).toBeUndefined();
      residentInputs(menuInputs);
      residentStatus(4);
      mocks.loadConfig.mockReturnValueOnce(Effect.succeed({ ...config, apiKey: "changed" }));
      await chooseResidentInput({ ...language, id: 4 });
      expect(mocks.saveConfig).not.toHaveBeenCalled();
      expect(mocks.request.chooseResidentMicrophone).not.toHaveBeenCalled();
    });

    it("rechecks busy and updating states before applying and stays inactive off macOS", async () => {
      residentStatus(1);
      mocks.hasActiveRecording.mockReturnValue(true);
      await chooseResidentInput(microphone);
      expect(residentStatus(2).inputs).toBeUndefined();
      mocks.hasActiveRecording.mockReturnValue(false);
      residentStatus(3);
      mocks.applyUpdate.mockReturnValueOnce(Effect.succeed({ success: true, error: "" }));
      const update = requests.applyUpdate({});
      expect(residentStatus(4).inputs).toBeUndefined();
      await chooseResidentInput({ ...language, id: 3 });
      await update;
      residentStatus(5);
      await withPlatform("linux", () => {
        expect(residentStatus(6).inputs).toBeUndefined();
        return chooseResidentInput({ ...language, id: 5 });
      });
      expect(mocks.saveConfig).not.toHaveBeenCalled();
      expect(mocks.request.chooseResidentMicrophone).not.toHaveBeenCalled();
    });

    it("disables both choices on malformed renderer data without loading private settings", () => {
      const badLabels = ["", " ", " USB", "USB\nMic", "USB\u202eMic", "あ".repeat(33), "System Default"];
      for (const bad of [
        { revision: "not-an-id" }, { deviceId: "private" }, { selected: -2 }, { selected: 2 }, { selected: 0.5 },
        { microphones: ["USB"] }, { microphones: ["System Default", ...Array.from({ length: 32 }, (_, i) => String(i))] },
        ...badLabels.map(name => ({ microphones: ["System Default", name] })),
      ]) {
        residentInputs({ ...menuInputs, ...bad });
        expect(residentStatus(1).inputs).toBeUndefined();
      }
      expect(mocks.loadConfig).not.toHaveBeenCalled();
    });

    it("keeps the microphone available when speech settings are unreadable or malformed", async () => {
      for (const invalid of [Effect.fail("unreadable"), Effect.succeed({ ...config, useNative: "no" })]) {
        mocks.loadConfig.mockReturnValue(invalid);
        expect(residentStatus(1).inputs?.languages).toEqual({ labels: [], selected: -1 });
        await chooseResidentInput(language);
      }
      residentStatus(2);
      await chooseResidentInput({ ...microphone, id: 2, index: 0 });
      expect(mocks.request.chooseResidentMicrophone).toHaveBeenCalledExactlyOnceWith({ revision: menuInputs.revision, profile: menuInputs.profile, index: 0 }, { maxRequestTime: 8_000 });
      expect(mocks.saveConfig).not.toHaveBeenCalled();
    });

    it("never reports an unsaved language as changed", async () => {
      mocks.saveConfig.mockReturnValueOnce(Effect.fail(new Error("write failed")));
      residentStatus(1);
      await expect(chooseResidentInput(language)).rejects.toThrow("write failed");
      expect(mocks.send.residentLanguageChanged).not.toHaveBeenCalled();
    });
  });

  it("checks acquisition, recording and Library work before quitting or updating", async () => {
    const state = { mode: "meeting", revision: 1, mic: true, system: false, elapsedMs: 0, level: 0 } as const;
    messages.floatingState({ ...state, phase: "starting" });
    expect(residentStatus()).toEqual({ status: "starting", mode: "meeting", canQuit: false, canPaste: false });
    expect(canQuitNatively()).toBe(false);
    mocks.hasActiveRecording.mockReturnValue(true);
    messages.floatingState({ ...state, phase: "recording" });
    expect(residentStatus()).toEqual({ status: "recording", mode: "meeting", canQuit: false, canPaste: false });
    messages.floatingState({ ...state, phase: "idle" });
    messages.quitApp();
    expect(quitWhenIdle()).toBe(false);
    expect((await requests.applyUpdate({})).success).toBe(false);
    mocks.hasActiveRecording.mockReturnValue(false);
    mocks.isTranscribing.mockReturnValue(true);
    expect(residentStatus()).toMatchObject({ status: "transcribing", canQuit: false });
    expect(canQuitNatively()).toBe(false);
    expect((await requests.applyUpdate({})).success).toBe(false);
    expect(mocks.applyUpdate).not.toHaveBeenCalled();
    expect(mocks.quit).not.toHaveBeenCalled();
    mocks.isTranscribing.mockReturnValue(false);
    mocks.quit.mockReturnValueOnce(false);
    expect(quitWhenIdle()).toBe(false);
    expect(quitWhenIdle()).toBe(true);
    expect(mocks.quit).toHaveBeenCalledTimes(2);
  });

  it("expires an abandoned device prompt without ever expiring a live recording", ({ onTestFinished }) => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    onTestFinished(() => clock.mockRestore());
    const state = { mode: "recorder", revision: 1, mic: true, system: false, elapsedMs: 0, level: 0 } as const;
    messages.floatingState({ ...state, phase: "starting" });
    clock.mockReturnValue(29_999);
    messages.floatingState({ ...state, phase: "starting" });
    expect(canQuitNatively()).toBe(false);
    clock.mockReturnValue(30_000);
    expect(canQuitNatively()).toBe(true);
    mocks.hasActiveRecording.mockReturnValue(true);
    clock.mockReturnValue(600_000);
    expect(residentStatus()).toMatchObject({ status: "recording", canQuit: false });
    messages.floatingState({ ...state, phase: "idle" });
  });

  it("only pastes an eligible result into a validated menu target without reopening", ({ onTestFinished }) => {
    const reopen = vi.fn();
    setFloatingPublisher({ publish: vi.fn(), publishLevel: vi.fn(), reopen });
    const settings = { ...desktopControls.getState(), shortcutEnabled: true, pasteLastShortcutEnabled: true };
    const controls = vi.spyOn(desktopControls, "getState").mockReturnValue(settings);
    const eligible = vi.spyOn(dictation, "canPasteLast").mockReturnValue(true);
    const paste = vi.spyOn(dictation, "pasteLast").mockImplementation(() => {});
    onTestFinished(() => {
      controls.mockRestore();
      eligible.mockRestore();
      paste.mockRestore();
    });
    expect(requests).not.toHaveProperty("pasteFromMenu");
    expect(messages).not.toHaveProperty("pasteFromMenu");
    expect(residentStatus()).toEqual({ status: "ready", mode: "recorder", canPaste: true, canQuit: true });
    for (const pid of [0, -1, NaN, 1.5, 2 ** 31]) pasteFromMenu(pid);
    withPlatform("win32", () => pasteFromMenu(123));
    settings.pasteLastShortcutEnabled = false;
    pasteFromMenu(123);
    settings.pasteLastShortcutEnabled = true;
    eligible.mockReturnValueOnce(false);
    pasteFromMenu(123);
    mocks.isTranscribing.mockReturnValue(true);
    pasteFromMenu(123);
    onPasteLastShortcut();
    mocks.isTranscribing.mockReturnValue(false);
    expect(paste).not.toHaveBeenCalled();
    pasteFromMenu(123);
    onPasteLastShortcut();
    expect(paste.mock.calls).toEqual([[123], []]);
    expect(reopen).not.toHaveBeenCalled();
    expect(mocks.clipboardWriteText).not.toHaveBeenCalled();
  });

  it("guards dictation from recognition through target binding and clipboard cleanup", ({ onTestFinished }) => {
    const phase = vi.spyOn(dictation, "phase", "get");
    onTestFinished(() => phase.mockRestore());
    for (const state of ["transcribing", "preparing", "inserting"] as const) {
      phase.mockReturnValue(state);
      expect(residentStatus()).toEqual({
        mode: "dictation", status: state === "transcribing" ? "transcribing" : "busy", canPaste: false, canQuit: false,
      });
      expect(canQuitNatively()).toBe(false);
    }
    phase.mockReturnValue(undefined);
    expect(canQuitNatively()).toBe(true);
  });

  it("keeps exit blocked until overlapping exports settle, including a failure", async () => {
    const first = Promise.withResolvers<void>();
    const last = Promise.withResolvers<void>();
    mocks.saveExport.mockReturnValueOnce(Effect.promise(() => first.promise))
      .mockReturnValueOnce(Effect.promise(() => last.promise).pipe(Effect.flatMap(() => Effect.fail(new Error("full")))));
    const params = { fileName: "clip", format: "mp3", data: "AAAA" } as const;
    const a = requests.exportRecording(params);
    const b = requests.exportRecording(params);
    expect(residentStatus()).toMatchObject({ status: "exporting", canQuit: false });
    first.resolve();
    await a;
    expect(canQuitNatively()).toBe(false);
    last.resolve();
    await expect(b).rejects.toThrow("full");
    expect(canQuitNatively()).toBe(true);
  });

  it.each(["linux", "win32"] as const)("keeps existing %s quit and update behavior during capture", async platform => {
    mocks.hasActiveRecording.mockReturnValue(true);
    mocks.applyUpdate.mockReturnValueOnce(Effect.succeed({ success: true, error: "" }));
    expect(withPlatform(platform, canQuitNatively)).toBe(true);
    expect(withPlatform(platform, quitWhenIdle)).toBe(true);
    expect(await withPlatform(platform, () => requests.applyUpdate({}))).toEqual({ success: true, error: "" });
    expect(mocks.quit).toHaveBeenCalledOnce();
  });
});

describe("File menu transcription", () => {
  beforeEach(() => {
    const platform = pinPlatform("darwin");
    vi.clearAllMocks();
    mocks.loadConfig.mockReturnValue(Effect.succeed({ language: "en_GB", apiKey: "private", useNative: false }));
    return async () => {
      await requests.fileTranscription({ action: "dismiss", revision: fileTranscription.state.revision });
      setFloatingPublisher(undefined);
      disposeDictation();
      mocks.loadConfig.mockReset();
      restorePlatform(platform);
    };
  });

  it("only allows explicit Speech requests from an open session, independently of the dictation engine", async () => {
    const prompt = () => requests.fileTranscription({ action: "request-speech", revision: fileTranscription.state.revision });
    withPlatform("linux", openFileTranscription);
    expect((await prompt()).phase).toBe("idle");
    expect(mocks.loadConfig).not.toHaveBeenCalled();
    openFileTranscription();
    const ready = await requests.getFileTranscription({});
    expect(ready).toEqual({ phase: "ready", revision: expect.any(Number), language: "en-GB" });
    expect(await withPlatform("win32", prompt)).toEqual(ready);
    expect(mocks.requestDictationAccess).not.toHaveBeenCalled();
    const answer = Promise.withResolvers<boolean>();
    mocks.requestDictationAccess.mockReturnValueOnce(answer.promise);
    const pending = prompt();
    expect(await prompt()).toEqual(ready);
    expect(await requests.requestDictationAccess({ kind: "speech" })).toEqual({ success: false });
    expect(await requests.requestAccessibilityAccess({})).toEqual({ success: false });
    expect(mocks.requestAccessibilityAccess).not.toHaveBeenCalled();
    expect(mocks.requestDictationAccess).toHaveBeenCalledExactlyOnceWith("speech");
    await requests.fileTranscription({ action: "dismiss", revision: ready.revision });
    openFileTranscription();
    const reopened = await requests.getFileTranscription({});
    answer.resolve(false);
    expect(await pending).toEqual(reopened);
    expect(mocks.openFileDialog).not.toHaveBeenCalled();
    expect(mocks.saveConfig).not.toHaveBeenCalled();
    expect(mocks.startCapture).not.toHaveBeenCalled();
  });

  it("defers to active capture and a fresh recording shortcut without opening a dialog", async () => {
    openFileTranscription();
    mocks.hasActiveRecording.mockReturnValueOnce(true);
    const busy = await requests.fileTranscription({ action: "request-speech", revision: fileTranscription.state.revision });
    expect(busy.error).toBe("busy");
    onRecordingShortcut();
    const state = await requests.fileTranscription({ action: "choose", language: "ja", revision: busy.revision });
    expect(state.error).toBe("busy");
    expect(mocks.requestDictationAccess).not.toHaveBeenCalled();
    expect(mocks.openFileDialog).not.toHaveBeenCalled();
  });

  it.each(["completed", "failed"])("blocks file starts until an update has %s", async (outcome) => {
    const gate = Promise.withResolvers<void>();
    mocks.applyUpdate.mockReturnValueOnce(Effect.promise(() => gate.promise).pipe(
      Effect.flatMap(() => outcome === "failed"
        ? Effect.fail(new Error("Update failed"))
        : Effect.succeed({ success: true, error: "" })),
    ));
    openFileTranscription();
    const choose = () => requests.fileTranscription({ action: "choose", language: "en", revision: fileTranscription.state.revision });
    const applying = Promise.all([requests.applyUpdate({}), requests.applyUpdate({})]);
    expect(residentStatus()).toMatchObject({ status: "busy", canQuit: false, canPaste: false });
    expect(quitWhenIdle()).toBe(false);
    expect(canQuitNatively()).toBe(true);
    onRecordingShortcut();
    expect(mocks.send.toggleRecording).not.toHaveBeenCalled();
    await expect(requests.startMp3({ recordingId: "job" })).rejects.toThrow("restarting");
    await expect(requests.transcribeRecording({ recordingId: "job", trackKind: "mic" })).rejects.toThrow("restarting");
    expect(await choose()).toMatchObject({ phase: "error", error: "busy" });
    expect(mocks.applyUpdate).toHaveBeenCalledOnce();
    expect(mocks.openFileDialog).not.toHaveBeenCalled();
    gate.resolve();
    if (outcome === "failed") await expect(applying).rejects.toThrow("Update failed");
    else expect(await applying).toEqual([{ success: true, error: "" }, { success: true, error: "" }]);
    expect(residentStatus().canQuit).toBe(true);
    mocks.openFileDialog.mockResolvedValueOnce([]);
    expect((await choose()).phase).toBe("choosing");
    await vi.waitFor(() => expect(fileTranscription.state.phase).toBe("ready"));
    expect(mocks.openFileDialog).toHaveBeenCalledOnce();
  });

  it("protects the picker and recognition against Quit and update restarts while keeping shortcuts live", async () => {
    const reopen = vi.fn();
    setFloatingPublisher({ publish: vi.fn(), publishLevel: vi.fn(), reopen });
    const { messages } = (rpc as unknown as { handlers: { messages: { quitApp: () => void } } }).handlers;
    const speech = Promise.withResolvers<never>();
    mocks.transcribeLocalFile.mockReturnValueOnce(speech.promise);
    mocks.openFileDialog.mockResolvedValueOnce(["/tmp/one, two.mp3"]);
    openFileTranscription();
    const state = await requests.fileTranscription({ action: "choose", language: "ja", revision: fileTranscription.state.revision });
    expect(state.phase).toBe("choosing");
    expect(residentStatus()).toMatchObject({ status: "busy", canQuit: false });
    expect(mocks.openFileDialog).not.toHaveBeenCalled();
    expect((await requests.applyUpdate({})).success).toBe(false);
    messages.quitApp();
    await vi.waitFor(() => expect(fileTranscription.state.phase).toBe("working"));
    expect(residentStatus()).toMatchObject({ status: "transcribing", canQuit: false });
    expect(mocks.openFileDialog).toHaveBeenCalledExactlyOnceWith({
      allowedFileTypes: "mp3,m4a,wav", canChooseFiles: true, canChooseDirectory: false, allowsMultipleSelection: false,
    });
    expect(mocks.transcribeLocalFile).toHaveBeenCalledExactlyOnceWith("/tmp/one, two.mp3", "ja");
    expect((await requests.applyUpdate({})).success).toBe(false);
    expect(mocks.applyUpdate).not.toHaveBeenCalled();
    messages.quitApp();
    expect(reopen.mock.calls).toEqual([["current"], ["current"]]);
    expect(mocks.quit).not.toHaveBeenCalled();
    onRecordingShortcut();
    expect(mocks.send.toggleRecording).toHaveBeenCalledOnce();
    speech.reject(new Error("private"));
    await vi.waitFor(() => expect(fileTranscription.state.error).toBe("recognition"));
    // The fresh press can still start recording after the file job ends.
    messages.quitApp();
    expect(mocks.quit).not.toHaveBeenCalled();
    await requests.discardDictation({ token: mocks.send.toggleRecording.mock.calls[0]?.[0].shortcutToken });
    messages.quitApp();
    expect(mocks.quit).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.send.fileTranscriptionStatus.mock.calls)).not.toMatch(/private|\.mp3/);
    expect(startTranscription).not.toHaveBeenCalled();
    expect(mocks.requestDictationAccess).not.toHaveBeenCalled();
    expect(mocks.addRecording).not.toHaveBeenCalled();
    expect(mocks.clipboardWriteText).not.toHaveBeenCalled();
    expect(mocks.saveConfig).not.toHaveBeenCalled();
  });
});

describe("dictation setup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    return () => {
      mocks.requestDictationAccess.mockReset();
      mocks.hasActiveRecording.mockReset();
      mocks.loadConfig.mockReset();
    };
  });

  it("rejects forged permissions and forwards only the requested kind", async () => {
    for (const params of [null, {}, { kind: "screen" }, { kind: "accessibility" }, { kind: ["speech"] }, { kind: "--check" }]) {
      // @ts-expect-error The renderer may send invalid parameters.
      expect(await withPlatform("darwin", () => requests.requestDictationAccess(params))).toEqual({ success: false });
    }
    const input = { kind: "microphone", path: "/tmp/other", flags: ["--check"] } as const;
    mocks.requestDictationAccess.mockResolvedValueOnce(true);
    expect(await withPlatform("linux", () => requests.requestDictationAccess(input))).toEqual({ success: false });
    expect(await withPlatform("darwin", () => requests.requestDictationAccess(input))).toEqual({ success: true });
    expect(mocks.requestDictationAccess).toHaveBeenCalledExactlyOnceWith("microphone");
    expect(mocks.requestAccessibilityAccess).not.toHaveBeenCalled();
    expect(mocks.startCapture).not.toHaveBeenCalled();
    expect(mocks.clipboardWriteText).not.toHaveBeenCalled();
  });

  it("only requests Speech for a saved Apple transcription configuration", async () => {
    const request = () => withPlatform("darwin", () => requests.requestDictationAccess({ kind: "speech" }));
    mocks.loadConfig.mockReturnValueOnce(Effect.succeed({ useNative: false }))
      .mockReturnValueOnce(Effect.fail("unavailable"))
      .mockReturnValueOnce(Effect.succeed({ useNative: true }));
    mocks.requestDictationAccess.mockResolvedValueOnce(true);
    expect(await request()).toEqual({ success: false });
    expect(await request()).toEqual({ success: false });
    expect(await request()).toEqual({ success: true });
    expect(mocks.requestDictationAccess).toHaveBeenCalledExactlyOnceWith("speech");
  });

  it("skips probes, prompts and settings while recording", async () => {
    mocks.hasActiveRecording.mockReturnValue(true);
    expect(await withPlatform("darwin", () => requests.getPermissionStatus({}))).toEqual({});
    expect(await withPlatform("darwin", () => requests.requestDictationAccess({ kind: "microphone" }))).toEqual({ success: false });
    expect(await withPlatform("darwin", () => requests.openPermissionSettings({ kind: "speech" }))).toEqual({ success: false });
    expect(mocks.getPermissionStatus).not.toHaveBeenCalled();
    expect(mocks.requestDictationAccess).not.toHaveBeenCalled();
    expect(mocks.openExternal).not.toHaveBeenCalled();
  });

  it("keeps permission dialogs out of a fresh recording shortcut", async ({ onTestFinished }) => {
    onTestFinished(disposeDictation);
    withPlatform("darwin", () => onRecordingShortcut());
    const request = () => withPlatform("darwin", () => requests.requestDictationAccess({ kind: "microphone" }));
    expect(await request()).toEqual({ success: false });
    expect(mocks.requestDictationAccess).not.toHaveBeenCalled();
    const token = mocks.send.toggleRecording.mock.calls[0]?.[0].shortcutToken;
    await requests.discardDictation({ token });
    mocks.requestDictationAccess.mockResolvedValueOnce(true);
    expect(await request()).toEqual({ success: true });
  });

  it("defers status only until an unused shortcut expires, without probing during capture", async ({ onTestFinished }) => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    onTestFinished(() => {
      clock.mockRestore();
      disposeDictation();
    });
    const check = () => withPlatform("darwin", () => requests.getPermissionStatus({}));
    withPlatform("darwin", () => onRecordingShortcut());
    mocks.hasActiveRecording.mockReturnValueOnce(true);
    expect(await check()).toEqual({});
    clock.mockReturnValue(1499.5);
    expect(await check()).toEqual({ retryAfterMs: 2001 });
    clock.mockReturnValue(3500);
    expect(withPlatform("darwin", residentStatus)).toMatchObject({ status: "starting", canQuit: false });
    expect(await check()).toEqual({ retryAfterMs: 1 });
    expect(mocks.getPermissionStatus).not.toHaveBeenCalled();
    clock.mockReturnValue(3501);
    expect(withPlatform("darwin", residentStatus)).toMatchObject({ status: "ready", canQuit: true });
    mocks.getPermissionStatus.mockResolvedValueOnce({ microphone: "granted" });
    expect(await check()).toEqual({ microphone: "granted" });
    expect(mocks.getPermissionStatus).toHaveBeenCalledOnce();
  });

  it("rechecks permissions after an abandoned startup without expiring a live recording", async ({ onTestFinished }) => {
    const platform = pinPlatform("darwin");
    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    const controls = vi.spyOn(desktopControls, "getState").mockReturnValue({ ...desktopControls.getState(), shortcutEnabled: true });
    onTestFinished(() => {
      clock.mockRestore();
      controls.mockRestore();
      restorePlatform(platform);
      disposeDictation();
    });
    onRecordingShortcut();
    await requests.beginDictation({});
    clock.mockReturnValue(30999.5);
    expect(await requests.getPermissionStatus({})).toEqual({ retryAfterMs: 1 });
    clock.mockReturnValue(31000);
    mocks.hasActiveRecording.mockReturnValueOnce(true);
    expect(await requests.getPermissionStatus({})).toEqual({});
    expect(mocks.getPermissionStatus).not.toHaveBeenCalled();
    mocks.getPermissionStatus.mockResolvedValueOnce({ microphone: "prompt" });
    expect(await requests.getPermissionStatus({})).toEqual({ microphone: "prompt" });
  });

  it("shares an outstanding request and never queues a different dialog", async () => {
    const response = Promise.withResolvers<boolean>();
    mocks.requestDictationAccess.mockReturnValueOnce(response.promise);
    const request = () => withPlatform("darwin", () => requests.requestDictationAccess({ kind: "microphone" }));
    const first = request();
    const second = request();
    expect(await withPlatform("darwin", () => requests.requestAccessibilityAccess({}))).toEqual({ success: false });
    expect(mocks.requestAccessibilityAccess).not.toHaveBeenCalled();
    expect(mocks.requestDictationAccess).toHaveBeenCalledTimes(1);
    // Focus can return before the helper sends its completion.
    mocks.getPermissionStatus.mockResolvedValueOnce({ microphone: "denied" });
    expect(await withPlatform("darwin", () => requests.getPermissionStatus({}))).toEqual({ microphone: "denied" });
    response.resolve(false);
    expect(await Promise.all([first, second])).toEqual([{ success: false }, { success: false }]);
    mocks.requestDictationAccess.mockResolvedValueOnce(true);
    expect(await request()).toEqual({ success: true });
  });
});

describe("dictation clipboard", () => {
  beforeEach(() => {
    mocks.clipboardWriteText.mockReset();
    mocks.clipboardReadText.mockReset();
  });

  it("copies explicitly requested text and reports native errors without truncating data", async () => {
    const copy = requests.copyDictationText;
    const text = "今日の予定\n10時に集合";
    expect(await copy({ text: " " })).toEqual({ success: false });
    expect(await copy({ text: "a\0b" })).toEqual({ success: false });
    expect(mocks.clipboardWriteText).not.toHaveBeenCalled();
    expect(mocks.clipboardReadText).not.toHaveBeenCalled();
    mocks.clipboardReadText.mockReturnValueOnce(text);
    expect(await copy({ text })).toEqual({ success: true });
    expect(mocks.clipboardWriteText).toHaveBeenCalledWith(text);
    expect(mocks.clipboardWriteText).toHaveBeenCalledBefore(mocks.clipboardReadText);
    mocks.clipboardWriteText.mockImplementationOnce(() => { throw new Error("Busy"); });
    expect(await copy({ text })).toEqual({ success: false });
    expect(mocks.clipboardReadText).toHaveBeenCalledTimes(1);
  });

  it("reports failure without exposing stale or unavailable clipboard contents", async () => {
    mocks.clipboardReadText
      .mockReturnValueOnce("previous clipboard contents")
      .mockReturnValueOnce(null)
      .mockImplementationOnce(() => { throw new Error("Busy"); });
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await requests.copyDictationText({ text: "new text" })).toEqual({ success: false });
    }
  });
});

describe("RPC WAV track limit notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.send.recordingTrackLimitReached.mockReset();
    mocks.startSession.mockReturnValue(Effect.succeed({ success: true, filePath: "/tmp/fake-session" }));
    mocks.cancelSession.mockReturnValue(Effect.succeed({ success: true }));
    mocks.startCapture.mockResolvedValue(undefined);
    mocks.stopCapture.mockResolvedValue(undefined);
  });

  const mixed: BunRequests["startRecordingSession"]["params"] = {
    sessionId: "background",
    config: { sampleRate: 48000, channels: 2, bitDepth: 16, micEnabled: true, systemAudioEnabled: true, micDeviceId: "id" },
    tracks: [{ trackKind: "mic", channels: 1 }, { trackKind: "system", channels: 2 }],
    nativeMic: { label: "USB Mic" },
    nativeSystemAudio: true,
  };

  it.each(["mic", "system"] as const)("discards early PCM while waiting for %s without advancing gap timing", async (waiting) => {
    let release!: () => void;
    if (waiting === "system") mocks.startCapture.mockResolvedValueOnce(undefined);
    mocks.startCapture.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    mocks.writeChunkSync.mockReturnValue({ success: true, chunkSizeBytes: 4, limitReached: false });
    const started = requests.startRecordingSession(mixed);
    await vi.waitFor(() => expect(mocks.startCapture).toHaveBeenCalledTimes(2));
    const [mic, system] = mocks.startCapture.mock.calls;
    if (!mic || !system) throw new Error("Expected both native tracks");
    const early = waiting === "mic" ? system : mic;
    early[2](Buffer.alloc(8));
    early[3](0.6);
    system[5]("gap");
    mic[5]("gap");
    expect(mocks.send.nativeMicReceiveState).not.toHaveBeenCalled();
    expect(mocks.writeChunkSync).not.toHaveBeenCalled();
    expect(mocks.send.nativeMicLevel).not.toHaveBeenCalled();
    expect(mocks.send.nativeSystemAudioLevel).not.toHaveBeenCalled();
    expect(mocks.send.nativeSystemAudioReceiveState).not.toHaveBeenCalled();
    expect(mocks.resetReceipt).not.toHaveBeenCalled();
    release();
    await started;
    expect(mocks.resetReceipt.mock.calls).toEqual([["background"], ["background"]]);
    mocks.writeChunkSync.mockReturnValueOnce({ success: true, chunkSizeBytes: 4, limitReached: true });
    mic[2](Buffer.alloc(4));
    system[2](Buffer.alloc(16));
    expect(mocks.writeChunkSync.mock.calls).toEqual([
      ["background", "mic", Buffer.alloc(4)],
      ["background", "system", Buffer.alloc(16)],
    ]);
    expect(mocks.stopCapture.mock.contexts).toEqual([mocks.startCapture.mock.contexts[0]]);
    expect(mocks.send.recordingTrackLimitReached).toHaveBeenCalledExactlyOnceWith({
      sessionId: "background", trackKind: "mic", reason: "wav-size-limit",
    });
  });

  it("saves single-mic audio even when the first frames precede the RPC acknowledgement", async () => {
    mocks.writeChunkSync.mockReturnValue({ success: true, chunkSizeBytes: 4, limitReached: false });
    mocks.startCapture.mockImplementationOnce(async (_id, _rate, write) => write(Buffer.from("head")));
    await requests.startRecordingSession({
      ...mixed, config: { ...mixed.config, systemAudioEnabled: false },
      tracks: [{ trackKind: "mic", channels: 1 }], nativeSystemAudio: false,
    });
    expect(mocks.writeChunkSync).toHaveBeenCalledExactlyOnceWith("background", "mic", Buffer.from("head"));
    expect(mocks.resetReceipt).not.toHaveBeenCalled();
  });

  it("offers native and WebAudio levels to the capture meter", async ({ onTestFinished }) => {
    const sample = vi.fn();
    setFloatingPublisher({ publish: vi.fn(), publishLevel: (id, track, read) => sample(id, track, read()) });
    onTestFinished(() => setFloatingPublisher(undefined));
    await requests.startRecordingSession(mixed);
    const [mic, system] = mocks.startCapture.mock.calls;
    if (!mic || !system) throw new Error("Expected both native tracks");
    mic[3](0.6);
    system[3](0.2);
    mocks.writeChunk.mockReturnValueOnce(Effect.succeed({ success: true, chunkSizeBytes: 4, limitReached: false }));
    await requests.saveRecordingChunk({
      sessionId: "browser", trackKind: "mic", chunkIndex: 0, pcmData: Buffer.from([0, 32, 0, 32]).toString("base64"),
    });
    expect(sample.mock.calls).toEqual([
      ["background", "mic", 0.6], ["background", "system", 0.2], ["browser", "mic", 0.5],
    ]);
  });

  it("routes microphone PCM, levels and failures independently of the system track", async () => {
    await requests.startRecordingSession(mixed);
    const [mic, system] = mocks.startCapture.mock.calls;
    if (!mic || !system) throw new Error("Expected both native tracks");
    expect(mic[6]).toEqual({ label: "USB Mic" });
    expect(system[6]).toBeUndefined();
    mocks.writeChunkSync.mockReturnValue({ success: true, chunkSizeBytes: 4, limitReached: false });
    mic[2](Buffer.alloc(4));
    system[2](Buffer.alloc(8));
    mic[3](0.6);
    mic[4]("disconnected");
    system[3](0.1);
    expect(mocks.writeChunkSync.mock.calls).toEqual([
      ["background", "mic", Buffer.alloc(4)],
      ["background", "system", Buffer.alloc(8)],
    ]);
    expect(mocks.send.nativeMicLevel).toHaveBeenCalledExactlyOnceWith({ sessionId: "background", level: 0.6 });
    expect(mocks.send.nativeMicError).toHaveBeenCalledExactlyOnceWith({ sessionId: "background", reason: "disconnected" });
    expect(mocks.send.nativeSystemAudioLevel).toHaveBeenCalledExactlyOnceWith({ sessionId: "background", level: 0.1 });
    expect(mocks.stopCapture).toHaveBeenCalledExactlyOnceWith("background");
    expect(mocks.stopCapture.mock.contexts[0]).toBe(mocks.startCapture.mock.contexts[0]);
  });

  it("requires a fresh press from the enabled shortcut even with Globe enabled independently", async ({ onTestFinished }) => {
    const state = vi.spyOn(desktopControls, "getState").mockReturnValue({
      ...desktopControls.getState(), shortcutEnabled: false, globeEnabled: true,
    });
    const begin = vi.spyOn(dictation, "begin").mockReturnValue({ token: "globe", startupSettled: Promise.resolve() });
    onTestFinished(() => {
      state.mockRestore();
      begin.mockRestore();
      disposeDictation();
    });
    onRecordingShortcut();
    await expect(requests.beginDictation({})).rejects.toThrow("shortcut");
    onRecordingShortcut("down");
    expect(mocks.send.toggleRecording).toHaveBeenLastCalledWith(expect.objectContaining({ globe: "down" }));
    await expect(requests.beginDictation({})).resolves.toEqual({ token: "globe" });
    await expect(requests.beginDictation({})).rejects.toThrow("shortcut");
  });

  it("keeps a claimed shortcut through a three-second microphone scan without consuming another press", async ({ onTestFinished }) => {
    const platform = pinPlatform("darwin");
    const state = vi.spyOn(desktopControls, "getState").mockReturnValue({ ...desktopControls.getState(), shortcutEnabled: true });
    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    onTestFinished(() => {
      clock.mockRestore();
      state.mockRestore();
      disposeDictation();
      restorePlatform(platform);
    });
    onRecordingShortcut();
    const shortcutToken: string = mocks.send.toggleRecording.mock.calls.at(-1)?.[0].shortcutToken;
    expect(shortcutToken).toBeTruthy();
    await expect(requests.beginDictation({ nativeMic: true, shortcutToken: "other" })).rejects.toThrow("shortcut");
    const { token } = await requests.beginDictation({ nativeMic: true, shortcutToken });
    clock.mockReturnValue(4000);
    await requests.startRecordingSession({
      ...mixed, tracks: [{ trackKind: "mic", channels: 1 }],
      config: { ...mixed.config, systemAudioEnabled: false }, nativeSystemAudio: false, dictationToken: token,
    });
    expect(mocks.startCapture).toHaveBeenCalledOnce();
  });

  it.for(["promote", "repeat", "late start", "up", "reset", "expired", "disabled", "cancelled", "locked"])(
    "keeps one native start while a hold switches to hands-free (%s)", async (mode, { onTestFinished }) => {
      const platform = pinPlatform("darwin");
      const controls = { ...desktopControls.getState(), shortcutEnabled: true, globeEnabled: true };
      const state = vi.spyOn(desktopControls, "getState").mockReturnValue(controls);
      const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
      onTestFinished(() => {
        clock.mockRestore();
        state.mockRestore();
        disposeDictation();
        restorePlatform(platform);
      });
      onRecordingShortcut("down");
      const token: string = mocks.send.toggleRecording.mock.calls.at(-1)?.[0].shortcutToken;
      const start = {
        ...mixed, tracks: [{ trackKind: "mic" as const, channels: 1 }],
        config: { ...mixed.config, systemAudioEnabled: false }, nativeSystemAudio: false, dictationToken: token,
      };
      clock.mockReturnValue(mode === "expired" ? 3501 : 1200);
      if (mode === "locked") onRecordingShortcut("lock");
      if (mode === "up" || mode === "locked") onRecordingShortcut("up");
      if (mode === "reset") onRecordingShortcut("reset");
      if (mode === "disabled") controls.globeEnabled = false;
      if (mode === "cancelled") await requests.discardDictation({ token });
      if (mode !== "locked") onRecordingShortcut();
      if (mode === "promote" || mode === "repeat" || mode === "late start") {
        expect(mocks.send.toggleRecording).toHaveBeenLastCalledWith({});
        onRecordingShortcut("up");
        if (mode !== "promote") {
          clock.mockReturnValue(1400);
          onRecordingShortcut();
          expect(mocks.send.toggleRecording).toHaveBeenLastCalledWith({});
        }
      } else if (mode !== "locked") {
        const fresh = mocks.send.toggleRecording.mock.calls.at(-1)?.[0].shortcutToken;
        expect(fresh).toBeTruthy();
        expect(fresh).not.toBe(token);
        await expect(requests.startRecordingSession(start)).rejects.toThrow();
        start.dictationToken = fresh;
      }
      if (mode === "late start") {
        clock.mockReturnValue(3501);
        await expect(requests.startRecordingSession(start)).rejects.toThrow();
        expect(mocks.startCapture).not.toHaveBeenCalled();
        return;
      }
      await requests.startRecordingSession(start);
      expect(mocks.startCapture).toHaveBeenCalledOnce();
      await expect(requests.beginDictation({})).rejects.toThrow();
    },
  );

  it.for(["regular", "Fn", "handsFree", "expired", "cancelled", "shutdown", "disabled", "busy", "manual", "retry"])(
    "binds a fresh shortcut directly to one native microphone start (%s)", async (mode, { onTestFinished }) => {
      const platform = pinPlatform("darwin");
      const controls = { ...desktopControls.getState(), shortcutEnabled: true, globeEnabled: true };
      const state = vi.spyOn(desktopControls, "getState").mockReturnValue(controls);
      const begin = vi.spyOn(dictation, "begin");
      const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
      onTestFinished(() => {
        clock.mockRestore();
        state.mockRestore();
        begin.mockRestore();
        disposeDictation();
        restorePlatform(platform);
      });
      function press() {
        onRecordingShortcut(mode === "Fn" ? "down" : mode === "handsFree" ? "toggle" : undefined);
        const token: string = mocks.send.toggleRecording.mock.calls.at(-1)?.[0].shortcutToken;
        expect(token).toBeTruthy();
        return token;
      }
      const stale = press();
      const token = press();
      expect(begin).not.toHaveBeenCalled();
      const mic = {
        ...mixed, tracks: [{ trackKind: "mic" as const, channels: 1 }],
        config: { ...mixed.config, systemAudioEnabled: false }, nativeSystemAudio: false,
      };
      const start = { ...mic, dictationToken: token };
      await expect(requests.startRecordingSession({ ...start, dictationToken: stale })).rejects.toThrow();
      await requests.discardDictation({ token: stale });
      await expect(requests.startRecordingSession({ ...start, nativeMic: undefined })).rejects.toThrow();
      await expect(requests.startRecordingSession({ ...mixed, dictationToken: token })).rejects.toThrow();
      if (mode === "expired") clock.mockReturnValue(3501);
      if (mode === "cancelled") await requests.discardDictation({ token });
      if (mode === "shutdown") disposeDictation();
      if (mode === "disabled") controls.shortcutEnabled = false;
      if (mode === "busy") mocks.hasActiveRecording.mockReturnValueOnce(true);
      if (mode === "manual") {
        await requests.startRecordingSession(mic);
        await expect(requests.startRecordingSession(start)).rejects.toThrow();
        expect(begin).not.toHaveBeenCalled();
        expect(mocks.startCapture).toHaveBeenCalledOnce();
        return;
      }
      if (mode === "retry") {
        mocks.startSession.mockReturnValueOnce(Effect.fail(new Error("disk full")));
        await expect(requests.startRecordingSession(start)).rejects.toThrow();
        await expect(requests.startRecordingSession(start)).rejects.toThrow();
        await requests.startRecordingSession({ ...start, dictationToken: press() });
        expect(mocks.startCapture).toHaveBeenCalledOnce();
        return;
      }
      if (mode !== "regular" && mode !== "Fn" && mode !== "handsFree") {
        await expect(requests.startRecordingSession(start)).rejects.toThrow();
        expect(begin).not.toHaveBeenCalled();
        expect(mocks.startSession).not.toHaveBeenCalled();
        expect(mocks.startCapture).not.toHaveBeenCalled();
        return;
      }
      await requests.startRecordingSession(start);
      await expect(requests.startRecordingSession(start)).rejects.toThrow();
      mocks.hasActiveRecording.mockReturnValueOnce(true);
      onRecordingShortcut();
      expect(mocks.send.toggleRecording).toHaveBeenLastCalledWith({});
      await expect(requests.beginDictation({})).rejects.toThrow();
      expect(begin).toHaveBeenCalledExactlyOnceWith(1000, controls.pasteLastShortcutEnabled === true, token);
      expect(mocks.startCapture).toHaveBeenCalledOnce();
    },
  );

  it("accepts a preload message only from the active dictation after startup", async ({ onTestFinished }) => {
    const { prepareOllamaFillers } = (rpc as unknown as {
      handlers: { messages: { prepareOllamaFillers: (message: unknown) => void } };
    }).handlers.messages;
    const prepare = vi.spyOn(localFillers, "prepareOllamaFillers").mockResolvedValue(undefined);
    const setLanguage = (language: string) => {
      mocks.loadConfig.mockReturnValueOnce(Effect.succeed({ language }));
      loadDictationSettings();
    };
    setLanguage("ja");
    const state = vi.spyOn(desktopControls, "getState").mockReturnValue({ ...desktopControls.getState(), shortcutEnabled: true });
    onTestFinished(() => {
      state.mockRestore();
      prepare.mockRestore();
      setLanguage("");
      mocks.hasActiveRecording.mockReset();
      disposeDictation();
    });
    onRecordingShortcut();
    const { token } = await requests.beginDictation({});
    const owner = { token, sessionId: mixed.sessionId };
    const start = requests.startRecordingSession({
      ...mixed, config: { ...mixed.config, systemAudioEnabled: false }, nativeSystemAudio: false,
      tracks: [{ trackKind: "mic", channels: 1 }], dictationToken: token,
    });
    mocks.hasActiveRecording.mockReturnValue(true);
    prepareOllamaFillers(owner);
    await start;
    prepareOllamaFillers(null);
    prepareOllamaFillers({ ...owner, token: "stale" });
    prepareOllamaFillers({ ...owner, sessionId: "other" });
    setLanguage("de");
    prepareOllamaFillers(owner);
    setLanguage("");
    prepareOllamaFillers(owner);
    expect(prepare).not.toHaveBeenCalled();
    setLanguage("en_GB");
    prepareOllamaFillers(owner);
    await requests.discardDictation({ token });
    prepareOllamaFillers(owner);
    expect(prepare).toHaveBeenCalledExactlyOnceWith();
  });

  it("rejects stale and replayed dictation tokens before opening files or microphone", async ({ onTestFinished }) => {
    const state = vi.spyOn(desktopControls, "getState").mockReturnValue({ ...desktopControls.getState(), shortcutEnabled: true });
    onTestFinished(() => {
      state.mockRestore();
      disposeDictation();
    });
    const mic = {
      ...mixed, tracks: [{ trackKind: "mic" as const, channels: 1 }],
      config: { ...mixed.config, systemAudioEnabled: false }, nativeSystemAudio: false,
    };
    onRecordingShortcut();
    const first = await requests.beginDictation({});
    onRecordingShortcut();
    const second = await requests.beginDictation({});
    await expect(requests.startRecordingSession({ ...mic, dictationToken: first.token })).rejects.toThrow("current dictation");
    expect(mocks.startSession).not.toHaveBeenCalled();
    expect(mocks.startCapture).not.toHaveBeenCalled();
    await requests.discardDictation(first);
    await requests.startRecordingSession({ ...mic, dictationToken: second.token });
    await expect(requests.startRecordingSession({
      ...mic, sessionId: "another", dictationToken: second.token,
    })).rejects.toThrow("current dictation");
    expect(mocks.startSession).toHaveBeenCalledExactlyOnceWith(mic.sessionId, mic.config, mic.tracks);
    expect(mocks.startCapture).toHaveBeenCalledOnce();
  });

  it.for(["release", "click", "lock", "toggle", "reset", "other", "custom", "early", "late", "legacy", "transcribing"])(
    "correlates only the Fn release that stopped this recording (%s)", async (mode, { onTestFinished }) => {
      const platform = pinPlatform("darwin");
      const clock = vi.spyOn(performance, "now").mockReturnValue(100);
      onTestFinished(() => clock.mockRestore());
      const state = vi.spyOn(desktopControls, "getState").mockReturnValue({
        ...desktopControls.getState(), globeEnabled: true, holdAccelerator: mode === "custom" ? "Fn+Space" : "Fn",
      });
      const insert = vi.spyOn(dictation, "requestTranscriptionAndInsertion").mockReturnValue(true);
      onTestFinished(() => {
        state.mockRestore();
        insert.mockRestore();
        disposeDictation();
        restorePlatform(platform);
      });
      const sessionId = mixed.sessionId;
      const config = { ...mixed.config, systemAudioEnabled: false };
      mocks.finalizeRecording.mockReturnValueOnce(Effect.succeed({ id: sessionId }));
      if (mode === "transcribing") {
        const phase = vi.spyOn(dictation, "phase", "get").mockReturnValueOnce("transcribing");
        onTestFinished(() => phase.mockRestore());
      }
      onRecordingShortcut("down");
      const token: string = mocks.send.toggleRecording.mock.calls.at(-1)?.[0].shortcutToken;
      if (mode === "early") onRecordingShortcut("up", 123456789);
      await requests.startRecordingSession({
        ...mixed, config, tracks: [{ trackKind: "mic", channels: 1 }], nativeSystemAudio: false, dictationToken: token,
      });
      if (mode === "lock" || mode === "toggle" || mode === "reset") onRecordingShortcut(mode);
      if (mode === "other") onRecordingShortcut();
      if (mode === "legacy") onRecordingShortcut("up");
      if (mode !== "late") onRecordingShortcut("up", 123456789);
      const timed = ["release", "lock", "toggle", "custom", "click"].includes(mode);
      clock.mockReturnValue(7_000);
      const saving = requests.finalizeRecording({
        sessionId, config, totalChunks: { mic: 0, system: 0 }, ...(mode !== "click" && { holdReleased: true as const }),
        ...(timed && { dictationDrainMs: 12.75 }),
      });
      // The native drain and Library save belong in the Bun interval.
      clock.mockReturnValue(7_100);
      await saving;
      onRecordingShortcut("up", 987654321);
      await requests.finishDictation({ token, recordingId: sessionId });
      expect(insert).toHaveBeenCalledOnce();
      expect(insert.mock.calls[0]?.[7]).toBe(mode === "release" ? 123456789 : undefined);
      expect(insert.mock.calls[0]?.[8]).toEqual(timed ? { rendererMs: 12.75, finalizeAt: 7_000 } : undefined);
      expect(mocks.addRecording.mock.calls[0]?.[0]).not.toHaveProperty("dictationDrainMs");
      expect(JSON.stringify([mocks.addRecording.mock.calls, mocks.send.toggleRecording.mock.calls])).not.toContain("123456789");
    },
  );

  describe("temporary window terms", () => {
    const settings = { apiKey: "", apiBaseUrl: "", model: "whisper-1", useNative: true, language: "ja", windowTerms: true };
    const mic = {
      ...mixed, tracks: [{ trackKind: "mic" as const, channels: 1 }],
      config: { ...mixed.config, systemAudioEnabled: false }, nativeSystemAudio: false,
    };
    const save = { sessionId: mic.sessionId, config: mic.config, totalChunks: { mic: 0, system: 0 } };
    const press = (): string => {
      onRecordingShortcut();
      return mocks.send.toggleRecording.mock.calls.at(-1)?.[0].shortcutToken;
    };

    beforeEach(({ onTestFinished }) => {
      vi.useFakeTimers();
      const platform = pinPlatform("darwin");
      const state = vi.spyOn(desktopControls, "getState").mockReturnValue({ ...desktopControls.getState(), shortcutEnabled: true });
      mocks.loadConfig.mockReturnValue(Effect.succeed(settings));
      mocks.saveConfig.mockReturnValue(Effect.void);
      mocks.captureWindowTerms.mockResolvedValue(["SyntheticTerm"]);
      mocks.finalizeRecording.mockReturnValue(Effect.succeed({ id: mic.sessionId }));
      vi.mocked(startTranscription).mockReturnValue({ status: "transcribing", trackKind: "mic" });
      loadDictationSettings();
      mocks.loadConfig.mockClear();
      onTestFinished(() => {
        state.mockRestore();
        disposeDictation();
        mocks.loadConfig.mockReturnValueOnce(Effect.fail("unavailable"));
        loadDictationSettings();
        restorePlatform(platform);
        vi.useRealTimers();
      });
    });

    it("uses the saved menu language for temporary terms on the next dictation", async () => {
      residentInputs(menuInputs);
      residentStatus(1);
      await chooseResidentInput({ action: "select-language", id: 1, index: 1 });
      residentInputs({ ...menuInputs, editable: false });
      await requests.startRecordingSession({ ...mic, dictationToken: press() });
      expect(dictation.terms?.matches(mic.sessionId, settings)).toBe(false);
      expect(dictation.terms?.matches(mic.sessionId, { ...settings, language: "en" })).toBe(true);
    });

    it("transcribes a resumed mic once for Library after saving and revoking every delivery path", async () => {
      const token = press();
      await requests.startRecordingSession({ ...mic, dictationToken: token });
      await vi.advanceTimersByTimeAsync(30_000);
      const capture = mocks.startCapture.mock.calls[0];
      if (!capture) throw new Error("Expected a microphone");
      const before = Buffer.from([11, 22]);
      const after = Buffer.from([33, 44]);
      mocks.writeChunkSync.mockReturnValue({ success: true, chunkSizeBytes: 2, limitReached: false });
      capture[2](before);
      capture[5]("gap");
      capture[5]("receiving");
      capture[2](after);
      const recordingId = mic.sessionId;
      const tracks = [{ trackKind: "mic", channels: 1, fileSizeBytes: WAV_HEADER_SIZE + before.length + after.length }];
      mocks.finalizeRecording.mockReturnValueOnce(Effect.succeed({ id: recordingId, tracks, config: mic.config }));
      const saved = await requests.finalizeRecording({ ...save, recoverInterruptedDictation: true, incompleteAudio: true });
      expect(mocks.writeChunkSync.mock.calls).toEqual([[recordingId, "mic", before], [recordingId, "mic", after]]);
      expect(mocks.addRecording).toHaveBeenCalledExactlyOnceWith({
        id: recordingId, tracks, config: mic.config, incompleteAudio: true,
      });
      expect(saved.transcription).toEqual({ status: "transcribing", trackKind: "mic" });
      expect(startTranscription).toHaveBeenCalledExactlyOnceWith(recordingId, "mic", expect.any(Function), {
        recoverInterruptedDictation: true,
      });
      expect(mocks.addRecording).toHaveBeenCalledBefore(vi.mocked(startTranscription));
      expect(dictation.phase).toBeUndefined();
      expect(mocks.preview.discard).toHaveBeenCalledWith(recordingId);
      expect(mocks.preview.take).not.toHaveBeenCalled();
      await expect(requests.finishDictation({ token, recordingId })).rejects.toThrow("current dictation");
      await requests.discardDictation({ token });
      const result = { status: "done", trackKind: "mic", text: "Before and after." } as const;
      vi.mocked(startTranscription).mock.calls[0]?.[2](result);
      expect(mocks.send.transcriptionStatus).toHaveBeenCalledExactlyOnceWith({ recordingId, result });
      expect(mocks.send.dictationResult).not.toHaveBeenCalled();
      expect(dictation.canPasteLast()).toBe(false);
      expect(mocks.clipboardReadText).not.toHaveBeenCalled();
      expect(mocks.clipboardWriteText).not.toHaveBeenCalled();
    });

    it.each(["no intent", "manual", "revoked", "cancel during save", "meeting", "write failure", "empty", "API", "invalid settings", "renderer only"])(
      "skips automatic recognition for a partial recording with %s", async (scenario) => {
        const token = scenario === "manual" ? undefined : press();
        await requests.startRecordingSession({ ...mic, dictationToken: token });
        const capture = mocks.startCapture.mock.calls[0];
        if (!capture) throw new Error("Expected a microphone");
        if (scenario !== "renderer only") capture[5]("gap");
        if (scenario === "write failure") capture[4]("Disk full");
        if (scenario === "revoked" && token) await requests.discardDictation({ token });
        if (scenario === "API") mocks.loadConfig.mockReturnValueOnce(Effect.succeed({ ...settings, useNative: false }));
        if (scenario === "invalid settings") mocks.loadConfig.mockReturnValueOnce(Effect.fail("invalid"));
        const tracks = [{ trackKind: "mic", channels: 1, fileSizeBytes: WAV_HEADER_SIZE + (scenario === "empty" ? 0 : 4) }];
        mocks.finalizeRecording.mockReturnValueOnce(Effect.succeed({ id: mic.sessionId, tracks, config: mic.config }));
        if (scenario === "cancel during save" && token) {
          mocks.addRecording.mockReturnValueOnce(Effect.promise(() => requests.discardDictation({ token })));
        }
        const saved = await requests.finalizeRecording({
          ...save, incompleteAudio: true,
          ...(scenario !== "no intent" && { recoverInterruptedDictation: true as const }),
          ...(scenario === "meeting" && { meeting: { startedAtMs: 0, notes: [] } }),
        });
        expect(saved.incompleteAudio).toBe(true);
        expect(saved.transcription).toBeUndefined();
        expect(startTranscription).not.toHaveBeenCalled();
        expect(dictation.phase).toBeUndefined();
      },
    );

    it.each(["shortcut", "Web Audio"])("shares only one scoped getter from %s through final recognition", async mode => {
      const shortcutToken = press();
      const web = mode === "Web Audio";
      const token = web ? (await requests.beginDictation({})).token : shortcutToken;
      await expect(requests.startRecordingSession({ ...mic, dictationToken: "stale" })).rejects.toThrow();
      expect(mocks.captureWindowTerms).not.toHaveBeenCalled();
      await requests.startRecordingSession({ ...mic, dictationToken: token, nativeMic: web ? undefined : mic.nativeMic });
      expect(mocks.loadConfig).not.toHaveBeenCalled();
      expect(mocks.captureWindowTerms).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
      await vi.advanceTimersByTimeAsync(30_000);
      const scope = mocks.preview.start.mock.calls[0]?.[5]?.terms;
      expect(scope?.get()).toEqual(["SyntheticTerm"]);
      await requests.finalizeRecording(save);
      await requests.finishDictation({ token, recordingId: mic.sessionId });
      const options = vi.mocked(startTranscription).mock.calls[0]?.[3];
      expect(options?.terms?.get).toBe(scope.get);
      expect(options?.terms?.get()).toEqual(["SyntheticTerm"]);
      expect(mocks.captureWindowTerms).toHaveBeenCalledOnce();
      expect(JSON.stringify([mocks.startSession.mock.calls, mocks.addRecording.mock.calls,
        ...Object.values(mocks.send).map(send => send.mock.calls)])).not.toContain("SyntheticTerm");
      await requests.setTranscriptionConfig({ ...settings, windowTerms: false });
      expect(scope.get()).toBeUndefined();
      expect(scope.signal.aborted).toBe(true);
    });

    it.each([
      { useNative: false }, { useNative: "true" }, { windowTerms: undefined }, { windowTerms: "true" },
      { language: "" }, { language: " " }, { language: "bad locale" },
    ])("does not probe for ineligible saved settings %o", async override => {
      mocks.loadConfig.mockReturnValue(Effect.succeed({ ...settings, ...override }));
      loadDictationSettings();
      await requests.startRecordingSession({ ...mic, dictationToken: press() });
      expect(mocks.captureWindowTerms).not.toHaveBeenCalled();
    });

    it("uses only successful saves after a failed preload and skips manual or meeting starts", async () => {
      mocks.loadConfig.mockReturnValueOnce(Effect.fail("unavailable"));
      loadDictationSettings();
      mocks.saveConfig.mockReturnValueOnce(Effect.fail(new Error("disk full")));
      await expect(requests.setTranscriptionConfig(settings)).rejects.toThrow("disk full");
      await requests.startRecordingSession({ ...mic, dictationToken: press() });
      await requests.cancelRecording(save);
      await requests.setTranscriptionConfig(settings);
      await requests.startRecordingSession(mic);
      await requests.startRecordingSession({ ...mic, meeting: true });
      expect(mocks.captureWindowTerms).not.toHaveBeenCalled();
      await requests.startRecordingSession({ ...mic, dictationToken: press() });
      expect(mocks.captureWindowTerms).toHaveBeenCalledOnce();
    });

    it.each(["stop", "cancel", "promotion", "gap", "shutdown", "start failure", "save failure", "settings"])(
      "ignores even a successful late probe after %s", async outcome => {
        const probe = Promise.withResolvers<readonly string[]>();
        mocks.captureWindowTerms.mockReturnValueOnce(probe.promise);
        const token = press();
        if (outcome === "start failure") mocks.startCapture.mockRejectedValueOnce(new Error("denied"));
        const started = requests.startRecordingSession({ ...mic, dictationToken: token });
        const scope = dictation.terms;
        expect(scope).toBeDefined();
        if (outcome === "start failure") await expect(started).rejects.toThrow("denied");
        else await started;
        if (outcome === "stop") {
          await requests.finalizeRecording(save);
          await requests.finishDictation({ token, recordingId: mic.sessionId });
          expect(startTranscription).toHaveBeenCalledOnce();
          expect(vi.mocked(startTranscription).mock.calls[0]?.[3]?.terms).toBeUndefined();
        }
        if (outcome === "cancel") await requests.cancelRecording(save);
        if (outcome === "promotion") {
          await requests.discardDictation({ token });
          expect(mocks.preview.promote).toHaveBeenCalledExactlyOnceWith(mic.sessionId);
        }
        if (outcome === "gap") mocks.startCapture.mock.calls[0]?.[5]("gap");
        if (outcome === "shutdown") disposeDictation();
        if (outcome === "save failure") {
          mocks.addRecording.mockReturnValueOnce(Effect.fail(new Error("disk full")));
          await expect(requests.finalizeRecording(save)).rejects.toThrow("disk full");
        }
        if (outcome === "settings") await requests.setTranscriptionConfig({ ...settings, language: "en" });
        expect(scope?.signal.aborted).toBe(true);
        probe.resolve(["SyntheticTerm"]);
        await probe.promise;
        expect(scope?.get()).toBeUndefined();
      },
    );
  });

  it.for(["insert", "SpeechTranscriber", "promote", "promote while loading", "cancel", "manual", "whisper", "short", "save failure", "revoked"])(
    "defers local shortcut recognition and scopes it to capture (%s)", async (scenario, { onTestFinished }) => {
      vi.useFakeTimers();
      const platform = pinPlatform("darwin");
      const state = vi.spyOn(desktopControls, "getState").mockReturnValue({ ...desktopControls.getState(), shortcutEnabled: true });
      const begin = vi.spyOn(dictation, "begin").mockReturnValue({ token: "preview", startupSettled: Promise.resolve() });
      const insert = vi.spyOn(dictation, "requestTranscriptionAndInsertion").mockReturnValue(true);
      onTestFinished(() => {
        state.mockRestore();
        begin.mockRestore();
        insert.mockRestore();
        disposeDictation();
        restorePlatform(platform);
        vi.useRealTimers();
      });
      const token = "preview";
      const config = { ...mixed.config, systemAudioEnabled: false };
      const sessionId = mixed.sessionId;
      const tracks = [{ trackKind: "mic" as const, channels: 1 }];
      const gate = Promise.withResolvers<void>();
      const promoted = scenario === "promote" || scenario === "promote while loading";
      mocks.loadConfig.mockReturnValue(Effect.promise(async () => {
        await gate.promise;
        return { useNative: scenario !== "whisper", language: "ja", speechTranscriber: promoted || scenario === "SpeechTranscriber" };
      }));
      onRecordingShortcut();
      await requests.beginDictation({ nativeMic: true });
      await requests.startRecordingSession({
        ...mixed, config, tracks, nativeSystemAudio: false,
        ...(scenario === "manual" ? {} : { dictationToken: token }),
      });
      expect(canPromoteMeeting()).toBe(scenario !== "manual");
      expect(mocks.loadConfig).not.toHaveBeenCalled();
      if (scenario === "promote") await requests.discardDictation({ token });
      if (scenario !== "short") await vi.advanceTimersByTimeAsync(40_000);
      if (scenario === "promote while loading") {
        expect(mocks.loadConfig).toHaveBeenCalledOnce();
        expect(mocks.preview.start).not.toHaveBeenCalled();
        await requests.discardDictation({ token });
      }
      if (scenario === "cancel" || scenario === "short") {
        await requests.cancelRecording({ sessionId });
        expect(canQuitNatively()).toBe(true);
      }
      gate.resolve();
      await vi.advanceTimersByTimeAsync(1);
      expect(insert).not.toHaveBeenCalled();
      expect(mocks.clipboardReadText).not.toHaveBeenCalled();
      expect(mocks.clipboardWriteText).not.toHaveBeenCalled();
      if (["cancel", "short", "manual", "whisper"].includes(scenario)) {
        expect(mocks.preview.start).not.toHaveBeenCalled();
        expect(mocks.loadConfig).toHaveBeenCalledTimes(scenario === "cancel" || scenario === "whisper" ? 1 : 0);
        return;
      }
      if (promoted) {
        expect(mocks.preview.start).toHaveBeenCalledExactlyOnceWith(sessionId, "/tmp/fake-session", config, tracks, "ja");
      } else {
        expect(mocks.preview.start).toHaveBeenCalledExactlyOnceWith(
          sessionId, "/tmp/fake-session", config, tracks, "ja", { terms: undefined, speechTranscriber: scenario === "SpeechTranscriber" },
        );
      }
      mocks.finalizeRecording.mockReturnValueOnce(scenario === "save failure"
        ? Effect.fail(new Error("disk full")) : Effect.succeed({ id: sessionId }));
      const saving = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      if (scenario !== "save failure") {
        mocks.addRecording.mockReturnValueOnce(Effect.promise(() => {
          saving.resolve();
          return release.promise;
        }));
      }
      const saved = requests.finalizeRecording({
        sessionId, config, totalChunks: { mic: 0, system: 0 },
        meeting: promoted ? { startedAtMs: 12000, notes: [] } : undefined,
      });
      expect(mocks.preview.quiesce).toHaveBeenCalledExactlyOnceWith(sessionId);
      expect(mocks.preview.quiesce).toHaveBeenCalledBefore(mocks.stopCapture);
      if (scenario === "save failure") {
        expect(mocks.preview.finish).not.toHaveBeenCalled();
        await expect(saved).rejects.toThrow("disk full");
        expect(canQuitNatively()).toBe(true);
        expect(mocks.preview.discard).toHaveBeenCalledWith(sessionId);
        return;
      }
      await saving.promise;
      expect(residentStatus()).toEqual({
        status: "saving", mode: promoted ? "meeting" : "dictation", canQuit: false, canPaste: false,
      });
      expect(mocks.preview.finish).not.toHaveBeenCalled();
      if (scenario === "revoked") await requests.discardDictation({ token });
      release.resolve();
      await saved;
      if (scenario === "revoked") {
        expect(mocks.preview.discard).toHaveBeenCalledWith(sessionId);
        expect(mocks.preview.finish).not.toHaveBeenCalled();
        return;
      }
      expect(mocks.preview.finish).toHaveBeenCalledExactlyOnceWith(sessionId);
      expect(mocks.preview.discard).not.toHaveBeenCalled();
      if (promoted) {
        await expect(requests.finishDictation({ token, recordingId: sessionId })).rejects.toThrow("current dictation");
        return;
      }
      await requests.finishDictation({ token, recordingId: sessionId });
      expect(insert.mock.calls[0]?.[6]).toBe(mocks.preview.take);
    },
  );

  it.for(["done", "error", "reject", "discard", "orphan", "meeting"])(
    "leaves the Mac WAV for immediate dictation before compression (%s)", async (outcome, { onTestFinished }) => {
      // Audio storage is selected at module initialization, including on Linux CI.
      vi.resetModules();
      const platform = pinPlatform("darwin");
      onTestFinished(() => restorePlatform(platform));
      const mac = await import("./rpc.js");
      const service = (await import("./services/DictationService.js")).dictation;
      const handlers = (mac.rpc as unknown as { handlers: { requests: RequestHandlers } }).handlers.requests;
      const state = vi.spyOn(mac.desktopControls, "getState").mockReturnValue({ ...mac.desktopControls.getState(), shortcutEnabled: true });
      const insert = vi.spyOn(service, "requestTranscriptionAndInsertion").mockReturnValue(outcome !== "reject");
      onTestFinished(() => {
        state.mockRestore();
        insert.mockRestore();
        mac.disposeDictation();
        mac.disposeNativeTracks();
      });
      const sessionId = mixed.sessionId;
      const config = { ...mixed.config, systemAudioEnabled: false };
      mac.onRecordingShortcut();
      const { token } = await handlers.beginDictation({});
      await handlers.startRecordingSession({
        ...mixed, config, dictationToken: token, tracks: [{ trackKind: "mic", channels: 1 }], nativeSystemAudio: false,
      });
      mocks.finalizeRecording.mockReturnValueOnce(Effect.succeed({ id: sessionId }));
      await handlers.finalizeRecording({
        sessionId, config, totalChunks: { mic: 0, system: 0 },
        meeting: outcome === "meeting" ? { startedAtMs: 12000, notes: [] } : undefined,
      });
      if (outcome !== "meeting") {
        expect(mocks.audioMaintenance).not.toHaveBeenCalled();
        expect(mocks.storageBusy?.(sessionId)).toBe(true);
        expect(mocks.storageBusy?.("other")).toBe(false);
        expect(mac.residentStatus()).toMatchObject({ status: "saving", mode: "dictation", canQuit: false });
        if (outcome === "orphan") {
          expect((await handlers.getPermissionStatus({})).retryAfterMs).toBeGreaterThan(0);
          expect(await handlers.requestDictationAccess({ kind: "microphone" })).toEqual({ success: false });
          expect(mocks.getPermissionStatus).not.toHaveBeenCalled();
          const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 60_000);
          onTestFinished(() => clock.mockRestore());
          expect(mocks.storageBusy?.(sessionId)).toBe(false);
          mocks.getPermissionStatus.mockResolvedValueOnce({ speech: "granted" });
          expect(await handlers.getPermissionStatus({})).toEqual({ speech: "granted" });
          mocks.requestDictationAccess.mockResolvedValueOnce(true);
          expect(await handlers.requestDictationAccess({ kind: "microphone" })).toEqual({ success: true });
          expect(mac.canQuitNatively()).toBe(true);
          return;
        }
        if (outcome === "discard") await handlers.discardDictation({ token });
        else {
          await handlers.finishDictation({ token, recordingId: sessionId });
          if (outcome === "done" || outcome === "error") {
            expect(mocks.audioMaintenance).not.toHaveBeenCalled();
            const result = { status: outcome, trackKind: "mic" } as const;
            insert.mock.calls[0]?.[3]?.(result);
            expect(mocks.send.transcriptionStatus).toHaveBeenCalledWith({ recordingId: sessionId, result });
            await Promise.resolve();
            expect(mocks.audioMaintenance).not.toHaveBeenCalled();
            service.discard(token);
            await Promise.resolve();
            const writing = Promise.withResolvers<void>();
            mocks.updateRecording.mockReturnValueOnce(Effect.promise(() => writing.promise));
            insert.mock.calls[0]?.[2]({ token, recordingId: sessionId, status: "inserted", text: "draft" });
            expect(mac.canQuitNatively()).toBe(false);
            writing.resolve();
            await vi.waitFor(() => expect(mac.canQuitNatively()).toBe(true));
          }
        }
      }
      expect(mocks.storageBusy?.(sessionId)).toBe(false);
      expect(mocks.audioMaintenance).toHaveBeenCalledOnce();
    },
  );

  it.for(["persisted", "disk-write failure"])("returns finished dictation even when the Library text is %s", async (condition, { onTestFinished }) => {
    const snapshot = desktopControls.getState();
    const state = vi.spyOn(desktopControls, "getState").mockReturnValue({ ...snapshot, shortcutEnabled: true });
    const target = { bindingStatus: Promise.resolve("unsupported-focus"), insert: vi.fn(), cancel: vi.fn() };
    const text = "明日の予定";
    const open = vi.fn(() => target);
    let complete!: () => void;
    const isolated = new DictationService(open, (_id, _kind, notify) => {
      complete = () => notify({ status: "done", text, trackKind: "mic" });
      return { status: "transcribing" };
    }, "darwin");
    const begin = vi.spyOn(dictation, "begin").mockImplementation(() => isolated.begin());
    const requestInsertion = vi.spyOn(dictation, "requestTranscriptionAndInsertion")
      .mockImplementation((...args) => isolated.requestTranscriptionAndInsertion(...args));
    onTestFinished(() => {
      state.mockRestore();
      begin.mockRestore();
      requestInsertion.mockRestore();
      isolated.discardCurrentSession();
      disposeDictation();
    });
    let clipboard = "before recording";
    mocks.clipboardReadText.mockImplementationOnce(() => clipboard);
    mocks.clipboardWriteText.mockImplementationOnce((value: string) => { clipboard = value; });
    onRecordingShortcut();
    const { token } = await requests.beginDictation({});
    const config = { ...mixed.config, systemAudioEnabled: false };
    await requests.startRecordingSession({
      ...mixed, config, dictationToken: token, tracks: [{ trackKind: "mic", channels: 1 }], nativeSystemAudio: false,
    });
    clipboard = "copied while speaking";
    expect(open).not.toHaveBeenCalled();
    mocks.finalizeRecording.mockReturnValueOnce(Effect.succeed({ id: mixed.sessionId }));
    await requests.finalizeRecording({ sessionId: mixed.sessionId, config, totalChunks: { mic: 0, system: 0 } });
    if (process.platform === "darwin") {
      expect(mocks.addRecording).toHaveBeenLastCalledWith(expect.objectContaining({
        formattedDictationPending: true, pendingTranscripts: { mic: true },
      }));
      if (condition === "disk-write failure") mocks.updateRecording.mockReturnValueOnce(Effect.fail("Synthetic storage failure"));
    }
    expect(clipboard).toBe("copied while speaking");
    mocks.audioMaintenance.mockClear();
    expect(await requests.finishDictation({ token, recordingId: mixed.sessionId })).toEqual({ success: true });
    clipboard = "copied while waiting";
    expect(open).not.toHaveBeenCalled();
    expect(mocks.clipboardReadText).not.toHaveBeenCalled();
    expect(mocks.clipboardWriteText).not.toHaveBeenCalled();
    complete();
    await vi.waitFor(() => expect(mocks.send.dictationResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      token, recordingId: mixed.sessionId, status: "copy", reason: "unsupported-focus", copiedToClipboard: true,
    })));
    if (process.platform === "darwin") {
      expect(mocks.audioMaintenance).toHaveBeenCalledOnce();
      expect(mocks.updateRecording).toHaveBeenLastCalledWith(mixed.sessionId, {
        formattedDictation: text, formattedDictationPending: undefined,
      }, true);
    }
    expect(open).toHaveBeenCalledOnce();
    expect(target.insert).not.toHaveBeenCalled();
    expect(clipboard).toBe(text);
    expect(mocks.clipboardReadText).toHaveBeenCalledOnce();
    expect(mocks.clipboardWriteText).toHaveBeenCalledExactlyOnceWith(text);
    if (process.platform === "darwin") {
      expect(mocks.updateRecording.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.send.dictationResult.mock.invocationCallOrder[0]!);
    }
  });

  it.for(["Fn", "legacy", "off", "manual", "cancel", "failure", "broken log"])(
    "times only the first stored native dictation samples (%s)", async (mode, { onTestFinished }) => {
      const platform = pinPlatform("darwin");
      const state = vi.spyOn(desktopControls, "getState").mockReturnValue({
        ...desktopControls.getState(), shortcutEnabled: true, globeEnabled: true,
      });
      const clock = vi.spyOn(performance, "now").mockReturnValue(0);
      const log = vi.spyOn(console, "info").mockImplementation(() => {
        if (mode === "broken log") throw new Error("sink closed");
      });
      vi.stubEnv("CROSS_RECORDER_TRACE_MIC_START", mode === "off" ? undefined : "1");
      onTestFinished(() => {
        vi.unstubAllEnvs();
        log.mockRestore();
        clock.mockRestore();
        state.mockRestore();
        disposeDictation();
        restorePlatform(platform);
      });
      let dictationToken: string | undefined;
      if (mode !== "manual") {
        onRecordingShortcut(mode === "Fn" ? "down" : undefined);
        clock.mockReturnValue(9);
        dictationToken = mode === "legacy" ? (await requests.beginDictation({})).token
          : mocks.send.toggleRecording.mock.calls.at(-1)?.[0].shortcutToken;
      }
      clock.mockReturnValue(25);
      mocks.startSession.mockReturnValueOnce(Effect.sync(() => {
        clock.mockReturnValue(30);
        return { success: true, filePath: "/tmp/secret" };
      }));
      const head = Buffer.from([12, 34]);
      mocks.writeChunkSync.mockImplementation((_id, _track, data: Buffer) => ({
        success: true, chunkSizeBytes: data.length, limitReached: false,
      }));
      const samples = (write: (buffer: Buffer) => void) => {
        write(Buffer.alloc(0));
        clock.mockReturnValue(120);
        write(head);
        clock.mockReturnValue(140);
        write(Buffer.from([56, 78]));
      };
      if (mode === "Fn" || mode === "failure") {
        mocks.startCapture.mockImplementationOnce(async (_id, _rate, write) => {
          samples(write);
          if (mode === "failure") throw new Error("helper failed");
        });
      }
      const job = requests.startRecordingSession({
        ...mixed, dictationToken, config: { ...mixed.config, systemAudioEnabled: false },
        tracks: [{ trackKind: "mic", channels: 1 }], nativeSystemAudio: false,
      });
      if (mode === "failure") await expect(job).rejects.toThrow("helper failed");
      else await job;
      if (mode === "cancel") await requests.cancelRecording({ sessionId: mixed.sessionId });
      if (mode !== "Fn" && mode !== "failure") samples(mocks.startCapture.mock.calls[0]?.[2]);
      await Promise.resolve();
      expect(mocks.writeChunkSync).toHaveBeenNthCalledWith(2, mixed.sessionId, "mic", head);
      if (mode === "Fn" || mode === "legacy" || mode === "broken log") {
        expect(log).toHaveBeenCalledExactlyOnceWith('[MicStart] {"requestMs":25,"fileMs":5,"captureMs":90,"totalMs":120}');
      } else {
        expect(log).not.toHaveBeenCalled();
      }
    },
  );

  it("stores first native microphone PCM while dictation startup is pending", async ({ onTestFinished }) => {
    const snapshot = desktopControls.getState();
    const state = vi.spyOn(desktopControls, "getState").mockReturnValue({ ...snapshot, shortcutEnabled: true });
    let settleStartup!: () => void;
    const startupSettled = new Promise<void>((resolve) => { settleStartup = resolve; });
    const begin = vi.spyOn(dictation, "begin").mockReturnValue({ token: "binding", startupSettled });
    onTestFinished(() => {
      settleStartup();
      state.mockRestore();
      begin.mockRestore();
      disposeDictation();
    });

    onRecordingShortcut();
    const accepted = vi.fn();
    const job = withPlatform("darwin", () => requests.beginDictation({ nativeMic: true }));
    void job.then(accepted);
    await Promise.resolve();
    expect(accepted).toHaveBeenCalledWith({ token: "binding" });
    const started = vi.fn();
    const session = requests.startRecordingSession({
      ...mixed, dictationToken: "binding", config: { ...mixed.config, systemAudioEnabled: false },
      tracks: [{ trackKind: "mic", channels: 1 }], nativeSystemAudio: false,
    }).then(started);
    await vi.waitFor(() => expect(mocks.startCapture).toHaveBeenCalledOnce());
    const mic = mocks.startCapture.mock.calls[0];
    if (!mic) throw new Error("Expected microphone startup during dictation startup");
    expect(mic[7]).toBe(startupSettled);
    mocks.writeChunkSync.mockReturnValue({ success: true, chunkSizeBytes: 2, limitReached: false });
    const firstSamples = Buffer.from([1, 2]);
    mic[2](firstSamples);
    expect(mocks.writeChunkSync).toHaveBeenCalledExactlyOnceWith(mixed.sessionId, "mic", firstSamples);
    expect(started).not.toHaveBeenCalled();
    settleStartup();
    await session;
    expect(started).toHaveBeenCalledOnce();
  });

  it.for(["write failure", "gap", "recovery", "Web Audio timeout"])("revokes backend insertion after %s", async (condition, { onTestFinished }) => {
    const snapshot = desktopControls.getState();
    const state = vi.spyOn(desktopControls, "getState").mockReturnValue({ ...snapshot, shortcutEnabled: true });
    const begin = vi.spyOn(dictation, "begin").mockReturnValue({ token: "late", startupSettled: Promise.resolve() });
    const discard = vi.spyOn(dictation, "discard");
    onTestFinished(() => {
      state.mockRestore();
      begin.mockRestore();
      discard.mockRestore();
      disposeDictation();
    });
    onRecordingShortcut();
    const { token } = await requests.beginDictation({});
    const config = { ...mixed.config, systemAudioEnabled: false };
    const web = condition === "Web Audio timeout";
    await requests.startRecordingSession({
      ...mixed, nativeMic: web ? undefined : mixed.nativeMic, config, dictationToken: token, tracks: [{ trackKind: "mic", channels: 1 }], nativeSystemAudio: false,
    });
    const mic = mocks.startCapture.mock.calls[0];
    if (web) {
      expect(mic).toBeUndefined();
    } else if (!mic) throw new Error("Expected a native microphone");
    else if (condition === "write failure") {
      mocks.stopCapture.mockImplementationOnce(async () => mic[4]("Disk full"));
    } else {
      mic[5]("gap");
      if (condition === "recovery") mic[5]("receiving");
      expect(mocks.send.nativeMicReceiveState).toHaveBeenLastCalledWith({
        sessionId: mixed.sessionId, status: condition === "gap" ? "gap" : "receiving",
      });
      expect(mocks.stopCapture).not.toHaveBeenCalled();
    }
    const original = { id: mixed.sessionId };
    mocks.finalizeRecording.mockReturnValueOnce(Effect.succeed(original));
    const saved = await requests.finalizeRecording({
      ...(web && { incompleteAudio: true as const }),
      sessionId: mixed.sessionId, config, totalChunks: { mic: 0, system: 0 },
    });
    expect(saved).toEqual({ ...original, incompleteAudio: true });
    expect(mocks.preview.discard).toHaveBeenCalledWith(mixed.sessionId);
    expect(mocks.preview.finish).not.toHaveBeenCalled();
    expect(original).not.toHaveProperty("incompleteAudio");
    expect(mocks.addRecording).toHaveBeenLastCalledWith(saved);
    expect(discard).toHaveBeenCalledExactlyOnceWith("late");
    await expect(requests.finishDictation({ token: "late", recordingId: saved.id })).rejects.toThrow("current dictation");
  });

  it.each([true, false])("protects a mixed meeting with a Web Audio timeout (native gap: %s)", async (gap) => {
    const { sessionId, config } = mixed;
    await requests.startRecordingSession({ ...mixed, nativeMic: undefined });
    if (gap) mocks.startCapture.mock.calls[0]?.[5]("gap");
    const meeting = { startedAtMs: 0, notes: [] };
    const request = { sessionId, config, totalChunks: { mic: 1, system: 0 } };
    mocks.finalizeRecording.mockReturnValueOnce(Effect.succeed({ id: sessionId }));
    const saved = await requests.finalizeRecording({ ...request, meeting, incompleteAudio: true });
    expect(saved).toEqual({ id: sessionId, meeting, incompleteAudio: true });
    expect(mocks.addRecording).toHaveBeenLastCalledWith(saved);
    expect(mocks.preview.finish).not.toHaveBeenCalled();
  });

  it.each(["mic", "system"] as const)("keeps the %s save drain open after a helper error", async (track) => {
    await requests.startRecordingSession(mixed);
    const capture = mocks.startCapture.mock.calls[track === "mic" ? 0 : 1];
    if (!capture) throw new Error("Missing native track");
    const { sessionId, config } = mixed;
    const tail = Buffer.from("tail");
    mocks.writeChunkSync.mockReturnValueOnce({ success: true, chunkSizeBytes: tail.length, limitReached: false });
    mocks.finalizeRecording.mockReturnValueOnce(Effect.succeed({ id: sessionId }));
    mocks.isDraining.mockReturnValueOnce(true);
    const drain = Promise.withResolvers<void>();
    mocks.stopCapture.mockReturnValueOnce(drain.promise).mockReturnValueOnce(drain.promise);
    const saved = requests.finalizeRecording({
      sessionId, config, totalChunks: { mic: 0, system: 0 }, meeting: { startedAtMs: 0, notes: [] },
    });
    await vi.waitFor(() => expect(mocks.stopCapture).toHaveBeenCalledTimes(2));
    capture[4]("disconnected");
    capture[2](tail);
    drain.resolve();
    await expect(saved).resolves.toMatchObject({ incompleteAudio: true });
    expect(mocks.stopCapture.mock.calls).toEqual([[sessionId, true], [sessionId, true]]);
    expect(mocks.isDraining).toHaveBeenCalledExactlyOnceWith(sessionId);
    const error = track === "mic" ? mocks.send.nativeMicError : mocks.send.nativeSystemAudioError;
    expect(error).toHaveBeenCalledExactlyOnceWith({ sessionId, reason: "disconnected" });
    expect(mocks.writeChunkSync).toHaveBeenCalledWith(sessionId, track, tail);
    expect(mocks.preview.discard).toHaveBeenCalledWith(sessionId);
    expect(mocks.preview.finish).not.toHaveBeenCalled();
  });

  it("waits for both final pipe reads before sealing either WAV file", async () => {
    let release!: () => void;
    mocks.stopCapture.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    mocks.finalizeRecording.mockReturnValueOnce(Effect.succeed({ id: mixed.sessionId }));
    const saved = requests.finalizeRecording({
      sessionId: mixed.sessionId, config: mixed.config, totalChunks: { mic: 0, system: 0 },
    });
    await vi.waitFor(() => expect(mocks.stopCapture.mock.calls).toEqual([["background", true], ["background", true]]));
    expect(mocks.finalizeRecording).not.toHaveBeenCalled();
    release();
    await expect(saved).resolves.toEqual(process.platform === "darwin"
      ? { id: mixed.sessionId, audioStorage: "wav" }
      : { id: mixed.sessionId });
  });

  it("tears down both producers and discards files if microphone permission was denied", async () => {
    mocks.startCapture.mockRejectedValueOnce(new Error("Microphone permission denied"));
    await expect(requests.startRecordingSession(mixed)).rejects.toThrow("Microphone permission denied");
    expect(mocks.stopCapture.mock.calls).toEqual([["background", false], ["background", false]]);
    expect(mocks.cancelSession).toHaveBeenCalledExactlyOnceWith("background");
  });

  it("does not open a microphone if cancellation overtakes creation of the WAV files", async () => {
    let release!: () => void;
    const created = new Promise<void>((resolve) => { release = resolve; });
    mocks.startSession.mockReturnValueOnce(Effect.promise(() => created));
    const request = requests.startRecordingSession(mixed);
    expect(withPlatform("darwin", residentStatus)).toMatchObject({ status: "starting", mode: "recorder", canQuit: false });
    await requests.cancelRecording({ sessionId: "background" });
    release();
    await expect(request).rejects.toThrow();
    expect(mocks.startCapture).not.toHaveBeenCalled();
    expect(mocks.cancelSession).toHaveBeenCalledWith("background");
  });

  it("rejects a late startup acknowledgement after cancelling an open microphone", async () => {
    let release!: () => void;
    mocks.startCapture.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const request = requests.startRecordingSession(mixed);
    await vi.waitFor(() => expect(mocks.startCapture).toHaveBeenCalledTimes(2));
    await requests.cancelRecording({ sessionId: "background" });
    expect(mocks.stopCapture.mock.calls).toEqual([["background", false], ["background", false]]);
    release();
    await expect(request).rejects.toThrow();
  });

  it("keeps a nonempty RPC message without exposing file details on write failure", async () => {
    const failure = new FileWriteError({ path: "/private/audio.wav", reason: "disk full" });
    mocks.writeChunk.mockReturnValueOnce(Effect.fail(failure));
    await expect(requests.saveRecordingChunk({
      sessionId: "browser-session", trackKind: "mic", chunkIndex: 0, pcmData: "AAAAAA==",
    })).rejects.toMatchObject({ message: "An error has occurred", cause: failure });
  });

  it("notifies the renderer for browser chunks with the affected session and track", async () => {
    mocks.writeChunk
      .mockReturnValueOnce(Effect.succeed({ success: true, chunkSizeBytes: 4, limitReached: true }))
      .mockReturnValueOnce(Effect.succeed({ success: true, chunkSizeBytes: 0, limitReached: false }));
    const params = { sessionId: "browser-session", trackKind: "mic" as const, chunkIndex: 0, pcmData: Buffer.alloc(8).toString("base64") };
    await expect(requests.saveRecordingChunk(params)).resolves.toMatchObject({ success: true, chunkSizeBytes: 4 });
    await requests.saveRecordingChunk({ ...params, chunkIndex: 1 });
    expect(mocks.send.recordingTrackLimitReached).toHaveBeenCalledExactlyOnceWith({ sessionId: "browser-session", trackKind: "mic", reason: "wav-size-limit" });
  });

  it.each([false, true])("native の上限で対象セッションを停止する（通知送信失敗: %s）", async (deliveryFails) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    if (deliveryFails) mocks.send.recordingTrackLimitReached.mockImplementation(() => { throw new Error("Renderer disconnected"); });
    mocks.writeChunkSync
      .mockReturnValueOnce({ success: true, chunkSizeBytes: 4, limitReached: true })
      .mockReturnValueOnce({ success: true, chunkSizeBytes: 0, limitReached: false });
    await requests.startRecordingSession({
      sessionId: "native-session",
      config: { sampleRate: 48000, channels: 2, bitDepth: 16, micEnabled: false, systemAudioEnabled: true, micDeviceId: null },
      tracks: [{ trackKind: "system", channels: 2 }],
      nativeSystemAudio: true,
    });
    const [captureCall] = mocks.startCapture.mock.calls;
    if (!captureCall) throw new Error("Native capture was not started");
    const writeChunk = captureCall[2] as (buffer: Buffer) => void;
    writeChunk(Buffer.alloc(8));
    writeChunk(Buffer.alloc(8));
    expect(mocks.writeChunkSync).toHaveBeenCalledWith("native-session", "system", Buffer.alloc(8));
    expect(mocks.send.recordingTrackLimitReached).toHaveBeenCalledExactlyOnceWith({ sessionId: "native-session", trackKind: "system", reason: "wav-size-limit" });
    expect(mocks.stopCapture).toHaveBeenCalledExactlyOnceWith("native-session");
    expect(error).toHaveBeenCalledTimes(deliveryFails ? 1 : 0);
    error.mockRestore();
  });

  it("keeps a completed write successful when the renderer transport fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.send.recordingTrackLimitReached.mockImplementation(() => { throw new Error("Renderer disconnected"); });
    mocks.writeChunk.mockReturnValue(Effect.succeed({ success: true, chunkSizeBytes: 4, limitReached: true }));
    await expect(requests.saveRecordingChunk({ sessionId: "s1", trackKind: "mic", chunkIndex: 0, pcmData: "AAAAAA==" })).resolves.toEqual({ success: true, chunkSizeBytes: 4 });
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
  it("native 状態と障害の送信に開始セッションの識別子を維持する", async () => {
    await requests.startRecordingSession({
      sessionId: "native-session",
      config: { sampleRate: 48000, channels: 2, bitDepth: 16, micEnabled: false, systemAudioEnabled: true, micDeviceId: null },
      tracks: [{ trackKind: "system", channels: 2 }], nativeSystemAudio: true,
    });
    const call = mocks.startCapture.mock.calls[0];
    if (!call) throw new Error("Native capture was not started");
    const failure = call[4] as (reason: string) => void;
    const receipt = call[5] as (status: "gap" | "receiving") => void;
    failure("EOF");
    expect(mocks.send.nativeSystemAudioError).toHaveBeenCalledExactlyOnceWith({ sessionId: "native-session", reason: "EOF" });
    receipt("gap");
    receipt("receiving");
    expect(mocks.send.nativeSystemAudioReceiveState.mock.calls).toEqual([
      [{ sessionId: "native-session", status: "gap" }],
      [{ sessionId: "native-session", status: "receiving" }],
    ]);
  });

});

it("waits for startup to settle before acknowledging WebView dictation", async ({ onTestFinished }) => {
  let settleStartup!: () => void;
  const startupSettled = new Promise<void>((resolve) => { settleStartup = resolve; });
  const snapshot = desktopControls.getState();
  const state = vi.spyOn(desktopControls, "getState").mockReturnValue({ ...snapshot, shortcutEnabled: true });
  const begin = vi.spyOn(dictation, "begin").mockReturnValue({ token: "job", startupSettled });
  onTestFinished(() => {
    state.mockRestore();
    begin.mockRestore();
    disposeDictation();
  });
  const before = performance.now();
  onRecordingShortcut();
  const acknowledged = vi.fn();
  const request = requests.beginDictation({}).then(acknowledged);
  await Promise.resolve();
  expect(acknowledged).not.toHaveBeenCalled();
  expect(begin.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(before);
  settleStartup();
  await request;
  expect(acknowledged).toHaveBeenCalledWith({ token: "job" });
});
