import Electrobun, { Electroview } from "electrobun/view";
import { useRecordingStore } from "./stores/recordingStore.js";
import type { CrossRecorderRPC } from "@shared/rpc-schema.js";

const rpc = Electroview.defineRPC<CrossRecorderRPC>({
  // Native capture may spend 10 s starting and 3 s cleaning up a failure.
  // Keep the RPC alive through both phases so the session retains its owner.
  maxRequestTime: 30_000,
  handlers: {
    requests: {
      chooseResidentMicrophone: async (detail) => {
        window.dispatchEvent(new CustomEvent("choose-resident-microphone", { detail }));
        // The listener installs the pending choice synchronously. Acknowledge
        // only after discovery and the synchronous profile save have settled.
        await useRecordingStore.getState().pendingMicChoice;
        return null;
      },
    },
    messages: {
      showRecorder: (detail) => {
        window.dispatchEvent(new CustomEvent("show-recorder", { detail }));
      },
      refreshResidentMicrophones: (detail) => {
        window.dispatchEvent(new CustomEvent("refresh-resident-microphones", { detail }));
      },
      residentLanguageChanged: (detail) => {
        window.dispatchEvent(new CustomEvent("resident-language-changed", { detail }));
      },
      showHistory: (detail) => {
        window.dispatchEvent(new CustomEvent("show-history", { detail }));
      },
      fileTranscriptionStatus: (detail) => {
        window.dispatchEvent(new CustomEvent("file-transcription-status", { detail }));
      },
      dictationResult: (detail) => {
        window.dispatchEvent(new CustomEvent("dictation-result", { detail }));
      },
      promoteMeeting: (detail) => {
        window.dispatchEvent(new CustomEvent("promote-meeting", { detail }));
      },
      toggleRecording: (data) => {
        window.dispatchEvent(new CustomEvent("toggle-recording", { detail: data }));
      },
      recordingStatus: (data) => {
        window.dispatchEvent(
          new CustomEvent("recording-status", { detail: data }),
        );
      },
      deviceListChanged: (data) => {
        window.dispatchEvent(
          new CustomEvent("device-list-changed", { detail: data }),
        );
      },
      updateStatus: (data) => {
        window.dispatchEvent(
          new CustomEvent("update-status", { detail: data }),
        );
      },
      nativeMicLevel: (data) => {
        window.dispatchEvent(new CustomEvent("native-mic-level", { detail: data }));
      },
      nativeMicReceiveState: (data) => {
        window.dispatchEvent(new CustomEvent("native-mic-receive-state", { detail: data }));
      },
      nativeMicError: (data) => {
        window.dispatchEvent(new CustomEvent("native-mic-error", { detail: data }));
      },
      nativeSystemAudioLevel: (data) => {
        window.dispatchEvent(
          new CustomEvent("native-system-audio-level", { detail: data }),
        );
      },
      nativeSystemAudioError: (data) => {
        window.dispatchEvent(
          new CustomEvent("native-system-audio-error", { detail: data }),
        );
      },
      nativeSystemAudioReceiveState: (data) => {
        window.dispatchEvent(
          new CustomEvent("native-system-audio-receive-state", { detail: data }),
        );
      },
      recordingTrackLimitReached: (data) => {
        window.dispatchEvent(
          new CustomEvent("recording-track-limit-reached", { detail: data }),
        );
      },
      recordingStorageUpdated: (data) => {
        useRecordingStore.getState().updateRecordingStorage(data);
      },
      transcriptionStatus: (data) => {
        window.dispatchEvent(
          new CustomEvent("transcription-status", { detail: data }),
        );
      },
    },
  },
});

const electrobun = new Electrobun.Electroview({ rpc });

export { rpc };
export default electrobun;
