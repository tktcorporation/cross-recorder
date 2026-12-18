import { create } from "zustand";
import type { DictationResult } from "@shared/types.js";
import type { useRpc } from "../hooks/useRpc.js";
import { readPreferences } from "../lib/dictationPreferences.js";
import { useRecordingStore } from "./recordingStore.js";

type Transport = Pick<ReturnType<typeof useRpc>["request"],
  "beginDictation" | "finishDictation" | "discardDictation">;

type Job = {
  request: Transport;
  target: Promise<string | null>;
  pending?: { recordingId: string; token?: string };
};

type DictationState = {
  enabled: boolean;
  phase: "idle" | "recording" | "transcribing";
  result: DictationResult | null;
  setEnabled: (enabled: boolean) => void;
  begin: (request: Transport) => void;
  waitForTarget: () => Promise<boolean>;
  finish: (recordingId: string) => void;
  receive: (result: DictationResult) => void;
  cancel: () => void;
  dismiss: () => void;
};

const preference = "cross-recorder-dictation";

function loadPreference() {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(preference) === "enabled";
  } catch (cause) {
    if (!(cause instanceof DOMException)) throw cause;
    // A restricted WebView must never opt into dictation implicitly.
    return false;
  }
}

export const useDictationStore = create<DictationState>((set, get) => {
  // Ownership survives recording finalization, but is revoked synchronously
  // on cancellation, including while the target RPC is still in flight.
  let job: Job | undefined;

  function discard(owner: Job) {
    void owner.target.then(async (token) => {
      if (token) await owner.request.discardDictation({ token });
    }).catch((cause) => {
      console.error("Dictation cancellation failed", cause);
      useRecordingStore.getState().setRecordingError("Could not confirm dictation cancellation.");
    });
  }

  return {
    enabled: loadPreference(),
    phase: "idle",
    result: null,
    setEnabled(enabled) {
      if (!enabled) get().cancel();
      set({ enabled });
      if (typeof window === "undefined") return;
      // Never write target tokens, text, or in-flight jobs to WebView storage.
      try {
        if (enabled) window.localStorage.setItem(preference, "enabled");
        else window.localStorage.removeItem(preference);
      } catch (cause) {
        if (!(cause instanceof DOMException)) throw cause;
        useRecordingStore.getState().setRecordingError("Dictation preference changed only for this session.");
      }
    },
    begin(request) {
      if (!get().enabled || job) return;
      // Capture the target before any audio permission prompts can take focus.
      const target = request.beginDictation({}).then(({ token }) => token, (cause) => {
        console.error("Could not start dictation", cause);
        return null;
      });
      job = { request, target };
      set({ phase: "recording", result: null });
    },
    async waitForTarget() {
      const owner = job;
      if (!owner) return false;
      const token = await owner.target;
      return job === owner && Boolean(token);
    },
    finish(recordingId) {
      const owner = job;
      if (!owner || owner.pending) return;
      owner.pending = { recordingId };
      set({ phase: "transcribing" });
      void owner.target.then(async (token) => {
        if (job !== owner) return;
        owner.pending = { token: token ?? "", recordingId };
        // The library owns recognition. Only mark it pending once we submit
        // the request, and let transcription-status settle it independently.
        let accepted = false;
        const reason = "Could not start dictation. Your recording is in the library.";
        if (token) {
          await useRecordingStore.getState().transcribe(recordingId, "mic", async () => {
            accepted = await owner.request.finishDictation({ token, recordingId, preferences: readPreferences() })
              .then(({ success }) => success, (cause) => {
                console.error("Could not finish dictation", cause);
                return false;
              });
            return accepted
              ? { status: "transcribing", trackKind: "mic" }
              : { status: "error", trackKind: "mic", error: reason };
          });
        }
        // A result may arrive before the acknowledgement.
        if (!accepted && job === owner) {
          discard(owner);
          get().receive({
            token: token ?? "", recordingId, status: "error", text: "",
            reason,
          });
        }
      });
    },
    receive(result) {
      if (!job?.pending || job.pending.token !== result.token ||
          job.pending.recordingId !== result.recordingId) return;
      job = undefined;
      set({ phase: "idle", result });
    },
    cancel() {
      const owner = job;
      if (!owner) return;
      job = undefined;
      discard(owner);
      set({ phase: "idle", result: null });
    },
    dismiss() { set({ result: null }); },
  };
});
