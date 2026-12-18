import type { FloatingState } from "../shared/floating.js";
import type { PermissionKind } from "../shared/permissions.js";
import { permissionSettingsUrl } from "./services/PermissionSettings.js";
import { BrowserView, Utils } from "electrobun/main";
import { Effect } from "effect";
import type { CrossRecorderRPC } from "../shared/rpc-schema.js";
import type {
  ExportFormat,
  MeetingNotes,
  RecordingConfig,
  TrackKind,
  TranscriptionConfig,
  TranscriptionResult,
} from "../shared/types.js";
import * as FileService from "./services/FileService.js";
import * as RecordingManager from "./services/RecordingManager.js";
import * as TranscriptionService from "./services/TranscriptionService.js";
import * as UpdateService from "./services/UpdateService.js";
import { NativeSystemAudioCapture } from "./services/NativeSystemAudioCapture.js";
import { DesktopControlsService } from "./services/DesktopControls.js";
import { dictation } from "./services/DictationService.js";

// Bind automatic input to a fresh OS shortcut and the next microphone-only
// recording. The renderer never supplies text or a destination to the helper.
let shortcutAt = -Infinity;
let pending: { token: string; binding: boolean; sessionId?: string; saved?: boolean } | undefined;

export function canPromoteMeeting(): boolean {
  return Boolean(pending?.sessionId && !pending.saved);
}

export function onRecordingShortcut() {
  shortcutAt = performance.now();
  rpc.send.toggleRecording({});
}

export function disposeDictation() {
  pending = undefined;
  shortcutAt = -Infinity;
  dictation.dispose();
}

let publishFloatingState: ((state: FloatingState) => void) | undefined;
export function setFloatingPublisher(publish: (state: FloatingState) => void) {
  publishFloatingState = publish;
}

export const desktopControls = new DesktopControlsService();
const nativeCapture = new NativeSystemAudioCapture();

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

export const rpc = BrowserView.defineRPC<CrossRecorderRPC>({
  handlers: {
    requests: {
      openPermissionSettings: async ({ kind }: { kind: PermissionKind }) => {
        const url = permissionSettingsUrl(process.platform, kind);
        return { success: url !== null && Utils.openExternal(url) };
      },
      // A hidden recorder cannot rely on navigator.clipboard having focus.
      // Only the owner WebView receives text. The panel sends an action.
      copyDictationText: async ({ text }: { text: string }) => {
        if (typeof text !== "string" || !text.trim() || text.includes("\0")) return { success: false };
        const write = Effect.runSyncExit(Effect.sync(() => {
          Utils.clipboardWriteText(text);
          // The native writer returns void. Keep the readback local to this comparison.
          return Utils.clipboardReadText() === text;
        }));
        return { success: write._tag === "Success" && write.value };
      },
      beginDictation: async () => {
        if (!desktopControls.getState().shortcutEnabled || performance.now() - shortcutAt > 2500) {
          throw new Error("Start dictation with the global recording shortcut.");
        }
        const pressedAt = shortcutAt;
        shortcutAt = -Infinity;
        const { token, ready } = dictation.begin(pressedAt);
        pending = { token, binding: true };
        await ready;
        if (pending?.token !== token) throw new Error("Dictation was cancelled.");
        pending.binding = false;
        return { token };
      },
      finishDictation: async ({
        token, recordingId, preferences,
      }: CrossRecorderRPC["bun"]["requests"]["finishDictation"]["params"]) => {
        if (!pending?.saved || pending.token !== token || pending.sessionId !== recordingId) {
          throw new Error("This recording does not belong to the current dictation.");
        }
        pending = undefined;
        const success = dictation.finish(
          token, recordingId,
          (result) => rpc.send.dictationResult(result),
          (result) => rpc.send.transcriptionStatus({ recordingId, result }),
          preferences,
        );
        return { success };
      },
      discardDictation: async ({ token }: { token: string }) => {
        if (pending?.token === token) pending = undefined;
        dictation.discard(token);
        return { success: true };
      },
      getDesktopControls: async () => desktopControls.getState(),
      setShortcutKey: async ({ target, accelerator }: { target: "recording" | "meeting"; accelerator: string }) =>
        desktopControls.setShortcutKey(target, accelerator),
      setGlobalShortcut: async ({ enabled }: { enabled: boolean }) =>
        desktopControls.setGlobalShortcut(enabled),
      setMeetingShortcut: async ({ enabled }: { enabled: boolean }) =>
        desktopControls.setMeetingShortcut(enabled),
      setCompactMode: async ({ enabled }: { enabled: boolean }) =>
        desktopControls.setCompactMode(enabled),

      getPlatform: async () => {
        return {
          platform: process.platform,
          nativeSystemAudioAvailable: NativeSystemAudioCapture.isAvailable(),
        };
      },

      checkSystemAudioPermission: async () => {
        if (!NativeSystemAudioCapture.isAvailable()) {
          return {
            ok: false as const,
            reason: "Native capture not available on this platform",
          };
        }
        return NativeSystemAudioCapture.checkPermission();
      },

      startRecordingSession: async (params: {
        sessionId: string;
        config: RecordingConfig;
        tracks: Array<{ trackKind: TrackKind; channels: number }>;
        nativeSystemAudio?: boolean;
      }) => {
        if (pending && !pending.binding && !pending.sessionId && params.tracks.length === 1 &&
            params.tracks[0]?.trackKind === "mic" && !params.nativeSystemAudio) {
          pending.sessionId = params.sessionId;
        }
        const result = await Effect.runPromise(
          FileService.startSession(params.sessionId, params.config, params.tracks),
        );

        // ネイティブシステム音声キャプチャを開始（macOS/Linux で利用可能）
        // 失敗時はファイルセッションをクリーンアップしてからエラーを伝播する
        if (params.nativeSystemAudio) {
          await Effect.runPromise(
            Effect.tryPromise({
              try: () =>
                nativeCapture.start(
                  params.sessionId,
                  params.config.sampleRate,
                  (buffer) => {
                    const written = FileService.writeChunkSync(
                      params.sessionId,
                      "system",
                      buffer,
                    );
                    notifyTrackLimit(params.sessionId, "system", written);
                    if (written.limitReached) {
                      // Stop at the writer boundary even if UI delivery fails.
                      // The session guard prevents a stale callback from stopping
                      // another recording's native producer.
                      void nativeCapture.stopIfActive(params.sessionId).catch((error) => {
                        console.error("[RPC] Failed to stop capped native capture:", error);
                      });
                    }
                  },
                  (level) => rpc.send.nativeSystemAudioLevel({ sessionId: params.sessionId, level }),
                  (reason) => rpc.send.nativeSystemAudioError({ sessionId: params.sessionId, reason }),
                  (status) => rpc.send.nativeSystemAudioReceiveState({ sessionId: params.sessionId, status }),
                ),
              catch: (err) => err as Error,
            }).pipe(
              Effect.tapError(() =>
                FileService.cancelSession(params.sessionId).pipe(
                  Effect.catchAll(() => Effect.void),
                ),
              ),
            ),
          );
        }

        return result;
      },

      saveRecordingChunk: async (params: {
        sessionId: string;
        trackKind: TrackKind;
        chunkIndex: number;
        pcmData: string;
      }) => {
        const buffer = Buffer.from(params.pcmData, "base64");
        const written = await Effect.runPromise(
          FileService.writeChunk(params.sessionId, params.trackKind, buffer),
        );
        return notifyTrackLimit(params.sessionId, params.trackKind, written);
      },

      finalizeRecording: async (params: {
        sessionId: string;
        config: RecordingConfig;
        totalChunks: Record<TrackKind, number>;
        meeting?: MeetingNotes;
      }) => {
        // Promotion revokes automatic insertion even if the renderer's
        // discard request arrives late or fails in transport.
        if (params.meeting && pending?.sessionId === params.sessionId) {
          dictation.discard(pending.token);
          pending = undefined;
        }
        // Stop native capture first to flush remaining PCM data
        await nativeCapture.stopIfActive(params.sessionId);

        const metadata = await Effect.runPromise(
          FileService.finalizeRecording(
            params.sessionId,
            params.config,
            params.totalChunks,
          ),
        );
        if (params.meeting) metadata.meeting = params.meeting;
        await Effect.runPromise(RecordingManager.addRecording(metadata));
        if (pending && pending.sessionId === metadata.id) pending.saved = true;
        return metadata;
      },

      cancelRecording: async (params: { sessionId: string }) => {
        await nativeCapture.stopIfActive(params.sessionId);
        return Effect.runPromise(FileService.cancelSession(params.sessionId));
      },

      getRecordings: async () => {
        return Effect.runPromise(RecordingManager.getRecordings());
      },

      deleteRecording: async (params: { recordingId: string }) => {
        return Effect.runPromise(
          RecordingManager.deleteRecording(params.recordingId),
        );
      },

      openFileLocation: async (params: { filePath: string }) => {
        return Effect.runPromise(FileService.openFileLocation(params.filePath));
      },

      getPlaybackData: async (params: { filePath: string }) => {
        return Effect.runPromise(FileService.getPlaybackData(params.filePath));
      },

      exportRecording: async (params: {
        fileName: string;
        format: ExportFormat;
        data: string;
      }) => {
        const buffer = Buffer.from(params.data, "base64");
        return Effect.runPromise(
          FileService.saveExport(params.fileName, params.format, buffer),
        );
      },

      checkForUpdate: async () => {
        return Effect.runPromise(UpdateService.checkForUpdate());
      },

      downloadUpdate: async () => {
        return Effect.runPromise(UpdateService.downloadUpdate());
      },

      applyUpdate: async () => {
        return Effect.runPromise(UpdateService.applyUpdate());
      },

      getAppVersion: async () => {
        return Effect.runPromise(UpdateService.getAppVersion());
      },

      transcribeRecording: async (params: {
        recordingId: string;
        trackKind: TrackKind;
      }): Promise<TranscriptionResult> => {
        // Acknowledge immediately. Native recognition and uploads can both
        // outlive Electrobun's request timeout.
        return TranscriptionService.startTranscription(
          params.recordingId,
          params.trackKind,
          (result) => rpc.send.transcriptionStatus({ recordingId: params.recordingId, result }),
        );
      },

      getTranscriptionConfig: async () => {
        const config = await Effect.runPromise(
          TranscriptionService.loadConfig(),
        );
        // macOS であればネイティブ文字起こしオプションを表示する。
        // バイナリが未ビルドでもトグルを表示し、実行時にエラーで案内する。
        return {
          ...config,
          nativeAvailable: process.platform === "darwin",
        };
      },

      setTranscriptionConfig: async (params: TranscriptionConfig) => {
        await Effect.runPromise(TranscriptionService.saveConfig(params));
        return { success: true };
      },
    },

    messages: {
      // Shutdown can close the owner WebView before a request could be answered.
      quitApp: () => { Utils.quit(); },
      floatingState: (state: FloatingState) => publishFloatingState?.(state),
      logFromRenderer: (payload: { level: string; message: string }) => {
        console.log(`[renderer:${payload.level}]`, payload.message);
      },
    },
  },
});
