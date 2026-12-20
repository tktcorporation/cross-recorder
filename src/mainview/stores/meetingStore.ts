import { create } from "zustand";
import type { MeetingNotes } from "@shared/types.js";
import { useDictationStore } from "./dictationStore.js";
import { useRecordingStore } from "./recordingStore.js";

type MeetingState = (
  | { armed: boolean; meeting: null; draft: ""; draftAtMs: null }
  | { armed: false; meeting: MeetingNotes; draft: string; draftAtMs: number | null }
) & {
  selectNextRecordingMode: (mode: "voice" | "meeting") => void;
  beginIfArmed: () => void;
  continueRecordingAsMeeting: () => void;
  setDraft: (text: string) => void;
  addNote: (text: string) => void;
  mark: () => void;
  snapshot: () => MeetingNotes | null;
  unsavedMeetings: MeetingNotes[];
  keepUnsavedMeeting: (meeting: MeetingNotes) => void;
  dismissUnsavedMeeting: (meeting: MeetingNotes) => void;
  clearMeetingAndRestoreVoice: () => void;
};

const idle = { armed: false, meeting: null, draft: "", draftAtMs: null } as const;

function recording() {
  const { sessionState } = useRecordingStore.getState();
  return sessionState.type === "recording" || sessionState.type === "degraded";
}

function elapsed() {
  return Math.max(0, Math.floor(useRecordingStore.getState().elapsedMs));
}

function insertNote(meeting: MeetingNotes, input: string, anchor: number | null): MeetingNotes {
  const text = input.trim();
  if (!text) return meeting;
  const atMs = Math.max(meeting.startedAtMs, anchor ?? elapsed());
  // A draft can predate newer bookmarks. Insert after ties so identical
  // timestamps preserve the order in which entries were committed.
  const notes = [...meeting.notes];
  const next = notes.findIndex((note) => note.atMs > atMs);
  notes.splice(next < 0 ? notes.length : next, 0, { atMs, text });
  return { ...meeting, notes };
}

export const useMeetingStore = create<MeetingState>((set, get) => ({
  ...idle,
  selectNextRecordingMode(mode) {
    const { sessionState, setAudioMode } = useRecordingStore.getState();
    if (sessionState.type !== "idle" && sessionState.type !== "error") return;
    if (useDictationStore.getState().phase !== "idle") return;
    setAudioMode(mode, "select");
    set({ ...idle, armed: mode === "meeting" });
  },
  beginIfArmed() {
    if (get().armed) set({ ...idle, meeting: { startedAtMs: 0, notes: [] } });
  },
  continueRecordingAsMeeting() {
    if (!recording() || get().meeting) return;
    // Revoke insertion synchronously. The same capture pipeline continues
    // with its original streams and elapsed clock, including pre-meeting audio.
    useDictationStore.getState().cancel();
    set({ ...idle, meeting: { startedAtMs: elapsed(), notes: [] } });
  },
  setDraft(draft) {
    const { meeting, draftAtMs } = get();
    if (!meeting || !recording()) return;
    // Anchor the note to the first nonblank input until it is cleared or committed.
    const anchor = draft.trim() ? draftAtMs ?? Math.max(meeting.startedAtMs, elapsed()) : null;
    set({ armed: false, meeting, draft, draftAtMs: anchor });
  },
  addNote(text) {
    const { meeting, draftAtMs } = get();
    if (meeting && recording() && text.trim()) {
      set({ ...idle, meeting: insertNote(meeting, text, draftAtMs) });
    }
  },
  mark() {
    const { meeting } = get();
    if (!meeting || !recording()) return;
    set({ meeting: insertNote(meeting, "Bookmark", null) });
  },
  snapshot() {
    const { meeting, draft, draftAtMs } = get();
    return meeting && insertNote(meeting, draft, draftAtMs);
  },
  // Capture cleanup only resets the active session. Recovery lasts until
  // explicit dismissal or the end of this WebView's lifetime.
  unsavedMeetings: [],
  keepUnsavedMeeting(meeting) {
    if (!meeting.notes.length) return;
    set((state) => ({ unsavedMeetings: [...state.unsavedMeetings, meeting] }));
  },
  dismissUnsavedMeeting(meeting) {
    // Dismiss by snapshot identity. Different recordings can have identical notes.
    set((state) => ({
      unsavedMeetings: state.unsavedMeetings.filter((entry) => entry !== meeting),
    }));
  },
  clearMeetingAndRestoreVoice() {
    useRecordingStore.getState().setAudioMode("voice", "cleanup");
    set(idle);
  },
}));
