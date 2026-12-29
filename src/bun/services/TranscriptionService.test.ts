import { afterAll, expect, it, vi } from "vitest";
import { Effect } from "effect";
import * as fs from "node:fs";
import * as path from "node:path";
import type { TrackKind, TranscriptionResult } from "../../shared/types.js";
import { APP_DATA_DIR, TRANSCRIPTION_CONFIG_FILE, WAV_HEADER_SIZE } from "../../shared/constants.js";
import { useRecordingStore } from "../../mainview/stores/recordingStore.js";
import { DictationService } from "./DictationService.js";
import { startSession, writeChunk, finalizeRecording } from "./FileService.js";
import { fileIdentity } from "./AudioStorage.js";
import { addRecording, deleteRecording, getRecordings, updateRecording } from "./RecordingManager.js";
import { isTranscribing, loadConfig, saveConfig, startTranscription, transcribe } from "./TranscriptionService.js";
import { pinPlatform, restorePlatform } from "./testHelpers/platformMock.js";
import { NoSpeechError, transcribeDictationWav } from "./SpeechChunks.js";
import { readPartialTranscript } from "../../shared/transcriptGaps.js";

const home = await vi.hoisted(async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const os = await vi.importActual<typeof import("node:os")>("node:os");
  const path = await vi.importActual<typeof import("node:path")>("node:path");
  return fs.mkdtempSync(path.join(os.tmpdir(), "transcription-test-"));
});
vi.mock("node:os", () => ({ homedir: () => home, tmpdir: () => home }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, writeFileSync: vi.fn(actual.writeFileSync) };
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

async function run<A, E>(effect: Effect.Effect<A, E>) {
  const exit = await Effect.runPromiseExit(effect);
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  return exit.value;
}

it("persists only a boolean opt-in and never enables it through missing settings", async () => {
  const file = path.join(home, APP_DATA_DIR, TRANSCRIPTION_CONFIG_FILE);
  const defaults = await run(loadConfig());
  expect(defaults.windowTerms).toBe(false);
  const malformed = { ...defaults, windowTerms: ["SyntheticTerm"], terms: ["SyntheticTerm"] };
  // @ts-expect-error Malformed settings at the RPC boundary.
  await run(saveConfig(malformed));
  expect(fs.readFileSync(file, "utf8")).not.toContain("SyntheticTerm");
  fs.writeFileSync(file, "null");
  expect(await run(loadConfig())).toEqual(defaults);
  for (const saved of [{ language: "ja" }, { useNative: true }, malformed]) {
    fs.writeFileSync(file, JSON.stringify({ windowTerms: true, ...saved }));
    expect((await run(loadConfig())).windowTerms).toBe(false);
  }
  await run(saveConfig({ ...defaults, windowTerms: true }));
  expect((await run(loadConfig())).windowTerms).toBe(true);
});

it("keeps the existing settings format unless SpeechTranscriber is explicitly enabled", async () => {
  const file = path.join(home, APP_DATA_DIR, TRANSCRIPTION_CONFIG_FILE);
  const settings = await run(loadConfig());
  expect(settings).not.toHaveProperty("speechTranscriber");
  await run(saveConfig(settings));
  for (const saved of [{ language: "ja" }, { useNative: true }, { ...settings, speechTranscriber: "true" }]) {
    fs.writeFileSync(file, JSON.stringify({ speechTranscriber: true, ...saved }));
    expect(await run(loadConfig())).not.toHaveProperty("speechTranscriber");
  }
  await run(saveConfig({ ...settings, speechTranscriber: true }));
  expect(await run(loadConfig())).toEqual({ ...settings, speechTranscriber: true });
  await run(saveConfig({ ...settings, speechTranscriber: false }));
  expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(settings);
});

it("passes the live getter only to the matching fresh local microphone job", async context => {
  const platform = pinPlatform("darwin");
  const native = await import("./NativeTranscription.js");
  const available = vi.spyOn(native, "isAvailable").mockReturnValue(true);
  const capture = vi.spyOn(native, "captureWindowTerms").mockResolvedValue(["SyntheticTerm"]);
  const recognize = vi.spyOn(native, "transcribeDictation").mockResolvedValue({ text: "hello", incomplete: false });
  const service = new DictationService();
  context.onTestFinished(() => {
    service.discardCurrentSession();
    capture.mockRestore();
    recognize.mockRestore();
    available.mockRestore();
    restorePlatform(platform);
  });
  const id = "live-mic";
  const config = {
    sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null,
  };
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", Buffer.alloc(4)));
  const recording = {
    ...await run(finalizeRecording(id, config, { mic: 1, system: 0 })),
    audioStorage: "wav", formattedDictationPending: true, pendingTranscripts: { mic: true },
  } as const;
  await run(addRecording(recording));
  const settings = { apiKey: "", apiBaseUrl: "", model: "whisper-1", language: "ja", useNative: true, windowTerms: true };
  const { token } = service.begin();
  service.collectTerms(token, id, settings.language);
  await run(saveConfig(settings));
  const terms = service.terms;
  const takePreview = vi.fn();
  const file = path.join(recording.filePath, "mic.wav");
  const onLanguage = vi.fn();
  await run(transcribe(recording, "mic", { terms, takePreview, onLanguage }));
  expect(onLanguage).toHaveBeenCalledExactlyOnceWith("ja-JP");
  const standard = { speechTranscriber: false, getTerms: terms?.get };
  expect(takePreview).toHaveBeenCalledExactlyOnceWith(id, "mic", "ja-JP", standard);
  expect(recognize).toHaveBeenCalledExactlyOnceWith(file, "ja-JP", undefined, undefined, standard);
  expect(recognize.mock.calls[0]?.[4]?.getTerms?.()).toEqual(["SyntheticTerm"]);
  expect(fs.readFileSync(path.join(recording.filePath, "mic-transcription.txt"), "utf8")).toBe("hello");
  expect(JSON.stringify(await run(getRecordings()))).not.toContain("SyntheticTerm");
  await run(transcribe(recording, "mic", { takePreview }));
  expect(takePreview).toHaveBeenLastCalledWith(id, "mic", "ja-JP");
  expect(recognize).toHaveBeenLastCalledWith(file, "ja-JP", undefined, undefined);
  await run(saveConfig({ ...settings, language: "en" }));
  await run(transcribe(recording, "mic", { terms, takePreview }));
  expect(recognize).toHaveBeenLastCalledWith(file, "en-US", undefined, undefined);
  await run(saveConfig({ ...settings, windowTerms: false }));
  await run(transcribe(recording, "mic", { terms, takePreview }));
  expect(recognize).toHaveBeenLastCalledWith(file, "ja-JP", undefined, undefined);
  await run(saveConfig({ ...settings, speechTranscriber: true }));
  const live = { speechTranscriber: true, getTerms: terms?.get };
  const cache = new Map();
  takePreview.mockReturnValueOnce(cache);
  await run(transcribe(recording, "mic", { terms, takePreview }));
  expect(takePreview).toHaveBeenLastCalledWith(id, "mic", "ja-JP", live);
  expect(recognize).toHaveBeenLastCalledWith(file, "ja-JP", cache, undefined, live);
  const saved = (await run(getRecordings())).find(item => item.id === id);
  if (!saved?.transcripts?.mic) throw new Error("Missing dictation");
  takePreview.mockClear();
  await run(transcribe(saved, "mic", { terms, takePreview }));
  expect(takePreview).not.toHaveBeenCalled();
  expect(recognize).toHaveBeenLastCalledWith(file, "ja-JP", undefined, "complete", { speechTranscriber: true });
  expect(capture).toHaveBeenCalledOnce();
});

it.for([
  [" ja-JP", true, true],
  ["jpn", true, true],
  ["jpn", true, false],
  ["jpn", false, true],
] as const)("keeps %s through Library gap repair (SpeechTranscriber %s → %s)", async ([language, first, second], context) => {
  const platform = pinPlatform("darwin");
  const native = await import("./NativeTranscription.js");
  const available = vi.spyOn(native, "isAvailable").mockReturnValue(true);
  const recognize = vi.spyOn(native, "transcribeDictation")
    .mockImplementationOnce((file, locale) => transcribeDictationWav(file, locale,
      vi.fn(async () => "。").mockRejectedValueOnce(new NoSpeechError("No speech", true)).mockResolvedValueOnce("前。")))
    .mockResolvedValueOnce({ text: "前。後。", incomplete: false, repaired: true });
  context.onTestFinished(() => {
    recognize.mockRestore();
    available.mockRestore();
    restorePlatform(platform);
  });
  const id = "dictation-partial";
  const config = { sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true, systemAudioEnabled: false, micDeviceId: null };
  const settings = { apiKey: "", apiBaseUrl: "", model: "whisper-1", language, useNative: true, speechTranscriber: first };
  await run(saveConfig(settings));
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", Buffer.alloc(20 * 48000 * 2, 7)));
  const recording = await run(finalizeRecording(id, config, { mic: 1, system: 0 }));
  await run(addRecording(recording));
  const onLanguage = vi.fn();
  await run(transcribe(recording, "mic", { onLanguage }));
  const row = (await run(getRecordings())).find(item => item.id === id);
  const saved = row?.meetingRepairs?.mic;
  if (!row?.transcripts?.mic || !saved) throw new Error("Missing partial transcript");
  expect(saved.language).toBe("ja-JP");
  expect(onLanguage).toHaveBeenCalledExactlyOnceWith(saved.language);
  expect(readPartialTranscript(row.transcripts.mic, row.transcriptSegments?.mic, saved.plan, saved.language))
    .toEqual({ text: "前。", ranges: ["00:10–00:20"], label: "未認識" });
  await run(saveConfig({ ...settings, language: first === second ? "ja-JP" : language, speechTranscriber: second }));
  await run(transcribe(row, "mic"));
  const attempt = recognize.mock.calls.at(-1);
  expect(attempt?.[1]).toBe("ja-JP");
  expect(attempt?.[3]).toEqual({ text: row.transcripts.mic, segments: row.transcriptSegments?.mic, plan: saved.plan });
  expect(attempt?.[4]?.speechTranscriber === true).toBe(second);
  await run(deleteRecording(id));
});

it.for([
  [" ja-JP", "ja-JP", true],
  ["ja", "ja", true],
  ["ja", "ja_JP", true],
  ["ja", "en", false],
] as const)("reads and retries interrupted gaps with setting %s and saved locale %s", async ([language, savedLanguage, canRetry], context) => {
  const platform = pinPlatform("darwin");
  const native = await import("./NativeTranscription.js");
  const available = vi.spyOn(native, "isAvailable").mockReturnValue(true);
  const local = vi.spyOn(native, "localFileRecognizer").mockResolvedValue(vi.fn(async () => "。")
    .mockRejectedValueOnce(new NoSpeechError("No speech", true))
    .mockResolvedValueOnce("前。"));
  const retry = vi.spyOn(native, "transcribeDictation").mockResolvedValue({
    text: "前。後。", incomplete: false, repaired: true,
  });
  context.onTestFinished(() => {
    retry.mockRestore();
    local.mockRestore();
    available.mockRestore();
    restorePlatform(platform);
  });
  const id = "interrupted-partial";
  const config = { sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true, systemAudioEnabled: false, micDeviceId: null };
  await run(saveConfig({ apiKey: "", apiBaseUrl: "", model: "whisper-1", language, useNative: true }));
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", Buffer.alloc(20 * 48000 * 2, 7)));
  const recording = { ...await run(finalizeRecording(id, config, { mic: 1, system: 0 })), incompleteAudio: true as const };
  await run(addRecording(recording));
  await run(transcribe(recording, "mic", { recoverInterruptedDictation: true }));
  expect(local).toHaveBeenCalledExactlyOnceWith("ja-JP");
  const row = (await run(getRecordings())).find(item => item.id === id);
  const saved = row?.meetingRepairs?.mic;
  if (!row?.transcripts?.mic || !saved) throw new Error("Missing partial transcript");
  expect(readPartialTranscript(row.transcripts.mic, row.transcriptSegments?.mic, saved.plan, saved.language))
    .toEqual({ text: "前。", ranges: ["00:10–00:20"], label: "未認識" });
  // Older Library entries kept the selected language rather than the locale
  // passed to Apple Speech. Never retry a gap under an unrelated locale.
  const legacy = { ...row, meetingRepairs: { mic: { ...saved, language: savedLanguage } } };
  await run(transcribe(legacy, "mic"));
  expect(retry).toHaveBeenCalledWith(row.tracks[0]?.filePath, "ja-JP", undefined, canRetry ? {
    text: row.transcripts.mic, segments: row.transcriptSegments?.mic, plan: saved.plan,
  } : "partial", { speechTranscriber: false });
  await run(deleteRecording(id));
});

it.for([
  ["en", "en-US"], ["hi", "hi-IN"], ["es_MX", "es-MX"],
] as const)("recognizes both sides of a microphone interruption with the local %s model", async ([language, locale], context) => {
  const platform = pinPlatform("darwin");
  const native = await import("./NativeTranscription.js");
  const available = vi.spyOn(native, "isAvailable").mockReturnValue(true);
  const ordinary = vi.spyOn(native, "transcribeDictation").mockRejectedValue(new Error("Unexpected ordinary recognition"));
  const recognize = vi.fn(async (file: string) => {
    const pcm = fs.readFileSync(file).subarray(WAV_HEADER_SIZE);
    return [pcm[0] === 11 && "Before", pcm.at(-1) === 44 && "after."].filter(Boolean).join(" ");
  });
  const local = vi.spyOn(native, "localFileRecognizer").mockResolvedValue(recognize);
  const upload = vi.fn().mockRejectedValue(new Error("Unexpected upload"));
  vi.stubGlobal("fetch", upload);
  context.onTestFinished(() => {
    vi.unstubAllGlobals();
    local.mockRestore();
    ordinary.mockRestore();
    available.mockRestore();
    restorePlatform(platform);
  });

  const id = "interrupted";
  const settings = { apiKey: "unused", apiBaseUrl: "https://example.invalid", model: "whisper-1", language, useNative: true,
    speechTranscriber: true };
  const config = { sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true, systemAudioEnabled: false, micDeviceId: null };
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  const before = Buffer.alloc(96000, 11);
  const after = Buffer.alloc(96000, 44);
  await run(writeChunk(id, "mic", before));
  await run(writeChunk(id, "mic", after));
  const recording = { ...await run(finalizeRecording(id, config, { mic: 2, system: 0 })), incompleteAudio: true as const };
  await run(addRecording(recording));
  const options = { recoverInterruptedDictation: true as const };
  const events: TranscriptionResult[] = [];
  const notify = (event: TranscriptionResult) => events.push(event);
  const attempt = async (outcome: "done" | "error") => {
    events.length = 0;
    const progress = startTranscription(id, "mic", notify, options);
    expect(startTranscription(id, "mic", notify, options)).toBe(progress);
    await vi.waitFor(() => expect(events[1]?.status).toBe(outcome));
    expect(events).toHaveLength(2);
    expect(isTranscribing(id)).toBe(false);
  };
  // The settings may have changed since the stop request admitted this job.
  await run(saveConfig({ ...settings, useNative: false }));
  await attempt("error");
  await run(saveConfig({ ...settings, language: "" }));
  await attempt("error");
  await run(saveConfig(settings));
  available.mockReturnValueOnce(false);
  await attempt("error");
  expect(local).not.toHaveBeenCalled();
  await attempt("done");
  expect(local).toHaveBeenCalledExactlyOnceWith(locale);
  expect(recognize.mock.calls).toEqual([[recording.tracks[0]?.filePath, {
    frames: 96000, rate: 48000, recovering: false,
  }]]);
  expect(events[1]?.text).toBe("Before after.");
  const history = (await run(getRecordings())).filter(item => item.id === id);
  expect(history).toEqual([{ ...recording, transcription: events[1], transcripts: { mic: "Before after." } }]);
  expect(fs.readFileSync(path.join(recording.filePath, "mic-transcription.txt"), "utf8")).toBe("Before after.");
  expect(fs.readFileSync(path.join(recording.filePath, "mic.wav")).subarray(WAV_HEADER_SIZE).equals(Buffer.concat([before, after]))).toBe(true);
  await run(deleteRecording(id));
  await attempt("error");
  expect(recognize).toHaveBeenCalledOnce();
  expect(fs.existsSync(recording.filePath)).toBe(false);
  expect(ordinary).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it("acknowledges once, sends the WAV with its basename and persists a retry after failure", async (context) => {
  const uploads: FormData[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      uploads.push(await request.formData());
      return uploads.length === 1
        ? new Response("Busy", { status: 503 })
        : new Response("  こんにちは  ");
    },
  });
  context.onTestFinished(() => server.stop(true));
  await run(saveConfig({
    apiKey: "local-test",
    apiBaseUrl: server.url.href,
    model: "whisper-1",
    language: "ja",
    useNative: false,
    windowTerms: true,
    speechTranscriber: true,
  }));

  const config = {
    sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null,
  };
  const id = "speech";
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", Buffer.from([1, 2, 3, 4])));
  const recording = await run(finalizeRecording(id, config, { mic: 1, system: 0 }));
  await run(addRecording(recording));

  const updates: TranscriptionResult[] = [];
  const notify = (status: TranscriptionResult) => updates.push(status);
  const pending = startTranscription(id, "mic", notify);
  expect(pending).toEqual({ status: "transcribing", trackKind: "mic" });
  expect(startTranscription(id, "system", notify)).toMatchObject({ status: "error", trackKind: "system" });
  expect(startTranscription(id, "mic", notify)).toEqual(pending);
  const second = vi.fn();
  expect(startTranscription(id, "mic", second)).toEqual(pending);
  expect(updates).toEqual([pending]);
  await vi.waitFor(() => expect(updates[1]?.status).toBe("error"));
  expect(updates[1]?.error).toContain("503");
  expect(second).toHaveBeenCalledExactlyOnceWith(updates[1]);
  expect(uploads).toHaveLength(1);

  expect(startTranscription(id, "mic", notify)).toEqual(pending);
  await vi.waitFor(() => expect(updates[3]?.status).toBe("done"));
  expect(second).toHaveBeenCalledOnce();
  expect(uploads).toHaveLength(2);
  const file = uploads[1]?.get("file");
  if (!(file instanceof File)) throw new Error("Expected a multipart file");
  expect(file.name).toBe("mic.wav");
  expect(Buffer.from(await file.arrayBuffer())).toEqual(fs.readFileSync(path.join(recording.filePath, "mic.wav")));
  expect(uploads[1]?.get("language")).toBe("ja");
  expect(Array.from(uploads[1]?.keys() ?? [])).toEqual(["file", "model", "language", "response_format"]);
  expect(updates[3]?.text).toBe("こんにちは");
  expect((await run(getRecordings())).find((item) => item.id === id)?.transcription).toEqual(updates[3]);
});

it("reuses the saved dictation marker until success and protects later retries", async (context) => {
  const manager = await import("./RecordingManager.js");
  const update = vi.spyOn(manager, "updateRecording");
  context.onTestFinished(() => update.mockRestore());
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("hello") });
  context.onTestFinished(() => server.stop(true));
  const id = "pending-dictation";
  const config = {
    sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null,
  };
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", Buffer.alloc(4)));
  await run(addRecording({
    ...await run(finalizeRecording(id, config, { mic: 1, system: 0 })),
    audioStorage: "wav", formattedDictationPending: true, pendingTranscripts: { mic: true },
  }));
  const settings = { apiKey: "", apiBaseUrl: server.url.href, model: "whisper-1", language: "ja", useNative: false };
  async function attempt(status: "error" | "done") {
    const updates: TranscriptionResult[] = [];
    startTranscription(id, "mic", result => updates.push(result));
    await vi.waitFor(() => expect(updates[1]?.status).toBe(status));
    return (await run(getRecordings())).find(row => row.id === id);
  }

  await run(saveConfig(settings));
  expect((await attempt("error"))?.pendingTranscripts).toEqual({ mic: true });
  expect(update).not.toHaveBeenCalled();
  await run(saveConfig({ ...settings, apiKey: "local-test" }));
  expect(await attempt("done")).toMatchObject({ pendingTranscripts: {}, transcripts: { mic: "hello" } });
  expect(update).toHaveBeenCalledExactlyOnceWith(id, expect.objectContaining({ pendingTranscripts: {} }), true);
  await run(saveConfig(settings));
  expect((await attempt("error"))?.pendingTranscripts).toEqual({ mic: true });
  expect(update).toHaveBeenLastCalledWith(id, { pendingTranscripts: { mic: true } }, true);
});

it("delivers completion to the library after cancelling insertion without a second upload", async (context) => {
  const upload = vi.fn(() => new Response("saved text"));
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: upload });
  context.onTestFinished(() => server.stop(true));
  await run(saveConfig({
    apiKey: "local-test", apiBaseUrl: server.url.href, model: "whisper-1",
    language: "ja", useNative: false,
  }));
  const id = "cancel-insertion";
  const config = {
    sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null,
  };
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", Buffer.alloc(4)));
  await run(addRecording(await run(finalizeRecording(id, config, { mic: 1, system: 0 }))));

  const target = { insert: vi.fn(async () => "inserted"), cancel: vi.fn() };
  const dictation = new DictationService(() => target);
  const { token } = dictation.begin();
  const onInsertion = vi.fn();
  dictation.requestTranscriptionAndInsertion(token, id, onInsertion);
  dictation.discard(token);

  const library = vi.fn();
  expect(startTranscription(id, "mic", library)).toEqual({ status: "transcribing", trackKind: "mic" });
  await vi.waitFor(() => expect(library).toHaveBeenCalledExactlyOnceWith({
    status: "done", trackKind: "mic", text: "saved text",
  }));
  expect(upload).toHaveBeenCalledOnce();
  expect(onInsertion).not.toHaveBeenCalled();
  expect(target.insert).not.toHaveBeenCalled();
});

it("reports lookup failure and releases the job", async () => {
  const updates: TranscriptionResult[] = [];
  for (const track of ["mic", "system"] as const) {
    const active: boolean[] = [];
    startTranscription("missing", track, (status) => {
      active.push(isTranscribing());
      updates.push(status);
    });
    await vi.waitFor(() => expect(updates.at(-1)).toEqual({
      status: "error", trackKind: track, error: "Recording not found",
    }));
    expect(active).toEqual([true, false]);
  }
});

it("keeps legacy microphone text when transcribing system audio and retrying after reloading the library", async (context) => {
  let fail = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const file = (await request.formData()).get("file");
      if (fail) return new Response("Busy", { status: 503 });
      return new Response(file instanceof File && file.name === "system.wav" ? "speaker" : "voice");
    },
  });
  context.onTestFinished(() => server.stop(true));
  await run(saveConfig({
    apiKey: "local-test", apiBaseUrl: server.url.href, model: "whisper-1",
    language: "ja", useNative: false,
  }));
  const config = {
    sampleRate: 48000, channels: 2, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: true, micDeviceId: null,
  };
  const id = "dual-source";
  await run(startSession(id, config, [
    { trackKind: "mic", channels: 1 },
    { trackKind: "system", channels: 2 },
  ]));
  await run(writeChunk(id, "mic", Buffer.alloc(4)));
  await run(writeChunk(id, "system", Buffer.alloc(8)));
  const recording = await run(finalizeRecording(id, config, { mic: 1, system: 1 }));
  await run(addRecording({
    ...recording,
    transcription: { status: "done", text: "legacy" },
  }));

  async function transcribeAndReload(track: "mic" | "system") {
    const updates: TranscriptionResult[] = [];
    startTranscription(id, track, (status) => updates.push(status));
    await vi.waitFor(() => expect(updates[1]?.status).toBe(fail ? "error" : "done"));
    return (await run(getRecordings())).find((item) => item.id === id);
  }

  const migrated = await transcribeAndReload("system");
  expect(migrated?.transcripts).toEqual({ mic: "legacy", system: "speaker" });
  expect(migrated?.transcription?.trackKind).toBe("system");

  const refreshed = await transcribeAndReload("mic");
  expect(refreshed?.transcripts).toEqual({ mic: "voice", system: "speaker" });
  expect(refreshed?.transcription?.trackKind).toBe("mic");

  fail = true;
  expect(await transcribeAndReload("system")).toEqual(refreshed);
  expect(fs.readFileSync(path.join(recording.filePath, "system-transcription.txt"), "utf8")).toBe("speaker");
});

it("does not upload dictation when selected Mac recognition is unavailable", async (context) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  if (!platform) throw new Error("Missing platform descriptor");
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  context.onTestFinished(() => { Object.defineProperty(process, "platform", platform); });
  const native = await import("./NativeTranscription.js");
  const available = vi.spyOn(native, "isAvailable").mockReturnValue(false);
  context.onTestFinished(() => { available.mockRestore(); });
  const uploads = vi.fn(() => new Response("API result"));
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: uploads });
  context.onTestFinished(() => server.stop(true));
  await run(saveConfig({
    apiKey: "local-test", apiBaseUrl: server.url.href, model: "whisper-1",
    language: "ja", useNative: true,
  }));
  const id = "private";
  const config = {
    sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null,
  };
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", Buffer.alloc(4)));
  await run(addRecording(await run(finalizeRecording(id, config, { mic: 1, system: 0 }))));
  const updates: TranscriptionResult[] = [];
  startTranscription(id, "mic", (status) => updates.push(status), { allowNativeFallback: false });
  await vi.waitFor(() => expect(updates.at(-1)?.status).toBe("error"));
  expect(updates.at(-1)?.error).toContain("音声は送信していません");
  // A direct Library retry cannot bypass an explicit on-device choice.
  // Switching back to Standard must not upload a repair either.
  const saved = (await run(getRecordings())).find(item => item.id === id);
  if (!saved?.tracks[0]) throw new Error("Missing recording");
  const source = fileIdentity(saved.tracks[0].filePath);
  if (!source) throw new Error("Missing audio");
  const plan = { rate: 48000, channels: 1, frames: 2,
    gaps: [{ startFrame: 1, endFrame: 2, textOffset: 1, segmentIndex: 1 }] };
  for (const host of ["darwin", "linux"] as const) {
    pinPlatform(host);
    await run(saveConfig({ ...await run(loadConfig()), speechTranscriber: true }));
    await expect(run(transcribe(saved, "mic"))).rejects.toThrow("音声は送信していません");
    await run(saveConfig({ ...await run(loadConfig()), speechTranscriber: false }));
    const partial = { ...saved, meetingRepairs: { mic: { language: "ja-JP", plan, source } } };
    await expect(run(transcribe(partial, "mic"))).rejects.toThrow("音声は送信していません");
  }
  expect(uploads).not.toHaveBeenCalled();
  const interrupted = { ...saved, incompleteAudio: true as const, transcripts: { mic: "以前の文" } };
  await expect(run(transcribe(interrupted, "mic"))).rejects.toThrow("音声は送信していません");
  expect(uploads).not.toHaveBeenCalled();
  await run(saveConfig({ ...await run(loadConfig()), useNative: false }));
  await expect(run(transcribe(interrupted, "mic"))).resolves.toMatchObject({ text: "API result" });
  expect(uploads).toHaveBeenCalledTimes(1);
});

const meetingInputs: Array<{ name: string; sources: [TrackKind, ...TrackKind[]] }> = [
  { name: "microphone only", sources: ["mic"] },
  { name: "system only", sources: ["system"] },
  { name: "microphone and system", sources: ["mic", "system"] },
];

it.for(meetingInputs)("transcribes $name through the library action", async ({ name, sources }, context) => {
  const store = useRecordingStore.getState;
  context.onTestFinished(() => store().reset());
  const uploads: Array<{ name: string; pcm: Buffer; channels: number }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const form = await request.formData();
      const file = form.get("file");
      if (form.get("response_format") !== "verbose_json") return new Response("Missing timestamps", { status: 400 });
      if (!(file instanceof File)) return new Response("Missing WAV", { status: 400 });
      const wav = Buffer.from(await file.arrayBuffer());
      uploads.push({ name: file.name, channels: wav.readUInt16LE(22), pcm: wav.subarray(44) });
      return Response.json(file.name === "mic.wav"
        ? { text: "Local speaker", segments: [{ start: 1.5, text: "Local" }, { start: 8, text: " speaker" }] }
        : { text: "Remote speaker", segments: [{ start: 5, text: "Remote speaker" }] });
    },
  });
  context.onTestFinished(() => server.stop(true));
  await run(saveConfig({
    apiKey: "local-test", apiBaseUrl: server.url.href, model: "whisper-1",
    language: "en", useNative: false,
  }));
  const id = `meeting-${name}`;
  const config = {
    sampleRate: 48000, channels: 2, bitDepth: 16, micEnabled: sources.includes("mic"),
    systemAudioEnabled: sources.includes("system"), micDeviceId: null,
  };
  const fixtures = {
    mic: Buffer.from([7, 0, 44, 0]),
    // Nonzero signal exists only in the right channel, with opposite signs.
    system: Buffer.from([0, 0, 28, 10, 0, 0, 228, 245]),
  };
  await run(startSession(id, config, sources.map((trackKind) => ({
    trackKind, channels: trackKind === "mic" ? 1 : 2,
  }))));
  for (const source of sources) await run(writeChunk(id, source, fixtures[source]));
  const recording = await run(finalizeRecording(id, config, {
    mic: Number(config.micEnabled), system: Number(config.systemAudioEnabled),
  }));
  recording.meeting = { startedAtMs: 0, notes: [] };
  await run(addRecording(recording));
  store().addRecording(recording);

  await store().transcribe(id, sources.length === 2 ? "all" : sources[0], async (params) => (
    startTranscription(params.recordingId, params.trackKind,
      (result) => store().finishTranscription(params.recordingId, result))
  ));

  const expected = Object.fromEntries(sources.map((source) => (
    [source, source === "mic" ? "Local speaker" : "Remote speaker"]
  )));
  await vi.waitFor(() => expect(store().recordings[0]?.transcripts).toEqual(expected));
  expect((await run(getRecordings())).find((item) => item.id === id)?.transcripts).toEqual(expected);
  const saved = (await run(getRecordings())).find(item => item.id === id);
  expect(store().recordings[0]?.transcriptSegments).toEqual(saved?.transcriptSegments);
  if (sources.includes("mic")) expect(saved?.transcriptSegments?.mic?.map(turn => turn.atMs)).toEqual([1500, 8000]);
  if (sources.includes("system")) expect(saved?.transcriptSegments?.system?.[0]?.atMs).toBe(5000);
  expect(uploads).toEqual(sources.map((source) => ({
    name: `${source}.wav`, channels: source === "mic" ? 1 : 2, pcm: fixtures[source],
  })));
});

it("keeps partial meetings pending and routes non-meeting mic and system tracks separately", async (context) => {
  const platform = pinPlatform("darwin");
  context.onTestFinished(() => restorePlatform(platform));
  const native = await import("./NativeTranscription.js");
  const available = vi.spyOn(native, "isAvailable").mockReturnValue(true);
  const meeting = vi.spyOn(native, "transcribeMeeting");
  const microphone = vi.spyOn(native, "transcribeDictation").mockRejectedValue(new Error("No speech"));
  const strict = vi.spyOn(native, "transcribe").mockRejectedValue(new Error("No speech"));
  context.onTestFinished(() => {
    available.mockRestore();
    meeting.mockRestore();
    microphone.mockRestore();
    strict.mockRestore();
  });
  await run(saveConfig({
    apiKey: "", apiBaseUrl: "", model: "whisper-1", language: "ja", useNative: true, speechTranscriber: true,
  }));
  const config = {
    sampleRate: 48000, channels: 2, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: true, micDeviceId: null,
  };
  const id = "native-meeting";
  await run(startSession(id, config, [
    { trackKind: "mic", channels: 1 }, { trackKind: "system", channels: 2 },
  ]));
  await run(writeChunk(id, "mic", Buffer.alloc(4)));
  await run(writeChunk(id, "system", Buffer.alloc(8)));
  const recording = await run(finalizeRecording(id, config, { mic: 1, system: 1 }));
  await run(addRecording({
    ...recording, audioStorage: "wav", meeting: { startedAtMs: 1000, notes: [] },
  }));

  async function attempt(trackKind: TrackKind, status: "done" | "error") {
    const updates: TranscriptionResult[] = [];
    startTranscription(id, trackKind, (update) => updates.push(update));
    await vi.waitFor(() => expect(updates[1]?.status).toBe(status));
    if (status === "error") expect(updates[1]?.error).toContain("再試行");
    return (await run(getRecordings())).find((item) => item.id === id);
  }

  const partial = { mic: "voice [00:30–01:00]", system: "speaker [01:00–01:30]" };
  for (const track of ["mic", "system"] as const) {
    const segments = [{ atMs: 500, text: partial[track] }];
    meeting.mockResolvedValueOnce({ text: partial[track], incomplete: true, segments });
    const saved = await attempt(track, "done");
    expect(meeting).toHaveBeenLastCalledWith(path.join(recording.filePath, track + ".wav"), "ja", undefined, undefined);
    expect(saved?.transcriptSegments?.[track]).toEqual(segments);
    expect(saved?.transcripts?.[track]).toBe(partial[track]);
    expect(saved?.pendingTranscripts?.[track]).toBe(true);
  }
  expect(strict).not.toHaveBeenCalled();
  meeting.mockResolvedValueOnce({ text: "complete mic", incomplete: false });
  const refreshed = await attempt("mic", "done");
  expect(refreshed?.pendingTranscripts).toEqual({ system: true });
  expect(refreshed?.transcriptSegments?.mic).toBeUndefined();
  expect(refreshed?.transcriptSegments?.system?.[0]?.text).toBe(partial.system);
  expect(refreshed?.transcripts).toEqual({ ...partial, mic: "complete mic" });

  meeting.mockResolvedValueOnce({ text: "worse", incomplete: true });
  const protectedRetry = await attempt("mic", "error");
  expect(protectedRetry?.pendingTranscripts).toEqual({ mic: true, system: true });
  expect(protectedRetry?.transcripts).toEqual(refreshed?.transcripts);
  expect(protectedRetry?.transcription).toEqual(refreshed?.transcription);
  expect(fs.readFileSync(path.join(recording.filePath, "mic-transcription.txt"), "utf8")).toBe("complete mic");

  for (const track of ["mic", "system"] as const) {
    meeting.mockResolvedValueOnce({ text: track, incomplete: false });
    const saved = await attempt(track, "done");
    expect(saved?.pendingTranscripts).toEqual(track === "mic" ? { system: true } : {});
  }

  const dictation = "native-dictation";
  await run(addRecording({ ...recording, id: dictation }));
  const updates: TranscriptionResult[] = [];
  const cache = new Map();
  const takePreview = vi.fn(() => cache);
  startTranscription(dictation, "mic", (update) => updates.push(update), { allowNativeFallback: false, takePreview });
  await vi.waitFor(() => expect(updates[1]?.error).toContain("No speech"));
  expect(takePreview).toHaveBeenCalledWith(dictation, "mic", "ja");
  expect(microphone).toHaveBeenCalledExactlyOnceWith(path.join(recording.filePath, "mic.wav"), "ja", cache, undefined);
  expect(strict).not.toHaveBeenCalled();
  startTranscription(dictation, "system", (update) => updates.push(update), { allowNativeFallback: false, takePreview });
  await vi.waitFor(() => expect(updates[3]?.error).toContain("No speech"));
  expect(takePreview).toHaveBeenCalledWith(dictation, "system", "ja");
  expect(strict).toHaveBeenCalledOnce();
  expect(strict).toHaveBeenCalledWith(path.join(recording.filePath, "system.wav"), "ja", cache);
  expect(meeting).toHaveBeenCalledTimes(6);
});

it.for(["meeting", "dictation", "switch-to-standard", "switch-to-transcriber"])("retries %s gaps only for matching audio and language and protects a divergent text file", async (mode, context) => {
  const platform = pinPlatform("darwin");
  const native = await import("./NativeTranscription.js");
  const available = vi.spyOn(native, "isAvailable").mockReturnValue(true);
  const recognize = vi.spyOn(native, mode === "meeting" ? "transcribeMeeting" : "transcribeDictation");
  context.onTestFinished(() => {
    restorePlatform(platform);
    available.mockRestore();
    recognize.mockRestore();
  });

  const id = "retry-gaps-" + mode;
  const config = {
    sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null,
  };
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", Buffer.alloc(4)));
  const recording = await run(finalizeRecording(id, config, { mic: 1, system: 0 }));
  await run(addRecording({
    ...recording, audioStorage: "wav", ...(mode === "meeting" ? { meeting: { startedAtMs: 1000, notes: [] } } : {}),
  }));
  const wav = path.join(recording.filePath, "mic.wav");
  const txt = path.join(recording.filePath, "mic-transcription.txt");
  let speechTranscriber = mode === "switch-to-standard";
  const attempt = async (language: string, status: "done" | "error") => {
    await run(saveConfig({ apiKey: "", apiBaseUrl: "", model: "whisper-1", language, useNative: true, speechTranscriber }));
    const updates: TranscriptionResult[] = [];
    startTranscription(id, "mic", (result) => updates.push(result));
    await vi.waitFor(() => expect(updates[1]?.status).toBe(status));
    return (await run(getRecordings())).find(item => item.id === id);
  };
  const gap = { startFrame: 1, endFrame: 2, textOffset: 6, segmentIndex: 1 };
  const first = {
    text: "first [gap]", segments: [{ atMs: 0, text: "first" }, { atMs: 1, text: "[gap]" }],
    plan: { rate: 48000, channels: 1, frames: 2, gaps: [gap] },
  };
  recognize.mockResolvedValueOnce({ ...first, incomplete: true });
  const initial = await attempt("ja", "done");
  expect(initial?.meetingRepairs?.mic?.plan).toEqual(first.plan);
  expect(initial?.transcription).toEqual({ status: "done", trackKind: "mic", text: first.text, incomplete: true });
  expect(initial?.transcriptSegments?.mic).toEqual(first.segments);
  recognize.mockResolvedValueOnce({ text: "worse", incomplete: true });
  const mismatched = await attempt(mode === "meeting" ? "en" : "ja-US", "error");
  expect(mismatched?.transcription).toEqual(initial?.transcription);
  expect(mismatched?.meetingRepairs).toEqual(initial?.meetingRepairs);
  expect(recognize.mock.calls.at(-1)?.[3]).toBe(mode === "meeting" ? undefined : "partial");

  const m4a = path.join(recording.filePath, "mic.m4a");
  fs.writeFileSync(m4a, "compacted");
  const source = fileIdentity(wav);
  const compact = fileIdentity(m4a);
  if (!source || !compact) throw new Error("Missing conversion fixture");
  await run(updateRecording(id, {
    audioStorage: "compact",
    audioCompaction: { mic: { source, compact } },
    tracks: recording.tracks.map(track => ({ ...track, filePath: m4a, fileName: "mic.m4a" })),
  }));

  const improved = {
    ...first, text: "first more [gap]", segments: [{ atMs: 0, text: "first more" }, { atMs: 1, text: "[gap]" }],
    plan: { ...first.plan, gaps: [{ ...gap, textOffset: 11 }] },
  };
  // The text replacement can succeed while both final history writes fail.
  // A repeated recognition can then reconcile history without touching the file.
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  let published = false;
  let failures = 0;
  recognize.mockResolvedValueOnce({ ...improved, incomplete: true, repaired: true });
  await vi.mocked(fs.writeFileSync).withImplementation((file, data, options) => {
    if (data === improved.text) published = true;
    if (published && typeof file === "string" && path.basename(file).startsWith("recordings.json.")) {
      failures++;
      throw new Error("EBUSY");
    }
    actual.writeFileSync(file, data, options);
  }, async () => {
    expect((await attempt("ja", "error"))?.transcripts?.mic).toBe(first.text);
  });
  expect(failures).toBe(2);
  expect(fs.readFileSync(txt, "utf8")).toBe(improved.text);
  const publishedFile = fileIdentity(txt);
  recognize.mockResolvedValueOnce({ ...improved, incomplete: true, repaired: true });
  const saved = await attempt("ja", "done");
  expect(fileIdentity(txt)).toEqual(publishedFile);
  expect(recognize.mock.calls.at(-1)?.[3]).toEqual(first);
  expect(saved?.pendingTranscripts?.mic).toBe(true);
  expect(saved?.transcripts?.mic).toBe(improved.text);
  expect(fs.readFileSync(txt, "utf8")).toBe(improved.text);

  fs.writeFileSync(txt, "newer transcript");
  // A new language rules out gap repair, but never discards manual edits.
  recognize.mockResolvedValueOnce({ text: "another language", incomplete: false });
  await attempt("en", "error");
  expect(recognize.mock.calls.at(-1)?.[3]).toBe(mode === "meeting" ? undefined : "partial");
  expect(fs.readFileSync(txt, "utf8")).toBe("newer transcript");
  // Only the model changes. Both recognizers use ja-JP for the "ja" setting.
  speechTranscriber = mode === "switch-to-transcriber";
  // A stale position can turn a gap repair into a full recognition.
  recognize.mockResolvedValueOnce({ text: "full replacement", incomplete: false });
  const conflicted = await attempt("ja", "error");
  expect(recognize.mock.calls.at(-1)?.[3]).toEqual(improved);
  expect(conflicted?.transcripts?.mic).toBe(improved.text);
  expect(fs.readFileSync(txt, "utf8")).toBe("newer transcript");
  recognize.mockResolvedValueOnce({ text: "complete", incomplete: false, repaired: true });
  await attempt("ja", "error");
  expect(recognize.mock.calls.at(-1)?.[3]).toEqual(improved);
  expect(fs.readFileSync(txt, "utf8")).toBe("newer transcript");
  fs.writeFileSync(txt, improved.text);
  fs.appendFileSync(m4a, Buffer.alloc(4));
  recognize.mockResolvedValueOnce({ text: "full replacement", incomplete: false });
  const complete = await attempt("ja", "done");
  expect(recognize.mock.calls.at(-1)?.[3]).toBe(mode === "meeting" ? undefined : "partial");
  if (mode !== "meeting") {
    expect(recognize.mock.calls.at(-1)?.[4]).toEqual({ speechTranscriber });
  }
  expect(complete?.transcription?.incomplete).toBeUndefined();
  expect(complete?.transcriptSegments?.mic).toBeUndefined();
  expect(complete?.meetingRepairs?.mic).toBeUndefined();
  expect(complete?.pendingTranscripts?.mic).toBeUndefined();
});

it.for([
  ["whisper-1", JSON.stringify({ text: "", segments: [] })],
  ["other", " \n\t "],
] as const)("preserves meeting text and retry state on an empty %s response", async ([model, body], context) => {
  const id = `empty-${model}`;
  const retry = model === "whisper-1" ? Response.json({ text: "complete" }) : new Response("complete");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(body)).mockResolvedValueOnce(retry));
  context.onTestFinished(() => { vi.unstubAllGlobals(); });
  await run(saveConfig({
    apiKey: "local-test", apiBaseUrl: "https://example.invalid", model, language: "ja", useNative: false,
  }));
  const config = {
    sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: true, micDeviceId: null,
  };
  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }, { trackKind: "system", channels: 1 }]));
  for (const track of ["mic", "system"] as const) await run(writeChunk(id, track, Buffer.alloc(4)));
  const recording = await run(finalizeRecording(id, config, { mic: 1, system: 1 }));
  const txt = path.join(recording.filePath, "system-transcription.txt");
  const source = fileIdentity(path.join(recording.filePath, "system.wav"));
  if (!source) throw new Error("Missing system audio");
  const gap = { startFrame: 1, endFrame: 2, textOffset: 6, segmentIndex: 1 };
  const plan = { rate: 48000, channels: 1, frames: 2, gaps: [gap] };
  const previous = {
    transcripts: { mic: "local", system: "first [gap]" },
    transcriptSegments: { system: [{ atMs: 0, text: "first" }, { atMs: 520000, text: "[gap]" }] },
    meetingRepairs: { system: { source, language: "ja", plan } },
  };
  fs.writeFileSync(txt, previous.transcripts.system);
  await run(addRecording({
    ...recording, ...previous, audioStorage: "wav", meeting: { startedAtMs: 0, notes: [] },
  }));
  const updates: TranscriptionResult[] = [];
  const attempt = async () => {
    startTranscription(id, "system", result => updates.push(result));
    await vi.waitFor(() => expect(updates.at(-1)?.status).not.toBe("transcribing"));
    return (await run(getRecordings())).find(row => row.id === id);
  };
  expect(await attempt()).toMatchObject({ ...previous, pendingTranscripts: { system: true } });
  expect(updates[1]).toMatchObject({ status: "error", error: expect.stringContaining("Retry") });
  expect(fs.readFileSync(txt, "utf8")).toBe(previous.transcripts.system);
  const saved = await attempt();
  expect(saved?.transcripts).toEqual({ mic: "local", system: "complete" });
  expect(saved?.pendingTranscripts).toEqual({});
  expect(saved?.meetingRepairs?.system).toBeUndefined();
  expect(updates.map(update => update.status)).toEqual(["transcribing", "error", "transcribing", "done"]);
  expect(fs.readFileSync(txt, "utf8")).toBe("complete");
});

async function savedTranscript(id: string) {
  const config = {
    sampleRate: 48000, channels: 1, bitDepth: 16, micEnabled: true,
    systemAudioEnabled: false, micDeviceId: null,
  };
  await run(saveConfig({
    apiKey: "local-test", apiBaseUrl: "https://example.invalid", model: "other", language: "ja", useNative: false,
  }));

  await run(startSession(id, config, [{ trackKind: "mic", channels: 1 }]));
  await run(writeChunk(id, "mic", Buffer.alloc(4)));
  const recording = await run(finalizeRecording(id, config, { mic: 1, system: 0 }));
  const txt = path.join(recording.filePath, "mic-transcription.txt");
  fs.writeFileSync(txt, "前の原文");
  await run(addRecording({ ...recording, audioStorage: "wav", transcripts: { mic: "前の原文" } }));
  return { recording, txt };
}

it.for(["recognition", "recording", "complete"])("protects the transcript without a repair plan (%s)", async (source, context) => {
  const id = "partial-no-plan-" + source;
  const { txt } = await savedTranscript(id);
  const platform = pinPlatform("darwin");
  const native = await import("./NativeTranscription.js");
  const available = vi.spyOn(native, "isAvailable").mockReturnValue(true);
  const recognize = vi.spyOn(native, "transcribeDictation").mockResolvedValue({ text: "全文", incomplete: false });
  context.onTestFinished(() => {
    restorePlatform(platform);
    available.mockRestore();
    recognize.mockRestore();
  });
  await run(saveConfig({ ...await run(loadConfig()), useNative: true }));
  const saved = await run(updateRecording(id, {
    ...(source === "recording" ? { incompleteAudio: true as const } : {}),
    transcription: { status: "done", trackKind: "mic", text: "前の原文",
      ...(source === "recognition" ? { incomplete: true as const } : {}) },
  }));
  expect(saved.meetingRepairs).toBeUndefined();
  fs.writeFileSync(txt, "手で直した文");
  await expect(run(transcribe(saved, "mic"))).rejects.toThrow("上書きしませんでした");
  expect(recognize).toHaveBeenCalledExactlyOnceWith(saved.tracks[0]?.filePath, "ja-JP", undefined,
    source === "complete" ? "complete" : "partial", { speechTranscriber: false });
  expect(fs.readFileSync(txt, "utf8")).toBe("手で直した文");
  expect((await run(getRecordings())).find(item => item.id === id)?.transcripts?.mic).toBe("前の原文");

  fs.writeFileSync(txt, "前の原文");
  recognize.mockResolvedValueOnce({ text: "。", incomplete: false });
  await expect(run(transcribe(saved, "mic"))).rejects.toThrow("No transcript");
  expect(fs.readFileSync(txt, "utf8")).toBe("前の原文");
  expect((await run(getRecordings())).find(item => item.id === id)).toMatchObject({
    transcripts: { mic: "前の原文" }, pendingTranscripts: { mic: true },
  });
});

it("keeps a completed dictation when a full API retry returns only punctuation", async (context) => {
  const id = "no-speech-api-retry";
  const { txt } = await savedTranscript(id);
  const saved = await run(updateRecording(id, {
    transcription: { status: "done", trackKind: "mic", text: "前の原文" },
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("…。")));
  context.onTestFinished(() => { vi.unstubAllGlobals(); });
  await expect(run(transcribe(saved, "mic"))).rejects.toThrow("No transcript");
  expect(fs.readFileSync(txt, "utf8")).toBe("前の原文");
  expect((await run(getRecordings())).find(item => item.id === id)).toMatchObject({
    transcription: saved.transcription, transcripts: saved.transcripts, pendingTranscripts: { mic: true },
  });
});

it.for(["interrupted", "missing history", "stale history"])("checks the on-disk dictation even on a complete retry (%s)", async (source, context) => {
  const id = "file-only-" + source;
  const { txt } = await savedTranscript(id);
  const saved = await run(updateRecording(id, {
    ...(source === "interrupted" ? { incompleteAudio: true as const } : {}),
    ...(source === "stale history" ? {} : { transcripts: undefined, transcription: undefined }),
  }));
  fs.writeFileSync(txt, "手で直した文");
  const response = vi.fn(async () => new Response("新しい全文"));
  vi.stubGlobal("fetch", response);
  context.onTestFinished(() => { vi.unstubAllGlobals(); });
  await expect(run(transcribe(saved, "mic"))).rejects.toThrow("上書きしませんでした");
  expect(fs.readFileSync(txt, "utf8")).toBe("手で直した文");
  const after = (await run(getRecordings())).find(item => item.id === id);
  expect(after?.transcripts).toEqual(saved.transcripts);
  expect(after?.pendingTranscripts?.mic).toBe(true);

  // A match can repair history without replacing the surviving file.
  response.mockResolvedValueOnce(new Response("手で直した文"));
  const before = fileIdentity(txt);
  await expect(run(transcribe(saved, "mic"))).resolves.toMatchObject({ text: "手で直した文" });
  expect(fileIdentity(txt)).toEqual(before);
  expect((await run(getRecordings())).find(item => item.id === id)?.transcripts?.mic).toBe("手で直した文");
});

it.for(["legacy metadata", "text file"])("protects the only previous dictation in %s on a partial retry", async (source, context) => {
  const id = "protected-" + source;
  const { txt } = await savedTranscript(id);
  const legacy = source === "legacy metadata";
  if (legacy) fs.unlinkSync(txt);
  const transcription = legacy ? { status: "done" as const, text: "前の原文" } : undefined;
  await run(updateRecording(id, { transcripts: undefined, transcription }));
  const platform = pinPlatform("darwin");
  const native = await import("./NativeTranscription.js");
  const available = vi.spyOn(native, "isAvailable").mockReturnValue(true);
  const recognize = vi.spyOn(native, "transcribeDictation").mockResolvedValue({ text: "一部", incomplete: true });
  context.onTestFinished(() => {
    restorePlatform(platform);
    available.mockRestore();
    recognize.mockRestore();
  });
  await run(saveConfig({ apiKey: "", apiBaseUrl: "", model: "whisper-1", language: "ja", useNative: true }));
  const updates: TranscriptionResult[] = [];
  startTranscription(id, "mic", result => updates.push(result));
  await vi.waitFor(() => expect(updates[1]).toMatchObject({ status: "error", error: expect.stringContaining("以前") }));
  const row = (await run(getRecordings())).find(item => item.id === id);
  expect(row?.transcription).toEqual(transcription);
  expect(row?.transcripts).toBeUndefined();
  expect(row?.pendingTranscripts?.mic).toBe(true);
  if (legacy) expect(fs.existsSync(txt)).toBe(false);
  else expect(fs.readFileSync(txt, "utf8")).toBe("前の原文");
});

it("clears dictation gaps and timings when a full API retry succeeds", async (context) => {
  const id = "api-gap-retry";
  const { recording, txt } = await savedTranscript(id);
  const source = fileIdentity(path.join(recording.filePath, "mic.wav"));
  if (!source) throw new Error("Missing microphone audio");
  const gap = { startFrame: 1, endFrame: 2, textOffset: 6, segmentIndex: 1 };
  const plan = { rate: 48000, channels: 1, frames: 2, gaps: [gap] };
  const text = "first [gap]";
  fs.writeFileSync(txt, text);
  await run(updateRecording(id, {
    transcription: { status: "done", text, trackKind: "mic", incomplete: true },
    transcripts: { mic: text }, pendingTranscripts: { mic: true },
    transcriptSegments: { mic: [{ atMs: 0, text: "first" }, { atMs: 1, text: "[gap]" }] },
    meetingRepairs: { mic: { source, language: "ja", plan } },
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("complete")));
  context.onTestFinished(() => { vi.unstubAllGlobals(); });
  fs.writeFileSync(txt, "edited after recognition");
  const blocked: TranscriptionResult[] = [];
  startTranscription(id, "mic", result => blocked.push(result));
  await vi.waitFor(() => expect(blocked[1]?.error).toContain("上書きしませんでした"));
  expect(fs.readFileSync(txt, "utf8")).toBe("edited after recognition");
  fs.writeFileSync(txt, text);
  const updates: TranscriptionResult[] = [];
  startTranscription(id, "mic", result => updates.push(result));
  await vi.waitFor(() => expect(updates[1]).toEqual({ status: "done", text: "complete", trackKind: "mic" }));
  const row = (await run(getRecordings())).find(item => item.id === id);
  expect(row?.transcription).toEqual(updates[1]);
  expect(row?.transcripts).toEqual({ mic: "complete" });
  expect(row?.pendingTranscripts).toEqual({});
  expect(row?.transcriptSegments).toBeUndefined();
  expect(row?.meetingRepairs).toBeUndefined();
  expect(fs.readFileSync(txt, "utf8")).toBe("complete");
});

it("keeps the previous transcript and retries after a partial disk write", async (context) => {
  const id = "partial-write";
  const { recording, txt } = await savedTranscript(id);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("新しい原文")));
  context.onTestFinished(() => { vi.unstubAllGlobals(); });
  const files = fs.readdirSync(recording.filePath).sort();
  const updates: TranscriptionResult[] = [];
  const notify = (result: TranscriptionResult) => updates.push(result);
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  const write = vi.mocked(fs.writeFileSync);
  context.onTestFinished(() => { write.mockReset(); });
  write.mockImplementation((file, data, options) => {
    if (data === "新しい原文") {
      actual.writeFileSync(file, "新", options);
      throw new Error("ENOSPC");
    }
    actual.writeFileSync(file, data, options);
  });

  startTranscription(id, "mic", notify);
  await vi.waitFor(() => expect(updates[1]?.error).toContain("ENOSPC"));
  expect(fs.readFileSync(txt, "utf8")).toBe("前の原文");
  expect(fs.readdirSync(recording.filePath).sort()).toEqual(files);
  expect((await run(getRecordings())).find(row => row.id === id)).toMatchObject({
    transcripts: { mic: "前の原文" }, pendingTranscripts: { mic: true },
  });

  write.mockReset();
  startTranscription(id, "mic", notify);
  await vi.waitFor(() => expect(updates[3]?.status).toBe("done"));
  expect(fs.readFileSync(txt, "utf8")).toBe("新しい原文");
  expect(fs.readdirSync(recording.filePath).sort()).toEqual(files);
});

it.for([
  ["marker", "transient"], ["marker", "persistent"],
  ["final", "transient"], ["final", "persistent"],
])("retries only the %s history write on a %s failure", async ([phase, failure], context) => {
  const id = "history-write-" + phase + "-" + failure;
  const { txt } = await savedTranscript(id);
  const recognize = vi.fn(async () => {
    const saved = (await run(getRecordings())).find(row => row.id === id);
    expect(saved?.pendingTranscripts?.mic).toBe(true);
    return new Response("新しい原文");
  });
  vi.stubGlobal("fetch", recognize);
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  const write = vi.mocked(fs.writeFileSync);
  context.onTestFinished(() => {
    vi.unstubAllGlobals();
    write.mockReset();
  });
  let historyWrites = 0;
  let textWrites = 0;
  write.mockImplementation((file, data, options) => {
    if (data === "新しい原文") textWrites++;
    if (typeof file === "string" && path.basename(file).startsWith("recordings.json.")) {
      const writePhase = textWrites === 0 ? "marker" : "final";
      if (writePhase === phase) {
        historyWrites++;
        if (historyWrites === 1 || failure === "persistent") throw new Error("EBUSY");
      }
    }
    actual.writeFileSync(file, data, options);
  });

  const updates: TranscriptionResult[] = [];
  startTranscription(id, "mic", (result) => updates.push(result));
  await vi.waitFor(() => expect(updates).toHaveLength(2));
  expect(historyWrites).toBe(2);
  const blocked = phase === "marker" && failure === "persistent";
  expect(recognize).toHaveBeenCalledTimes(blocked ? 0 : 1);
  expect(textWrites).toBe(blocked ? 0 : 1);
  expect(fs.readFileSync(txt, "utf8")).toBe(blocked ? "前の原文" : "新しい原文");
  const saved = (await run(getRecordings())).find(row => row.id === id);
  if (failure === "transient") {
    expect(updates[1]).toMatchObject({ status: "done", text: "新しい原文" });
    expect(saved?.transcripts?.mic).toBe("新しい原文");
    expect(saved?.pendingTranscripts).toEqual({});
  } else {
    expect(updates[1]).toMatchObject({ status: "error", error: expect.stringContaining("EBUSY") });
    expect(saved?.transcripts?.mic).toBe("前の原文");
    expect(saved?.pendingTranscripts?.mic).toBe(blocked ? undefined : true);
  }
});
