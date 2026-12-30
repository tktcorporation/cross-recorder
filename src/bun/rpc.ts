import type { FloatingUpdate } from "../shared/floating.js";
import { supportsFillerRemoval } from "../shared/dictationPreferences.js";
import type { FileTranscriptionCommand } from "../shared/fileTranscription.js";
import { FileTranscription } from "./services/FileTranscription.js";
import type { FloatingWindow } from "./services/FloatingWindow.js";
import type { StatusSelection, StatusSnapshot } from "./services/MacStatusItem.js";
import { ResidentInputMenu } from "./services/ResidentInputMenu.js";
import { pcmLevel } from "./services/pcmLevel.js";
import { formatMeetingMinutes } from "../shared/meetingMinutes.js";
import type { DictationAccessKind, PermissionKind } from "../shared/permissions.js";
import { revealRunningApp } from "./services/RunningApp.js";
import { getPermissionStatus, requestAccessibilityAccess, requestDictationAccess } from "./services/PermissionStatus.js";
import { permissionSettingsUrl } from "./services/PermissionSettings.js";
import { BrowserView, Utils } from "electrobun/main";
import { Effect } from "effect";
import type { CrossRecorderRPC } from "../shared/rpc-schema.js";
import type {
  DictationResult,
  ExportFormat,
  GlobeGesture,
  RecordingMetadata,
  TrackKind,
  TranscriptionConfig,
  TranscriptionResult,
} from "../shared/types.js";
import * as FileService from "./services/FileService.js";
import * as RecordingManager from "./services/RecordingManager.js";
import * as TranscriptionService from "./services/TranscriptionService.js";
import * as UpdateService from "./services/UpdateService.js";
import { NativeSystemAudioCapture } from "./services/NativeSystemAudioCapture.js";
import { GlobeShortcut } from "./services/GlobeShortcut.js";
import { APP_DATA_DIR, WAV_HEADER_SIZE } from "../shared/constants.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { DesktopControlsService } from "./services/DesktopControls.js";
import { createMacAudioStorage, resolvePlaybackPath } from "./services/AudioStorage.js";
import { playDictationCue } from "./services/DictationCue.js";
import { dictation, hostHelperPath, windowTermsLanguage } from "./services/DictationService.js";
import { captureDictationStop, type DictationStop } from "./services/PasteTiming.js";
import { fillerModelStatus, prepareOllamaFillers } from "./services/LocalFillers.js";
import { LibrarySessions } from "./services/LibrarySessions.js";
import { openLibraryAudio } from "./services/LibraryAudio.js";
import { exportLibraryMp3 } from "./services/LibraryMp3.js";

import { createMeetingPreview } from "./services/MeetingPreview.js";
import { pretranscribeMeetingPart } from "./services/NativeTranscription.js";
import { speechTranscriberModel } from "./services/SpeechTranscriberModel.js";

const library = new LibrarySessions(openLibraryAudio, exportLibraryMp3);
const playbackLeases = new Map<string, number>();
const LIBRARY_LEASE_MS = 3 * 60_000;

function holdsPlaybackLease(id: string) {
  const until = playbackLeases.get(id);
  if (until === undefined) return false;
  if (until > performance.now()) return true;
  playbackLeases.delete(id);
  return false;
}

const preview = createMeetingPreview({
  recognize: pretranscribeMeetingPart,
  onRelease: () => { void audioStorage?.schedule(); },
});
const audioStorage = process.platform === "darwin" ? createMacAudioStorage(
  (id) => (pending?.sessionId === id && (!pending.saved || performance.now() < pending.saved.compactAfter)) ||
    preview.has(id) || TranscriptionService.isTranscribing(id) || library.busy(id),
  (recording) => rpc.send.recordingStorageUpdated({
    id: recording.id,
    audioStorage: recording.audioStorage,
    tracks: recording.tracks,
    fileSizeBytes: recording.fileSizeBytes,
  }),
  holdsPlaybackLease,
) : undefined;

const retentionCheck = audioStorage ? setInterval(() => { void audioStorage.schedule(); }, 60 * 60 * 1000).unref() : undefined;

function copyDictationText(text: string): boolean {
  if (typeof text !== "string" || !text.trim() || text.includes("\0")) return false;
  const write = Effect.runSyncExit(Effect.sync(() => {
    Utils.clipboardWriteText(text);
    // The native writer returns void. Keep readback local to the comparison.
    return Utils.clipboardReadText() === text;
  }));
  return write._tag === "Success" && write.value;
}

let termsLanguage: string | undefined;
let canPreloadFillers = false;

function rememberDictationSettings(config?: TranscriptionConfig) {
  termsLanguage = config && windowTermsLanguage(config);
  canPreloadFillers = supportsFillerRemoval(config?.language);
}

// Run once before registering shortcuts. The capture path must not open the
// config file, and a read failure leaves title access disabled.
export function loadDictationSettings() {
  const loaded = Effect.runSyncExit(TranscriptionService.loadConfig());
  rememberDictationSettings(loaded._tag === "Success" ? loaded.value : undefined);
}

function termsFor(sessionId: string) {
  const terms = dictation.terms;
  return terms?.recordingId === sessionId ? terms : undefined;
}

// Bind automatic input to a fresh OS shortcut and the next microphone-only
// recording. The renderer never supplies text or a destination to the helper.
const shortcutLifetimeMs = 2500;
const rendererHandoffMs = 30_000;
let shortcut: {
  at: number;
  globe?: Exclude<GlobeGesture, "reset">;
  token?: string;
  retainForPasteLast: boolean;
  fnHold: boolean;
} | undefined;
let pending: {
  token: string;
  shortcutAt: number;
  fnHold?: "held" | number;
  requestAt?: number;
  startupSettled?: Promise<void>;
  sessionId?: string;
  saved?: { compactAfter: number; stop?: DictationStop };
} | undefined;

export function canPromoteMeeting(): boolean {
  return Boolean(pending?.sessionId && !pending.saved);
}

function captureBusy() {
  return opening.size > 0 || FileService.hasActiveRecording();
}

function permissionBlocker() {
  if (captureBusy()) return "recording";
  // If the owner reloads before opening a file or after saving one, its
  // finish/discard may never arrive. Never expire a recording in progress.
  if (pending) {
    if (pending.sessionId && !pending.saved) return "recording";
    const until = pending.saved?.compactAfter ?? pending.shortcutAt + rendererHandoffMs;
    const remaining = until - performance.now();
    if (remaining > 0) return { retryAfterMs: Math.ceil(remaining) };
  }
  if (!shortcut) return;
  // The renderer can ignore a shortcut during transcription. Wait until
  // strictly after the last millisecond in which it can start recording.
  const remaining = shortcutLifetimeMs - (performance.now() - shortcut.at);
  if (remaining >= 0) return { retryAfterMs: Math.floor(remaining) + 1 };
}

type PromptKind = DictationAccessKind | "accessibility";
let permissionRequest: { kind: PromptKind; result: Promise<boolean> } | undefined;

async function requestPermission(kind: PromptKind, source: "dictation" | "file" = "dictation") {
  if (process.platform !== "darwin" || applyingUpdate || permissionBlocker()) return { success: false };
  if (kind === "speech" && source !== "file") {
    const settings = Effect.runSyncExit(TranscriptionService.loadConfig());
    if (settings._tag === "Failure" || settings.value.useNative !== true) return { success: false };
  }
  if (permissionRequest) {
    return { success: permissionRequest.kind === kind && await permissionRequest.result };
  }
  const result = kind === "accessibility" ? requestAccessibilityAccess() : requestDictationAccess(kind);
  permissionRequest = { kind, result };
  return { success: await result.finally(() => { permissionRequest = undefined; }) };
}

let applyingUpdate: Promise<{ success: boolean; error: string }> | undefined;
export const fileTranscription: FileTranscription = new FileTranscription({
  choose: () => Utils.openFileDialog({
    allowedFileTypes: "mp3,m4a,wav", canChooseFiles: true, canChooseDirectory: false, allowsMultipleSelection: false,
  }),
  blocked: () => Boolean(applyingUpdate || permissionRequest || permissionBlocker()),
  requestSpeech: () => requestPermission("speech", "file"),
  reveal: (path) => Utils.showItemInFolder(path),
  publish: (state) => rpc.send.fileTranscriptionStatus(state),
});

// Only the native menu starts a session. Never send the rest of the settings.
export function openFileTranscription() {
  if (process.platform !== "darwin") return;
  if (fileTranscription.state.phase !== "idle") return fileTranscription.open();
  const settings = Effect.runSyncExit(TranscriptionService.loadConfig());
  fileTranscription.open(settings._tag === "Success" ? settings.value.language : undefined);
}

// The owner can disappear before it opens a file or requests insertion.
// Bound only those handoffs. Host operations stay protected until settlement.
let acquiringUntil = 0;
let captureMode: StatusSnapshot["mode"] = "recorder";

// FileService closes the WAV before the final Library write. Keep that gap and
// overlapping exports covered until their promises settle, including on error.
const writes = { saving: 0, exporting: 0 };
function trackWrite<P, R>(kind: keyof typeof writes, write: (params: P) => Promise<R>) {
  return (params: P) => {
    if (process.platform !== "darwin") return write(params);
    writes[kind]++;
    return write(params).finally(() => { writes[kind]--; });
  };
}

function activity(): Pick<StatusSnapshot, "status" | "mode"> {
  if (writes.saving) return { status: "saving", mode: captureMode };
  if (opening.size) return { status: "starting", mode: captureMode };
  if (FileService.hasActiveRecording()) return { status: "recording", mode: captureMode };
  const now = performance.now();
  if (now < acquiringUntil) return { status: "starting", mode: captureMode };
  if (pending?.saved && now < pending.saved.compactAfter) {
    return { status: "saving", mode: "dictation" };
  }
  if (pending && !pending.saved && (pending.sessionId || now - pending.shortcutAt < rendererHandoffMs)) {
    return { status: pending.sessionId ? "recording" : "starting", mode: "dictation" };
  }
  const phase = dictation.phase;
  if (phase === "transcribing") return { status: "transcribing", mode: "dictation" };
  if (phase === "preparing" || phase === "inserting") return { status: "busy", mode: "dictation" };
  if (TranscriptionService.isTranscribing() || fileTranscription.state.phase === "working") {
    return { status: "transcribing", mode: "recorder" };
  }
  if (fileTranscription.isBusy() || permissionRequest || choosingMic) return { status: "busy", mode: "recorder" };
  if (shortcut && now - shortcut.at <= shortcutLifetimeMs) return { status: "starting", mode: "dictation" };
  // An independent export blocks exit, but must never mask a recording
  // or prevent the user from explicitly pasting a completed dictation.
  if (writes.exporting || library.hasActiveExport()) return { status: "exporting", mode: "recorder" };
  return { status: "ready", mode: "recorder" };
}

const inputMenu = new ResidentInputMenu();
let choosingMic = false;

export function residentStatus(inspectId?: number): Pick<StatusSnapshot, "status" | "mode" | "canPaste" | "canQuit" | "inputs"> {
  const { status, mode } = activity();
  const canQuit = status === "ready" && !applyingUpdate;
  const canPaste = !applyingUpdate && (status === "ready" || status === "exporting") && process.platform === "darwin" &&
    desktopControls.getState().pasteLastShortcutEnabled === true && dictation.canPasteLast();
  const inputs = canQuit && process.platform === "darwin" && inspectId !== undefined
    ? inputMenu.inspect(inspectId) : undefined;
  if (inputs?.microphones.labels.length) {
    // Respond with the current list immediately. Only the actions menu
    // asks the hidden window to refresh it for the next opening.
    floating?.watchShortcut?.();
    void Promise.resolve().then(() => rpc.send.refreshResidentMicrophones({})).catch(() => {});
  }
  return { status: applyingUpdate ? "busy" : status, mode, canPaste, canQuit, ...(inputs && { inputs }) };
}

async function setTranscriptionConfig(params: TranscriptionConfig) {
  await runRequest(TranscriptionService.saveConfig(params));
  dictation.terms?.discard();
  rememberDictationSettings(params);
  return { success: true };
}

export async function chooseResidentInput(selection: StatusSelection): Promise<void> {
  if (process.platform !== "darwin" || applyingUpdate || activity().status !== "ready") return;
  const choice = inputMenu.choose(selection);
  if (!choice) return;
  // The Mac owner can be suspended again while a menu is open. Wake
  // its WebView without showing it or sending a recording shortcut.
  floating?.watchShortcut?.();
  if ("microphone" in choice) {
    choosingMic = true;
    // Issue the request before a shortcut can be sent on the same channel.
    // Bound the wait for a five-second scan if the owner disconnects.
    const choose = async () => rpc.request.chooseResidentMicrophone(choice.microphone, { maxRequestTime: 8_000 });
    await choose().finally(() => { choosingMic = false; });
    return;
  }
  await setTranscriptionConfig(choice.settings);
  return rpc.send.residentLanguageChanged({ language: choice.settings.language });
}

// Electrobun also asks for native approval *during* an accepted update. Only
// user-initiated exits and new work need to wait for the updater itself.
export function canQuitNatively(): boolean {
  return process.platform !== "darwin" || activity().status === "ready";
}

export function quitWhenIdle(): boolean {
  if (process.platform === "darwin" && (applyingUpdate || !canQuitNatively())) {
    if (fileTranscription.isBusy()) floating?.reopen?.("current");
    return false;
  }
  return Utils.quit();
}

function checkForRestart() {
  if (process.platform === "darwin" && applyingUpdate) throw new Error("Cross Recorder is restarting for an update.");
}

export function onRecordingShortcut(globe?: GlobeGesture, releaseMicros?: number) {
  if (process.platform === "darwin" && applyingUpdate) return;
  // Only the first event after an active Fn hold can timestamp its stop.
  // A lock, another shortcut or a reset permanently disarms this recording.
  if (pending?.fnHold === "held") {
    pending.fnHold = globe === "up" && pending.sessionId && !opening.has(pending.sessionId) &&
      dictation.phase === "recording" ? releaseMicros : undefined;
  }
  if (globe === "up" || globe === "lock" || globe === "reset") {
    // Release ends the physical hold, but a locked start can still be in flight.
    if (globe !== "reset" && shortcut?.globe === "down") shortcut.globe = globe;
    if (globe === "reset" && shortcut?.globe) shortcut = undefined;
    rpc.send.toggleRecording({ globe });
    return;
  }
  // A stop gesture should never authorize a delayed start.
  if (captureBusy()) {
    shortcut = undefined;
    rpc.send.toggleRecording(globe ? { globe } : {});
    return;
  }
  const at = performance.now();
  const controls = desktopControls.getState();
  // Switching to hands-free before the native mic request arrives must not
  // replace the hold's token, extend its lifetime, or grant a second start.
  if (!globe && (shortcut?.globe === "down" || shortcut?.globe === "lock") && shortcut.token &&
      controls.globeEnabled && controls.shortcutEnabled && at - shortcut.at <= shortcutLifetimeMs) {
    // Key repeat can outlast the physical hold. The renderer still needs
    // every notification to distinguish a repeat from a later stop press.
    shortcut.globe = "lock";
    rpc.send.toggleRecording({});
    return;
  }
  const token = process.platform === "darwin" ? crypto.randomUUID() : undefined;
  shortcut = {
    at, globe, token,
    fnHold: process.platform === "darwin" && globe === "down" && controls.holdAccelerator === "Fn" && !dictation.phase,
    retainForPasteLast: controls.pasteLastShortcutEnabled === true,
  };
  rpc.send.toggleRecording({ ...(globe && { globe }), ...(token && { shortcutToken: token }) });
}

// Consume synchronously before either path can open files or start the mic.
function beginFromShortcut(token?: string) {
  checkForRestart();
  const press = shortcut;
  if (!press || (token !== undefined && press.token !== token)) {
    throw new Error("Start dictation with the global recording shortcut.");
  }
  shortcut = undefined;
  const controls = desktopControls.getState();
  const enabled = press.globe ? controls.globeEnabled : controls.shortcutEnabled;
  if (!enabled || performance.now() - press.at > shortcutLifetimeMs || captureBusy()) {
    throw new Error("Start dictation with the global recording shortcut.");
  }
  pending = {
    ...dictation.begin(press.at, press.retainForPasteLast, token), shortcutAt: press.at,
    fnHold: press.fnHold && press.globe === "down" ? "held" : undefined,
  };
  return pending;
}

export function onPasteLastShortcut() {
  if (residentStatus().canPaste) dictation.pasteLast();
}

export function pasteFromMenu(pid: number) {
  if (!Number.isInteger(pid) || pid < 1 || pid > 0x7fffffff) return;
  if (residentStatus().canPaste) dictation.pasteLast(pid);
}

export function disposeDictation() {
  if (pending?.sessionId) {
    cancelPreviewStart(pending.sessionId);
    preview.discard(pending.sessionId);
  }
  pending = undefined;
  shortcut = undefined;
  dictation.clearLast();
  dictation.discardCurrentSession();
}

let floating: (Pick<FloatingWindow, "publish" | "publishLevel"> & Partial<Pick<FloatingWindow, "watchShortcut" | "reopen">>) | undefined;
export function setFloatingPublisher(publisher: typeof floating) {
  floating = publisher;
}

export const desktopControls = new DesktopControlsService(undefined, () => {
  // The renderer may still be responding to a keypress from before opt-out.
  if (shortcut) shortcut.retainForPasteLast = false;
  dictation.revokePasteLast();
}, process.platform === "darwin" ? new GlobeShortcut(
  join(homedir(), APP_DATA_DIR, "globe-shortcut.enabled"), hostHelperPath(), (globe, releaseMicros) => {
    floating?.watchShortcut?.();
    onRecordingShortcut(globe, releaseMicros);
  },
) : undefined);
const nativeCaptures = {
  system: new NativeSystemAudioCapture(),
  mic: new NativeSystemAudioCapture(),
};
type StartRequest = CrossRecorderRPC["bun"]["requests"]["startRecordingSession"]["params"];
const opening = new Map<string, AbortController>();
// Most dictations end before the first preview window is available. Keep configuration
// I/O off the shortcut path and never start a timer for a manual recording.
const previewStarts = new Map<string, ReturnType<typeof setTimeout>>();

function cancelPreviewStart(id: string) {
  clearTimeout(previewStarts.get(id));
  previewStarts.delete(id);
}

function scheduleDictationPreview({ sessionId, config, tracks }: StartRequest, directory: string) {
  cancelPreviewStart(sessionId);
  const owner = pending;
  const terms = termsFor(sessionId);
  const timer = setTimeout(() => {
    void Effect.runPromise(TranscriptionService.loadConfig().pipe(
      Effect.tap(settings => Effect.sync(() => {
        if (settings.useNative && previewStarts.get(sessionId) === timer) {
          // Promotion can precede both the timer and the settings reply. There
          // is no preview session to promote until this first start.
          if (!owner || pending !== owner) {
            preview.start(sessionId, directory, config, tracks, settings.language);
            return;
          }
          preview.start(sessionId, directory, config, tracks, settings.language, {
            terms: terms?.matches(sessionId, settings) ? terms : undefined,
            speechTranscriber: settings.speechTranscriber === true,
          });
        }
      })),
      Effect.ignore,
    )).finally(() => {
      if (previewStarts.get(sessionId) === timer) previewStarts.delete(sessionId);
    });
  }, 30_000);
  timer.unref();
  previewStarts.set(sessionId, timer);
}

// A native error can race the stop request, after the renderer stops
// accepting live track events. Carry the failure into the save reply.
const incompleteAudio = new Map<string, "mic-gap" | "failure">();

function markIncomplete(sessionId: string, reason: "mic-gap" | "failure" = "failure") {
  // A later receipt notification must never turn a failed write into a recoverable gap.
  if (incompleteAudio.get(sessionId) !== "failure") incompleteAudio.set(sessionId, reason);
  cancelPreviewStart(sessionId);
  preview.discard(sessionId);
  termsFor(sessionId)?.discard();
}

async function stopNativeTracks(sessionId?: string, flush = false) {
  await Promise.all(Object.values(nativeCaptures).map((capture) => capture.stopIfActive(sessionId, flush)));
}

export function disposeNativeTracks() {
  clearInterval(retentionCheck);
  library.dispose();
  playbackLeases.clear();
  for (const controller of opening.values()) controller.abort();
  for (const id of previewStarts.keys()) cancelPreviewStart(id);
  incompleteAudio.clear();
  void stopNativeTracks().catch((error) => console.error("[RPC] Native shutdown failed:", error));
}

function startNativeTrack(
  params: StartRequest, track: TrackKind, ready: () => boolean, beforePrompt?: Promise<void>,
  firstWrite?: (at: number) => void,
) {
  const { sessionId } = params;
  const capture = nativeCaptures[track];
  const stopProducer = () => {
    void capture.stopIfActive(sessionId).catch((error) => {
      console.error("[RPC] Failed to stop native capture:", error);
    });
  };
  return capture.start(
    sessionId,
    params.config.sampleRate,
    (buffer) => {
      if (!ready()) return;
      const written = FileService.writeChunkSync(sessionId, track, buffer);
      if (firstWrite && written.chunkSizeBytes > 0) {
        firstWrite(performance.now());
        firstWrite = undefined;
      }
      notifyTrackLimit(sessionId, track, written);
      if (written.limitReached) stopProducer();
    },
    (level) => {
      if (!ready()) return;
      floating?.publishLevel(sessionId, track, () => level);
      if (track === "mic") rpc.send.nativeMicLevel({ sessionId, level });
      else rpc.send.nativeSystemAudioLevel({ sessionId, level });
    },
    (reason) => {
      markIncomplete(sessionId);
      // A live failure needs a stop, but a save already sent SIGTERM. Another
      // stop would detach stdout before the remaining audio reaches the WAV.
      if (!capture.isDraining(sessionId)) stopProducer();
      if (track === "mic") rpc.send.nativeMicError({ sessionId, reason });
      else rpc.send.nativeSystemAudioError({ sessionId, reason });
    },
    (status) => {
      if (!ready()) return;
      if (track === "mic") {
        // Recovery cannot restore missing speech. Revoke insertion even if
        // the window never receives this event or is already saving.
        if (status === "gap") markIncomplete(sessionId, "mic-gap");
        rpc.send.nativeMicReceiveState({ sessionId, status });
      } else {
        if (status === "gap") markIncomplete(sessionId);
        rpc.send.nativeSystemAudioReceiveState({ sessionId, status });
      }
    },
    track === "mic" ? params.nativeMic : undefined,
    beforePrompt,
  );
}

function startNativeTracks(params: StartRequest, signal: AbortSignal) {
  const { sessionId } = params;
  return Effect.tryPromise({
    try: async () => {
      signal.throwIfAborted();
      // Discard early frames rather than letting a permission prompt
      // put one WAV track ahead of the other. A lone mic can write
      // immediately, including its first buffer during the handshake.
      let waiting = Boolean(params.nativeMic && params.nativeSystemAudio);
      const ready = () => !waiting && !signal.aborted;
      // Keep the first PCM even if dictation startup is still pending.
      // Wait for startup to settle before notifying the UI. Mac focus is checked later.
      const owner = pending?.sessionId === sessionId ? pending : undefined;
      const startupSettled = owner?.startupSettled;
      // PCM may arrive either side of the startup handshake. Capture the time
      // at the write, but publish only after successful startup, without waiting
      // for audio or logging in the writer.
      const trace = owner?.requestAt === undefined ? undefined :
        { first: Promise.withResolvers<number>(), captureAt: performance.now() };
      await Promise.all([
        startupSettled,
        params.nativeMic && startNativeTrack(params, "mic", ready, startupSettled, trace?.first.resolve),
        params.nativeSystemAudio && startNativeTrack(params, "system", ready),
      ]);
      signal.throwIfAborted();
      if (trace && owner) {
        void trace.first.promise.then((writtenAt) => {
          if (signal.aborted || pending !== owner || owner.requestAt === undefined || owner.saved ||
              incompleteAudio.has(sessionId)) return;
          const requestAt = owner.requestAt;
          // A broken diagnostic sink must never interrupt audio capture.
          Effect.runSyncExit(Effect.sync(() => console.info("[MicStart] " + JSON.stringify({
            requestMs: Math.round(requestAt - owner.shortcutAt),
            fileMs: Math.round(trace.captureAt - requestAt),
            captureMs: Math.round(writtenAt - trace.captureAt),
            totalMs: Math.round(writtenAt - owner.shortcutAt),
          }))));
        });
      }
      if (waiting) {
        for (const capture of Object.values(nativeCaptures)) capture.resetReceipt(sessionId);
        waiting = false;
      }
    },
    catch: (err) => err as Error,
  }).pipe(
    Effect.tapError(() => Effect.promise(() => stopNativeTracks(sessionId)).pipe(
      Effect.ensuring(FileService.cancelSession(sessionId).pipe(Effect.catch(() => Effect.void))),
    )),
  );
}

function notifyTrackLimit(
  sessionId: string,
  trackKind: TrackKind,
  result: FileService.WriteChunkResult,
) {
  if (result.limitReached) {
    const delivery = Effect.runSyncExit(Effect.sync(() =>
      rpc.send.recordingTrackLimitReached({ sessionId, trackKind, reason: "wav-size-limit" }),
    ));
    if (delivery._tag === "Failure") {
      // Delivery is a separate side effect from the already completed write.
      // A broken renderer transport cannot invalidate saved audio or interrupt
      // the other track. Native background callbacks have no delivery caller.
      console.error("[RPC] Failed to notify the renderer of a WAV track limit:", delivery.cause);
    }
  }
  return { success: result.success, chunkSizeBytes: result.chunkSizeBytes };
}

// Electrobun forwards only Error.message. Effect 4 rejects with the tagged
// error itself, which can have an empty message and private fields such as paths.
function runRequest<A, E extends Error>(effect: Effect.Effect<A, E>): Promise<A> {
  return Effect.runPromise(effect.pipe(
    Effect.mapError((error) => error instanceof Error && error.message
      ? error
      : new Error("An error has occurred", { cause: error })),
  ));
}

function transcribeForLibrary(recordingId: string, trackKind: TrackKind, options: TranscriptionService.TranscriptionOptions) {
  return TranscriptionService.startTranscription(recordingId, trackKind, result => {
    rpc.send.transcriptionStatus({ recordingId, result });
    if (result.status === "done" || result.status === "error") void audioStorage?.schedule();
  }, options);
}

function recoverInterruptedDictation(recording: RecordingMetadata) {
  const mic = recording.tracks[0];
  if (process.platform !== "darwin" || recording.meeting || !recording.config.micEnabled ||
      recording.config.systemAudioEnabled || recording.tracks.length !== 1 || mic?.trackKind !== "mic" ||
      mic.channels !== 1 || mic.fileSizeBytes <= WAV_HEADER_SIZE) return recording;
  const settings = Effect.runSyncExit(TranscriptionService.loadConfig());
  if (settings._tag !== "Success" || settings.value.useNative !== true) return recording;
  // Only the live reply carries progress. A restart must leave the WAV retryable.
  const transcription = transcribeForLibrary(recording.id, "mic", { recoverInterruptedDictation: true });
  return { ...recording, transcription };
}

// Save before notifying. A failed durable write leaves the original pending
// marker in place so audio retention cannot remove an unsaved dictation.
const saveFormattedDictation = trackWrite("saving", async (result: DictationResult) => {
  await Effect.runPromise(RecordingManager.updateRecording(result.recordingId, {
    formattedDictationPending: undefined,
    ...(result.status !== "error" && result.text.trim() ? { formattedDictation: result.text } : {}),
  }, true));
});

export const rpc = BrowserView.defineRPC<CrossRecorderRPC>({
  handlers: {
    requests: {
      getFileTranscription: async () => fileTranscription.state,
      fileTranscription: async (command: FileTranscriptionCommand) =>
        process.platform === "darwin" ? fileTranscription.command(command) : fileTranscription.state,
      getPermissionStatus: async () => {
        if (process.platform !== "darwin") return {};
        const blocker = permissionBlocker();
        if (blocker === "recording") return {};
        return blocker ?? getPermissionStatus();
      },
      revealRunningApp: async () => ({ success: await revealRunningApp() }),
      requestAccessibilityAccess: () => requestPermission("accessibility"),
      requestDictationAccess: async (params: { kind: DictationAccessKind }) => {
        const kind = params?.kind;
        if (kind !== "microphone" && kind !== "speech") return { success: false };
        return requestPermission(kind);
      },
      openPermissionSettings: async (params: { kind: PermissionKind }) => {
        if (typeof params?.kind !== "string" || (process.platform === "darwin" && (permissionRequest || permissionBlocker()))) {
          return { success: false };
        }
        const url = permissionSettingsUrl(process.platform, params.kind);
        return { success: url !== null && Utils.openExternal(url) };
      },
      // A hidden recorder cannot rely on navigator.clipboard having focus.
      // Only the owner WebView receives text. The panel sends an action.
      copyDictationText: async ({ text }: { text: string }) => ({
        success: copyDictationText(text),
      }),
      getFillerModelStatus: async (model: unknown) =>
        model === "apple" || model === "ollama" ? fillerModelStatus(model) : "unavailable" as const,
      beginDictation: async ({ nativeMic, shortcutToken }: CrossRecorderRPC["bun"]["requests"]["beginDictation"]["params"]) => {
        const { token, startupSettled } = beginFromShortcut(shortcutToken);
        // Only the native mic can defer its permission prompt independently
        // of hardware startup. WebView prompts must still wait here.
        if (nativeMic && process.platform === "darwin") return { token };
        await startupSettled;
        if (pending?.token !== token) throw new Error("Dictation was cancelled.");
        pending.startupSettled = undefined;
        return { token };
      },
      finishDictation: async ({
        token, recordingId, preferences,
      }: CrossRecorderRPC["bun"]["requests"]["finishDictation"]["params"]) => {
        checkForRestart();
        if (!pending?.saved || pending.token !== token || pending.sessionId !== recordingId) {
          throw new Error("This recording does not belong to the current dictation.");
        }
        const releaseMicros = typeof pending.fnHold === "number" ? pending.fnHold : undefined;
        const stop = pending.saved.stop;
        pending = undefined;
        const accepted = dictation.requestTranscriptionAndInsertion(
          token, recordingId,
          (result) => {
            if (!audioStorage) {
              rpc.send.dictationResult(result);
              return;
            }
            void saveFormattedDictation(result)
              .catch(() => console.warn("[AudioStorage] Could not save formatted dictation history."))
              .then(() => rpc.send.dictationResult(result))
              .catch(() => console.warn("[Dictation] Could not send result to the Library."));
          },
          (result) => {
            // Directory scans can consume the focus lookup or paste deadline.
            if (audioStorage && (result.status === "done" || result.status === "error")) {
              void dictation.waitForDelivery(token).then(() => audioStorage.schedule())
                .catch(() => console.warn("[AudioStorage] Could not schedule dictation maintenance."));
            }
            rpc.send.transcriptionStatus({ recordingId, result });
          },
          preferences,
          copyDictationText,
          preview.take,
          releaseMicros,
          stop,
        );
        if (!accepted) {
          termsFor(recordingId)?.discard();
          preview.discard(recordingId);
          void audioStorage?.schedule();
        }
        return { success: accepted };
      },
      discardDictation: async ({ token }: { token: string }) => {
        if (shortcut?.token === token) shortcut = undefined;
        if (pending?.token === token) {
          // A live capture can be promoted to a meeting. Revoke insertion now,
          // but keep its audio preview until cancellation or finalization.
          if (pending.saved && pending.sessionId) {
            preview.discard(pending.sessionId);
            void audioStorage?.schedule();
          } else if (pending.sessionId) {
            preview.promote(pending.sessionId);
          }
          pending = undefined;
        }
        dictation.discard(token);
        return { success: true };
      },
      getDesktopControls: async () => desktopControls.initialState(),
      setGlobeShortcut: async ({ enabled, holdAccelerator, handsFreeAccelerator }: CrossRecorderRPC["bun"]["requests"]["setGlobeShortcut"]["params"]) =>
        desktopControls.setGlobeShortcut(enabled, { holdAccelerator, handsFreeAccelerator }),
      setShortcutKey: async ({ target, accelerator }: { target: "recording" | "meeting" | "pasteLast"; accelerator: string }) =>
        desktopControls.setShortcutKey(target, accelerator),
      setGlobalShortcut: async ({ enabled }: { enabled: boolean }) =>
        desktopControls.setGlobalShortcut(enabled),
      setMeetingShortcut: async ({ enabled }: { enabled: boolean }) =>
        desktopControls.setMeetingShortcut(enabled),
      setPasteLastShortcut: async ({ enabled }: { enabled: boolean }) =>
        desktopControls.setPasteLastShortcut(enabled),

      getPlatform: async () => {
        return {
          platform: process.platform,
          nativeSystemAudioAvailable: NativeSystemAudioCapture.isAvailable(),
          nativeMicAvailable: process.platform === "darwin" && NativeSystemAudioCapture.isAvailable(),
        };
      },

      listMicrophones: () => NativeSystemAudioCapture.listMicrophones(),

      checkSystemAudioPermission: async () => {
        if (!NativeSystemAudioCapture.isAvailable()) {
          return {
            ok: false as const,
            reason: "Native capture not available on this platform",
          };
        }
        return NativeSystemAudioCapture.checkPermission();
      },

      startRecordingSession: async (params: StartRequest) => {
        acquiringUntil = 0;
        checkForRestart();
        const { sessionId, tracks, config } = params;
        if (params.nativeMic && (!config.micEnabled ||
            !tracks.some((track) => track.trackKind === "mic" && track.channels === 1))) {
          throw new Error("Native microphone capture requires a mono microphone track.");
        }
        // A cancelled shortcut may still be awaiting its token when a manual
        // recording starts. Only its explicit owner can bind that token.
        if (params.dictationToken !== undefined) {
          const token = params.dictationToken;
          if (!token || !sessionId || params.meeting || params.nativeSystemAudio ||
              tracks.length !== 1 || tracks[0]?.trackKind !== "mic") {
            throw new Error("This recording does not belong to the current dictation.");
          }
          if (shortcut?.token === token && process.platform === "darwin" && params.nativeMic &&
              !config.systemAudioEnabled) {
            beginFromShortcut(token);
          }
          if (!pending || pending.token !== token || pending.sessionId || (pending.startupSettled && !params.nativeMic)) {
            throw new Error("This recording does not belong to the current dictation.");
          }
          pending.sessionId = sessionId;
          if (termsLanguage && process.platform === "darwin" && config.micEnabled === true &&
              config.systemAudioEnabled === false && performance.now() - pending.shortcutAt <= shortcutLifetimeMs) {
            dictation.collectTerms(token, sessionId, termsLanguage);
          }
          if (params.nativeMic && process.platform === "darwin" && process.env.CROSS_RECORDER_TRACE_MIC_START === "1") {
            pending.requestAt = performance.now();
          }
        } else {
          dictation.terms?.discard();
        }
        // Manual recording and meeting starts supersede any unused press.
        shortcut = undefined;
        dictation.clearLast();

        // Cancellation can arrive between file creation and the helper handshake.
        // Keep both producers scoped to this session throughout startup.
        const controller = new AbortController();
        captureMode = params.meeting ? "meeting" : params.dictationToken ? "dictation" : "recorder";
        opening.set(sessionId, controller);
        incompleteAudio.delete(sessionId);
        return runRequest(FileService.startSession(sessionId, config, tracks).pipe(
          Effect.tap(() => params.nativeMic || params.nativeSystemAudio
            ? startNativeTracks(params, controller.signal)
            : Effect.void),
          Effect.tap(({ filePath }) => Effect.sync(() => {
            if (!params.meeting && process.platform === "darwin" && !controller.signal.aborted && !incompleteAudio.has(sessionId) &&
                pending?.sessionId === sessionId) scheduleDictationPreview(params, filePath);
          })),
          Effect.tap(({ filePath }) => params.meeting && process.platform === "darwin" && !controller.signal.aborted
            ? TranscriptionService.loadConfig().pipe(
                Effect.tap(settings => Effect.sync(() => {
                  if (settings.useNative && !controller.signal.aborted) {
                    preview.start(sessionId, filePath, config, tracks, settings.language);
                  }
                })),
                Effect.ignore,
              )
            : Effect.void),
          Effect.tapError(() => Effect.sync(() => {
            incompleteAudio.delete(sessionId);
            if (pending?.sessionId === sessionId && pending.token === params.dictationToken) {
              dictation.discard(pending.token);
              pending = undefined;
            }
          })),
          Effect.ensuring(Effect.sync(() => opening.delete(sessionId))),
        ));
      },

      saveRecordingChunk: async (params: {
        sessionId: string;
        trackKind: TrackKind;
        chunkIndex: number;
        pcmData: string;
      }) => {
        const buffer = Buffer.from(params.pcmData, "base64");
        const written = await runRequest(
          FileService.writeChunk(params.sessionId, params.trackKind, buffer),
        );
        floating?.publishLevel(params.sessionId, params.trackKind, () => pcmLevel(buffer));
        return notifyTrackLimit(params.sessionId, params.trackKind, written);
      },

      finalizeRecording: trackWrite("saving", async (params: CrossRecorderRPC["bun"]["requests"]["finalizeRecording"]["params"]) => {
        if (params.meeting) captureMode = "meeting";
        // Promotion revokes automatic insertion even if the renderer's
        // discard request arrives late or fails in transport.
        if (params.meeting && pending?.sessionId === params.sessionId) {
          dictation.discard(pending.token);
          pending = undefined;
        }
        cancelPreviewStart(params.sessionId);
        const owner = pending?.sessionId === params.sessionId ? pending : undefined;
        const stop = owner && process.platform === "darwin" ? captureDictationStop(params.dictationDrainMs) : undefined;
        // The renderer alone knows if a click or another stop won the race with key-up.
        if (owner && (params.holdReleased !== true || owner.fnHold === "held")) owner.fnHold = undefined;
        const terms = owner ? termsFor(params.sessionId) : undefined;
        terms?.stop();
        if (params.meeting || owner) preview.quiesce(params.sessionId);
        else preview.discard(params.sessionId);
        const failed = (error: unknown): never => {
          if (process.platform === "darwin" && owner && pending === owner) {
            dictation.discard(owner.token);
            pending = undefined;
          }
          terms?.discard();
          preview.discard(params.sessionId);
          throw error;
        };
        // Stop native capture first to flush remaining PCM data
        await stopNativeTracks(params.sessionId, true).catch(failed);
        const interruption = incompleteAudio.get(params.sessionId);
        incompleteAudio.delete(params.sessionId);
        const partial = interruption !== undefined || params.incompleteAudio === true;
        if (partial) preview.discard(params.sessionId);

        const finished = await runRequest(
          FileService.finalizeRecording(
            params.sessionId,
            params.config,
            params.totalChunks,
          ),
        ).catch(failed);
        const metadata = { ...finished };
        if (params.meeting) metadata.meeting = params.meeting;
        if (partial) metadata.incompleteAudio = true;
        else if (audioStorage) {
          metadata.audioStorage = "wav";
          if (pending?.sessionId === metadata.id) {
            metadata.formattedDictationPending = true;
            metadata.pendingTranscripts = { mic: true };
          }
        }
        await runRequest(RecordingManager.addRecording(metadata)).catch(failed);
        // Keep cancellation effective through the save. A partial recording
        // never receives a finishDictation token or a formatted-text marker.
        if (partial && owner && pending === owner) {
          dictation.discard(owner.token);
          pending = undefined;
          if (interruption === "mic-gap" && params.recoverInterruptedDictation === true &&
              metadata.id === params.sessionId) {
            return recoverInterruptedDictation(metadata);
          }
        }
        // Never wait for speculative work. Seal only results ready by the
        // time the recording is durable, before compression can start.
        if (!partial && (params.meeting || owner)) {
          if (params.meeting || owner === pending) preview.finish(params.sessionId);
          else preview.discard(params.sessionId);
        }
        if (pending && pending.sessionId === metadata.id) {
          // Give finishDictation first use of the WAV. If the renderer disappears,
          // a later storage pass may compact it even without a finish/discard RPC.
          pending.saved = { compactAfter: performance.now() + rendererHandoffMs, stop: pending === owner ? stop : undefined };
        } else {
          void audioStorage?.schedule();
        }
        return metadata;
      }),

      cancelRecording: trackWrite("saving", async (params: { sessionId: string }) => {
        acquiringUntil = 0;
        termsFor(params.sessionId)?.discard();
        if (pending?.sessionId === params.sessionId) {
          pending.requestAt = undefined;
          if (process.platform === "darwin") {
            dictation.discard(pending.token);
            pending = undefined;
          }
        }
        opening.get(params.sessionId)?.abort();
        cancelPreviewStart(params.sessionId);
        preview.discard(params.sessionId);
        await stopNativeTracks(params.sessionId);
        incompleteAudio.delete(params.sessionId);
        return runRequest(FileService.cancelSession(params.sessionId));
      }),

      getRecordings: async () => {
        void audioStorage?.schedule();
        return runRequest(RecordingManager.getRecordings());
      },

      deleteRecording: async (params: { recordingId: string }) => {
        if (library.activeExport(params.recordingId)) {
          throw new Error("Wait for the MP3 export to finish before deleting this recording.");
        }
        // A failed delete leaves the Library waiting for the dictation result.
        const deleted = await runRequest(RecordingManager.deleteRecording(params.recordingId));
        if (pending?.sessionId === params.recordingId) {
          dictation.discard(pending.token);
          pending = undefined;
        }
        preview.discard(params.recordingId);
        dictation.forgetRecording(params.recordingId);
        return deleted;
      },

      openFileLocation: async (params: { filePath: string }) => {
        return runRequest(FileService.openFileLocation(params.filePath));
      },

      openPlayback: async ({ recordingId }: { recordingId: string }) => library.openPlayback(recordingId),
      playbackStatus: async ({ id }: { id: string }) => library.playbackStatus(id),
      readPlayback: ({ id, trackKind, startFrame }: CrossRecorderRPC["bun"]["requests"]["readPlayback"]["params"]) =>
        library.readPlayback(id, trackKind, startFrame),
      closePlayback: async ({ id }: { id: string }) => library.release(id),
      startMp3: async ({ recordingId }: { recordingId: string }) => {
        checkForRestart();
        return library.startMp3(recordingId);
      },
      mp3Status: async ({ id }: { id: string }) => library.mp3Status(id),

      getPlaybackData: async (params: { filePath: string }) => {
        return runRequest(FileService.getPlaybackData(audioStorage ? resolvePlaybackPath(params.filePath) : params.filePath));
      },

      saveMeetingMinutes: trackWrite("exporting", async ({ id }: { id: string }) => {
        checkForRestart();
        const rows = await runRequest(RecordingManager.getRecordings());
        const row = rows.find(item => item.id === id);
        if (!row?.meeting) throw new Error("Meeting not found.");
        const minutes = formatMeetingMinutes(row);
        const saved = await FileService.saveMinutesDownload("Meeting-" + row.createdAt.replace(/[:.]/g, "-"), minutes);
        return { success: true, ...saved };
      }),

      exportRecording: trackWrite("exporting", async (params: {
        fileName: string;
        format: ExportFormat;
        data: string;
      }) => {
        checkForRestart();
        if (params.format !== "mp3") throw new Error("Only MP3 downloads are supported");
        const buffer = Buffer.from(params.data, "base64");
        return runRequest(
          FileService.saveExport(params.fileName, params.format, buffer),
        );
      }),

      checkForUpdate: async () => {
        return runRequest(UpdateService.checkForUpdate());
      },

      downloadUpdate: async () => {
        return runRequest(UpdateService.downloadUpdate());
      },

      applyUpdate: async () => {
        if (applyingUpdate) return applyingUpdate;
        if (!canQuitNatively()) return { success: false, error: "Restart postponed. Try again." };
        // The updater requests quit approval asynchronously. Reserve the whole
        // operation so a picker cannot start between validation and shutdown.
        applyingUpdate = runRequest(UpdateService.applyUpdate()).finally(() => { applyingUpdate = undefined; });
        return applyingUpdate;
      },

      getAppVersion: async () => {
        return runRequest(UpdateService.getAppVersion());
      },

      transcribeRecording: async (params: {
        recordingId: string;
        trackKind: TrackKind;
      }): Promise<TranscriptionResult> => {
        checkForRestart();
        // Acknowledge immediately. Native recognition and uploads can both
        // outlive Electrobun's request timeout.
        return transcribeForLibrary(params.recordingId, params.trackKind, {
          allowNativeFallback: false, takePreview: preview.take,
        });
      },

      getSpeechTranscriberStatus: async (params) => speechTranscriberModel.status(params?.language),
      installSpeechTranscriber: async (params) => speechTranscriberModel.install(params?.language),
      getTranscriptionConfig: async () => {
        const config = await runRequest(
          TranscriptionService.loadConfig(),
        );
        // macOS であればネイティブ文字起こしオプションを表示する。
        // バイナリが未ビルドでもトグルを表示し、実行時にエラーで案内する。
        return {
          ...config,
          nativeAvailable: process.platform === "darwin",
        };
      },

      setTranscriptionConfig,
    },

    messages: {
      // Shutdown can close the owner WebView before a request could be answered.
      quitApp: () => { quitWhenIdle(); },
      keepRecordingAudioAvailable: ({ recordingId }) => {
        if (!audioStorage || typeof recordingId !== "string" || !recordingId || recordingId.length > 128) return;
        const now = performance.now();
        for (const [id, until] of playbackLeases) {
          if (until <= now) playbackLeases.delete(id);
        }
        if (playbackLeases.size >= 100 && !playbackLeases.has(recordingId)) return;
        playbackLeases.set(recordingId, now + LIBRARY_LEASE_MS);
      },
      residentInputs: (message) => {
        if (process.platform === "darwin") inputMenu.update(message);
      },
      floatingState: (state: FloatingUpdate) => {
        if (process.platform === "darwin" && !applyingUpdate) {
          if (state.phase === "starting") acquiringUntil ||= performance.now() + rendererHandoffMs;
          else acquiringUntil = 0;
          // Promotion happens in the owner after recording has already begun.
          if (state.phase === "starting" || state.phase === "recording") {
            captureMode = state.mode === "meeting" || state.mode === "dictation" ? state.mode : "recorder";
          }
        }
        floating?.publish(state);
      },
      dictationCue: (message) => {
        if (process.platform === "darwin" && (message?.cue === "start" || message?.cue === "complete")) {
          playDictationCue(message.cue);
        }
      },
      prepareOllamaFillers: (message) => {
        if (!canPreloadFillers || !pending?.sessionId || pending.saved || pending.token !== message?.token ||
            pending.sessionId !== message.sessionId || opening.has(pending.sessionId) ||
            captureMode !== "dictation" || !FileService.hasActiveRecording()) return;
        void prepareOllamaFillers();
      },
      logFromRenderer: (payload: { level: string; message: string }) => {
        console.log(`[renderer:${payload.level}]`, payload.message);
      },
    },
  },
});
