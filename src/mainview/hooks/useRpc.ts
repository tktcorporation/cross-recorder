import type { ShortcutTarget } from "@shared/shortcuts.js";
import type { FileTranscriptionCommand } from "@shared/fileTranscription.js";
import type { DictationAccessKind, PermissionKind } from "@shared/permissions.js";
import { useMemo } from "react";
import { rpc } from "../rpc.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { fileTranscriptionBusy, useRecordingStore } from "../stores/recordingStore.js";

function permissionActionBusy() {
  const { sessionState } = useRecordingStore.getState();
  return (sessionState.type !== "idle" && sessionState.type !== "error") || useDictationStore.getState().phase !== "idle";
}

export function useRpc() {
  const request = useMemo(
    () => ({
      quitApp: async () => {
        const { platform, sessionState, fileTranscription } = useRecordingStore.getState();
        if (!platform || platform === "browser-preview" || fileTranscriptionBusy(fileTranscription) ||
            (sessionState.type !== "idle" && sessionState.type !== "error")) return { success: false };
        await rpc.send.quitApp({});
        return { success: true };
      },
      getPermissionStatus: () => rpc.request.getPermissionStatus({}),
      getFileTranscription: (params: Record<string, never>) => rpc.request.getFileTranscription(params),
      fileTranscription: (command: FileTranscriptionCommand) => rpc.request.fileTranscription(command),
      revealRunningApp: () => rpc.request.revealRunningApp({}),
      requestAccessibilityAccess: () => {
        if (permissionActionBusy()) return Promise.resolve({ success: false });
        return rpc.request.requestAccessibilityAccess({});
      },
      requestDictationAccess: (kind: DictationAccessKind) => {
        const { platform, nativeMicAvailable } = useRecordingStore.getState();
        if (platform !== "darwin" || (kind === "microphone" && !nativeMicAvailable) || permissionActionBusy()) {
          return Promise.resolve({ success: false });
        }
        return rpc.request.requestDictationAccess({ kind });
      },
      openPermissionSettings: (kind: PermissionKind) => {
        if (useRecordingStore.getState().platform === "darwin" && permissionActionBusy()) return Promise.resolve({ success: false });
        return rpc.request.openPermissionSettings({ kind });
      },
      beginDictation: (params: Parameters<typeof rpc.request.beginDictation>[0]) => rpc.request.beginDictation(params),
      prepareOllamaFillers: (params: Parameters<typeof rpc.send.prepareOllamaFillers>[0]) =>
        rpc.send.prepareOllamaFillers(params),
      finishDictation: (params: Parameters<typeof rpc.request.finishDictation>[0]) => rpc.request.finishDictation(params),
      discardDictation: (params: { token: string }) => rpc.request.discardDictation(params),
      getDesktopControls: () => rpc.request.getDesktopControls({}),
      setMeetingShortcut: (enabled: boolean) => rpc.request.setMeetingShortcut({ enabled }),
      setPasteLastShortcut: (enabled: boolean) => rpc.request.setPasteLastShortcut({ enabled }),
      setShortcutKey: (target: ShortcutTarget, accelerator: string) =>
        rpc.request.setShortcutKey({ target, accelerator }),
      setGlobeShortcut: (params: Parameters<typeof rpc.request.setGlobeShortcut>[0]) => rpc.request.setGlobeShortcut(params),
      setGlobalShortcut: (enabled: boolean) => rpc.request.setGlobalShortcut({ enabled }),
      getPlatform: (params: Parameters<typeof rpc.request.getPlatform>[0]) =>
        rpc.request.getPlatform(params),
      listMicrophones: () => rpc.request.listMicrophones({}),
      checkSystemAudioPermission: (params: Parameters<typeof rpc.request.checkSystemAudioPermission>[0]) =>
        rpc.request.checkSystemAudioPermission(params),
      startRecordingSession: (params: Parameters<typeof rpc.request.startRecordingSession>[0]) =>
        rpc.request.startRecordingSession(params),
      saveRecordingChunk: (params: Parameters<typeof rpc.request.saveRecordingChunk>[0]) =>
        rpc.request.saveRecordingChunk(params),
      finalizeRecording: (params: Parameters<typeof rpc.request.finalizeRecording>[0]) =>
        rpc.request.finalizeRecording(params),
      cancelRecording: (params: Parameters<typeof rpc.request.cancelRecording>[0]) =>
        rpc.request.cancelRecording(params),
      getRecordings: (params: Parameters<typeof rpc.request.getRecordings>[0]) =>
        rpc.request.getRecordings(params),
      deleteRecording: (params: Parameters<typeof rpc.request.deleteRecording>[0]) =>
        rpc.request.deleteRecording(params),
      openFileLocation: (params: Parameters<typeof rpc.request.openFileLocation>[0]) =>
        rpc.request.openFileLocation(params),
      keepRecordingAudioAvailable: (recordingId: string) =>
        rpc.send.keepRecordingAudioAvailable({ recordingId }),
      openPlayback: (params: Parameters<typeof rpc.request.openPlayback>[0]) =>
        rpc.request.openPlayback(params),
      playbackStatus: (params: Parameters<typeof rpc.request.playbackStatus>[0]) =>
        rpc.request.playbackStatus(params),
      readPlayback: (params: Parameters<typeof rpc.request.readPlayback>[0]) =>
        rpc.request.readPlayback(params),
      closePlayback: (params: Parameters<typeof rpc.request.closePlayback>[0]) =>
        rpc.request.closePlayback(params),
      startMp3: (params: Parameters<typeof rpc.request.startMp3>[0]) =>
        rpc.request.startMp3(params),
      mp3Status: (params: Parameters<typeof rpc.request.mp3Status>[0]) =>
        rpc.request.mp3Status(params),
      getPlaybackData: (params: Parameters<typeof rpc.request.getPlaybackData>[0]) =>
        rpc.request.getPlaybackData(params),
      saveMeetingMinutes: (params: { id: string }) => rpc.request.saveMeetingMinutes(params),
      exportRecording: (params: Parameters<typeof rpc.request.exportRecording>[0]) =>
        rpc.request.exportRecording(params),
      transcribeRecording: (params: Parameters<typeof rpc.request.transcribeRecording>[0]) =>
        rpc.request.transcribeRecording(params),
      getSpeechTranscriberStatus: (params: Parameters<typeof rpc.request.getSpeechTranscriberStatus>[0]) =>
        rpc.request.getSpeechTranscriberStatus(params),
      installSpeechTranscriber: (params: Parameters<typeof rpc.request.installSpeechTranscriber>[0]) =>
        rpc.request.installSpeechTranscriber(params),
      getTranscriptionConfig: (params: Parameters<typeof rpc.request.getTranscriptionConfig>[0]) =>
        rpc.request.getTranscriptionConfig(params),
      setTranscriptionConfig: (params: Parameters<typeof rpc.request.setTranscriptionConfig>[0]) =>
        rpc.request.setTranscriptionConfig(params),
    }),
    [],
  );

  return { request };
}
