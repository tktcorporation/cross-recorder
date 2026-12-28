import { create } from "zustand";
import { transcriptTexts } from "@shared/transcripts.js";
import type { DictationResult } from "@shared/types.js";
import type { rpc } from "../rpc.js";
import type { useRpc } from "../hooks/useRpc.js";
import { readPreferences } from "../lib/dictationPreferences.js";
import { hasPartialMic, type LibraryRecording, useRecordingStore } from "./recordingStore.js";

export const PARTIAL_DICTATION_MESSAGE = "Partial transcript saved in Library. Nothing was pasted.";

// A late transcript belongs to Library. Its text never enters the delivery path.
export type DictationFeedbackResult = DictationResult | {
  status: "library-saved";
  recordingId: string;
  token: string;
  text: "";
  reason?: never;
  raw?: never;
  copiedToClipboard?: never;
};

export function isPartialDictation(result: DictationFeedbackResult | null) {
  return result?.status === "error" && result.reason === "incomplete";
}

// The saved transcript and the transcription timeout can arrive in either order.
// Only update feedback. A saved transcript must never resume delivery.
function reconcileFeedback(result: DictationFeedbackResult, recordings: LibraryRecording[]): DictationFeedbackResult | null {
  const recording = recordings.find(({ id }) => id === result.recordingId);
  if (!recording) return null;
  const late = result.status === "library-saved" || (result.status === "error" && result.reason === "timeout");
  if (!late && !isPartialDictation(result)) return result;
  if (late && (recording.micRetryStarted || recording.micRetranscribed)) return null;
  if (!transcriptTexts(recording).mic?.trim()) return result.status === "library-saved" ? null : result;
  if (hasPartialMic(recording)) {
    return isPartialDictation(result) ? result : {
      token: result.token, recordingId: result.recordingId, status: "error", reason: "incomplete", text: "",
    };
  }
  if (!late) return null;
  return result.status === "library-saved" ? result : {
    token: result.token, recordingId: result.recordingId, status: "library-saved", text: "",
  };
}

type Transport = Pick<ReturnType<typeof useRpc>["request"],
  "beginDictation" | "finishDictation" | "discardDictation">;

type ClipboardRequest = Pick<typeof rpc.request, "copyDictationText">;

// Only macOS failures reported before a write can safely use the local field.
// An attempted or uncertain write must stay on the manual recovery path.
const practiceFailures = new Set([
  "focus-busy", "focus-app-busy", "focus-window-busy", "focus-unavailable", "focus-access",
  "unsupported-focus", "unsupported-role", "unsupported-enabled", "unsupported-focused",
  "unsupported-write-access", "unsupported-caret", "permission", "bind-timeout",
]);

type Job = {
  insertIntoPractice?: (text: string) => boolean;
  request: Transport;
  target: Promise<string | null>;
  pending?: { recordingId: string; token?: string };
};

type DictationState = {
  enabled: boolean;
  phase: "idle" | "recording" | "transcribing";
  result: DictationFeedbackResult | null;
  manualCopy: "pending" | "copied" | "failed" | null;
  copyResult: (result: DictationFeedbackResult, request: ClipboardRequest) => Promise<void>;
  formattedById: ReadonlyMap<string, string>;
  setEnabled: (enabled: boolean) => void;
  begin: (request: Transport, shortcutToken?: string) => void;
  waitForTarget: () => Promise<string | null>;
  finish: (recordingId: string) => void;
  bindPracticeField: (insert: (text: string) => boolean) => void;
  receive: (result: DictationResult) => void;
  cancel: () => void;
  dismiss: () => void;
};

const preference = "cross-recorder-dictation";
const historyLimit = 50;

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

  // Library deletion also revokes an outstanding result for that recording.
  useRecordingStore.subscribe(({ recordings }, previous) => {
    if (recordings === previous.recordings) return;
    const { formattedById, result } = get();
    if (!formattedById.size && !result && !job?.pending) return;
    const ids = new Set(recordings.map(({ id }) => id));
    if (job?.pending && !ids.has(job.pending.recordingId)) get().cancel();
    if (result) {
      const feedback = reconcileFeedback(result, recordings);
      if (feedback !== result) set({ result: feedback, manualCopy: null });
    }
    const retained = new Map([...formattedById].filter(([id]) => ids.has(id)));
    if (retained.size !== formattedById.size) set({ formattedById: retained });
  });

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
    manualCopy: null,
    formattedById: new Map(),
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
    begin(request, shortcutToken) {
      if (!get().enabled || job) return;
      // The native helper can defer a permission prompt without delaying
      // an authorized microphone. Unknown platforms take the serial path.
      const { platform, nativeMicAvailable, pendingMicChoice } = useRecordingStore.getState();
      const nativeMic = platform === "darwin" && nativeMicAvailable;
      // A device scan can outlast a shortcut. Claim this press while fresh,
      // leaving the usual native shortcut free of the extra round trip.
      const target = nativeMic && shortcutToken && !pendingMicChoice ? Promise.resolve(shortcutToken) : request.beginDictation({
        nativeMic, ...(nativeMic && shortcutToken && { shortcutToken }),
      }).then(({ token }) => token, (cause) => {
        console.error("Could not start dictation", cause);
        return null;
      });
      job = { request, target };
      set({ phase: "recording", result: null, manualCopy: null });
    },
    async waitForTarget() {
      const owner = job;
      if (!owner) return null;
      const token = await owner.target;
      return job === owner ? token : null;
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
    bindPracticeField(insert) {
      if (job?.pending && !job.insertIntoPractice && useRecordingStore.getState().platform === "darwin") {
        job.insertIntoPractice = insert;
      }
    },
    receive(result) {
      if (!job?.pending || job.pending.token === undefined || job.pending.token !== result.token ||
          job.pending.recordingId !== result.recordingId) return;
      const { insertIntoPractice } = job;
      job = undefined;
      const feedback = reconcileFeedback(result, useRecordingStore.getState().recordings);
      if (!feedback || feedback.status === "error" || feedback.status === "library-saved" || !feedback.text.trim()) {
        set({ phase: "idle", result: feedback });
        return;
      }
      if (insertIntoPractice && result.status === "copy" && result.reason && practiceFailures.has(result.reason)) {
        try {
          // Keep the native reason for permission help and the actual clipboard outcome.
          if (insertIntoPractice(result.text)) result = { ...result, status: "inserted" };
        } catch (cause) {
          console.error("Could not insert into the practice field", cause);
          result = { ...result, reason: "failed" };
        }
      }
      // Keep only the delivered string in memory. Library metadata owns the raw transcript.
      const formattedById = new Map(get().formattedById);
      formattedById.delete(result.recordingId);
      formattedById.set(result.recordingId, result.text);
      const oldest = formattedById.keys().next();
      if (formattedById.size > historyLimit && !oldest.done) formattedById.delete(oldest.value);
      set({ phase: "idle", result, formattedById });
    },
    cancel() {
      const owner = job;
      if (!owner) return;
      job = undefined;
      discard(owner);
      set({ phase: "idle", result: null });
    },
    async copyResult(result, request) {
      if (get().result !== result || !result.text || get().manualCopy === "pending") return;
      // Preserve result identity so retries cannot trigger another insertion notice.
      set({ manualCopy: "pending" });
      let success = false;
      try {
        success = (await request.copyDictationText({ text: result.text })).success;
      } catch {
        // A rejected request leaves the same manual recovery path as a refused copy.
      }
      if (get().result === result) set({ manualCopy: success ? "copied" : "failed" });
    },
    dismiss() { set({ result: null, manualCopy: null }); },
  };
});
