import { create } from "zustand";
import type { MeetingNotes } from "@shared/types.js";
import { useDictationStore } from "./dictationStore.js";
import { useRecordingStore } from "./recordingStore.js";

type MeetingState = (
  | { armed: boolean; meeting: null; draft: "" }
  | { armed: false; meeting: MeetingNotes; draft: string }
) & {
  setArmed: (enabled: boolean) => void;
  beginIfArmed: () => void;
  promoteToMeeting: () => void;
  setDraft: (text: string) => void;
  addNote: (text: string) => void;
  mark: () => void;
  snapshot: () => MeetingNotes | null;
  unsavedMeetings: MeetingNotes[];
  keepUnsavedMeeting: (meeting: MeetingNotes) => void;
  dismissUnsavedMeeting: (meeting: MeetingNotes) => void;
  reset: () => void;
};

const idle = { armed: false, meeting: null, draft: "" } as const;

function recording() {
  const { sessionState } = useRecordingStore.getState();
  return sessionState.type === "recording" || sessionState.type === "degraded";
}

function elapsed() {
  return Math.max(0, Math.floor(useRecordingStore.getState().elapsedMs));
}

function append(meeting: MeetingNotes, input: string): MeetingNotes {
  const text = input.trim();
  if (!text) return meeting;
  const atMs = Math.max(elapsed(), meeting.notes.at(-1)?.atMs ?? meeting.startedAtMs);
  return { ...meeting, notes: [...meeting.notes, { atMs, text }] };
}

export const useMeetingStore = create<MeetingState>((set, get) => ({
  ...idle,
  setArmed(armed) {
    const { sessionState } = useRecordingStore.getState();
    if (sessionState.type !== "idle" && sessionState.type !== "error") return;
    if (useDictationStore.getState().phase !== "idle") return;
    set({ ...idle, armed });
  },
  beginIfArmed() {
    if (get().armed) set({ ...idle, meeting: { startedAtMs: 0, notes: [] } });
  },
  promoteToMeeting() {
    if (!recording() || get().meeting) return;
    // Revoke insertion synchronously. The same capture pipeline continues
    // with its original streams and elapsed clock, including pre-meeting audio.
    useDictationStore.getState().cancel();
    set({ ...idle, meeting: { startedAtMs: elapsed(), notes: [] } });
  },
  setDraft(draft) {
    const { meeting } = get();
    if (meeting && recording()) set({ armed: false, meeting, draft });
  },
  addNote(text) {
    const { meeting } = get();
    if (meeting && recording() && text.trim()) {
      set({ ...idle, meeting: append(meeting, text) });
    }
  },
  mark() {
    const { meeting, draft } = get();
    if (!meeting || !recording()) return;
    set({ armed: false, meeting: append(meeting, "Bookmark"), draft });
  },
  snapshot() {
    const { meeting, draft } = get();
    return meeting && append(meeting, draft);
  },
  // Capture cleanup only resets the active session. Recovery lasts until
  // explicit dismissal or the end of this WebView's lifetime.
  unsavedMeetings: [],
  keepUnsavedMeeting(meeting) {
    if (!meeting.notes.length) return;
    set((state) => ({ unsavedMeetings: [...state.unsavedMeetings, meeting] }));
  },
  dismissUnsavedMeeting(meeting) {
    set((state) => ({
      unsavedMeetings: state.unsavedMeetings.filter((entry) => entry !== meeting),
    }));
  },
  reset() { set(idle); },
}));
