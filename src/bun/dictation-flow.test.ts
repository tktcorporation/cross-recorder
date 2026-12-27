import { afterAll, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as RecordingManager from "./services/RecordingManager.js";
import type { CrossRecorderRPC } from "../shared/rpc-schema.js";
import { withPlatform } from "./services/testHelpers/platformMock.js";
import { canPromoteMeeting, desktopControls, disposeDictation, onPasteLastShortcut, onRecordingShortcut, pasteFromMenu, rpc } from "./rpc.js";

const fixture = await vi.hoisted(async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const os = await vi.importActual<typeof import("node:os")>("node:os");
  const path = await vi.importActual<typeof import("node:path")>("node:path");
  return {
    home: fs.mkdtempSync(path.join(os.tmpdir(), "dictation-flow-")),
    lookup: vi.fn(),
    insert: vi.fn(async (_text: string) => "paste-sent"),
    clipboardWriteText: vi.fn(),
    result: vi.fn(),
    library: vi.fn(),
  };
});

vi.mock("node:os", () => ({ homedir: () => fixture.home }));
vi.mock("electrobun/main", () => ({
  Utils: { clipboardWriteText: fixture.clipboardWriteText, clipboardReadText: vi.fn() },
  BrowserView: {
    defineRPC: (options: object) => ({
      ...options, send: { toggleRecording: vi.fn(), dictationResult: fixture.result, transcriptionStatus: fixture.library },
    }),
  },
}));
vi.mock("./services/DictationService.js", async (original) => {
  const service = await original<typeof import("./services/DictationService.js")>();
  const dictation = new service.DictationService(() => {
    fixture.lookup();
    return { bindingStatus: Promise.resolve("ready"), insert: fixture.insert, cancel: vi.fn() };
  }, undefined, "darwin");
  return { ...service, dictation };
});

type Requests = CrossRecorderRPC["bun"]["requests"];
type Handlers = { [K in keyof Requests]: (params: Requests[K]["params"]) => Promise<Requests[K]["response"]> };
const request = (rpc as unknown as { handlers: { requests: Handlers } }).handlers.requests;
afterAll(() => {
  disposeDictation();
  vi.restoreAllMocks();
  fs.rmSync(fixture.home, { force: true, recursive: true });
});

it.for(["enabled", "menu", "off at keypress", "global disabled", "paste disabled"])("keeps Mac insertion and respects Paste Last opt-in (%s) across failed deletes", async (mode, context) => {
  vi.clearAllMocks();
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const file = (await req.formData()).get("file");
      if (!(file instanceof File) || file.size !== 48) return new Response("Invalid WAV", { status: 400 });
      return new Response("えっと、明日 は 東京 に 行く 。");
    },
  });
  context.onTestFinished(() => server.stop(true));
  desktopControls.attach({ dispose: vi.fn() }, { register: () => true, unregister: () => true },
    onRecordingShortcut, undefined, onPasteLastShortcut);
  context.onTestFinished(() => desktopControls.dispose());
  await request.setGlobalShortcut({ enabled: true });
  await request.setPasteLastShortcut({ enabled: mode !== "off at keypress" });
  await request.setTranscriptionConfig({
    apiBaseUrl: server.url.href, apiKey: "fixture", language: "ja", model: "whisper-1", useNative: false,
  });
  await expect(request.beginDictation({})).rejects.toThrow("shortcut");
  onRecordingShortcut();
  if (mode === "off at keypress") await request.setPasteLastShortcut({ enabled: true });
  const { token } = await request.beginDictation({});
  await expect(request.beginDictation({})).rejects.toThrow("shortcut");
  const config = {
    sampleRate: 48000, channels: 1, bitDepth: 16,
    micEnabled: true, systemAudioEnabled: false, micDeviceId: null,
  };
  const sessionId = "speech";
  await request.startRecordingSession({ sessionId, dictationToken: token, config, tracks: [{ trackKind: "mic", channels: 1 }] });
  await request.saveRecordingChunk({ sessionId, trackKind: "mic", chunkIndex: 0, pcmData: "AQIDBA==" });
  const finish = { token, recordingId: sessionId };
  await expect(request.finishDictation(finish)).rejects.toThrow("current dictation");
  await request.finalizeRecording({ sessionId, config, totalChunks: { mic: 1, system: 0 } });
  await expect(request.finishDictation({ ...finish, recordingId: "other" })).rejects.toThrow("current dictation");
  expect(fixture.lookup).not.toHaveBeenCalled();
  const insertion = Promise.withResolvers<string>();
  fixture.insert.mockImplementationOnce(() => insertion.promise);
  const failure = RecordingManager.deleteRecording("missing");
  const deletion = vi.spyOn(RecordingManager, "deleteRecording")
    .mockReturnValueOnce(failure)
    .mockReturnValueOnce(failure);
  context.onTestFinished(() => deletion.mockRestore());
  await request.finishDictation({
    ...finish, preferences: { cleanup: true, replacements: [{ from: "東京", to: "Tokyo" }] },
  });
  await expect(request.finishDictation(finish)).rejects.toThrow("current dictation");
  await vi.waitFor(() => expect(fixture.insert).toHaveBeenCalledOnce());
  await expect(request.deleteRecording({ recordingId: sessionId })).rejects.toThrow();
  if (mode === "global disabled") {
    await request.setGlobalShortcut({ enabled: false });
    await request.setGlobalShortcut({ enabled: true });
    await request.setPasteLastShortcut({ enabled: true });
  }
  insertion.resolve("paste-sent");
  await vi.waitFor(() => expect(fixture.result).toHaveBeenCalledOnce());
  expect(fixture.library).toHaveBeenCalledExactlyOnceWith({
    recordingId: sessionId, result: { status: "done", trackKind: "mic", text: "えっと、明日 は 東京 に 行く 。" },
  });
  expect(fixture.lookup).toHaveBeenCalledOnce();
  expect(fixture.insert).toHaveBeenCalledExactlyOnceWith("明日はTokyoに行く。");
  expect(fixture.clipboardWriteText).not.toHaveBeenCalled();
  expect(fixture.result).toHaveBeenCalledWith({
    ...finish, status: "paste-sent", text: "明日はTokyoに行く。", raw: "えっと、明日 は 東京 に 行く 。",
  });
  expect((await request.getRecordings({}))[0]?.transcripts?.mic).toBe("えっと、明日 は 東京 に 行く 。");
  await expect(request.deleteRecording({ recordingId: sessionId })).rejects.toThrow();
  if (mode === "paste disabled") {
    await request.setPasteLastShortcut({ enabled: false });
    await request.setPasteLastShortcut({ enabled: true });
  }
  // Match the injected Mac service when checking the host's platform-specific menu policy.
  const paste = () => withPlatform("darwin", mode === "menu" ? () => pasteFromMenu(123) : onPasteLastShortcut);
  paste();
  if (mode !== "enabled" && mode !== "menu") {
    expect(fixture.lookup).toHaveBeenCalledOnce();
    await request.deleteRecording({ recordingId: sessionId });
    return;
  }
  await vi.waitFor(() => expect(fixture.insert).toHaveBeenCalledTimes(2));
  expect(fixture.insert).toHaveBeenLastCalledWith("明日はTokyoに行く。");
  expect(fixture.library).toHaveBeenCalledOnce();
  expect(fixture.result).toHaveBeenCalledOnce();
  expect(fixture.clipboardWriteText).not.toHaveBeenCalled();
  await request.deleteRecording({ recordingId: sessionId });
  paste();
  expect(fixture.lookup).toHaveBeenCalledTimes(2);
});

it("keeps the original WAV and meeting notes but revokes insertion even without a discard notification", async () => {
  vi.spyOn(desktopControls, "getState").mockReturnValue({
    shortcutEnabled: true, shortcutAvailable: true, accelerator: "CommandOrControl+Shift+R",
  });
  const config = {
    sampleRate: 48000, channels: 1, bitDepth: 16,
    micEnabled: true, systemAudioEnabled: false, micDeviceId: null,
  };
  const sessionId = "meeting";
  fixture.lookup.mockClear();
  onRecordingShortcut();
  const { token } = await request.beginDictation({});
  expect(canPromoteMeeting()).toBe(false);
  await request.startRecordingSession({ sessionId, dictationToken: token, config, tracks: [{ trackKind: "mic", channels: 1 }] });
  expect(canPromoteMeeting()).toBe(true);
  for (const chunkIndex of [0, 1]) {
    await request.saveRecordingChunk({
      sessionId, trackKind: "mic", chunkIndex,
      pcmData: Buffer.alloc(96_000, chunkIndex + 1).toString("base64"),
    });
  }
  const meeting = { startedAtMs: 1000, notes: [{ atMs: 1500, text: "来週リリース" }] };
  const recorded = await request.finalizeRecording({ sessionId, config, totalChunks: { mic: 2, system: 0 }, meeting });
  expect(canPromoteMeeting()).toBe(false);
  expect(recorded.durationMs).toBe(2000);
  const saved = (await request.getRecordings({})).filter((clip) => clip.id === sessionId);
  expect(saved).toHaveLength(1);
  expect(saved[0]?.meeting).toEqual(meeting);
  const data = fs.readFileSync(recorded.tracks[0]?.filePath ?? "");
  expect(data[44]).toBe(1);
  expect(data[44 + 96_000]).toBe(2);
  await expect(request.finishDictation({ token, recordingId: sessionId })).rejects.toThrow("current dictation");
  expect(fixture.lookup).not.toHaveBeenCalled();
});
