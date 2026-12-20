import type { TrackKind } from "@shared/types.js";
import { useEffect, useRef } from "react";
import { useMeetingStore } from "../../stores/meetingStore.js";
import { CopyText } from "../library/CopyText.js";
import { Button } from "../ui/button.js";
import { ArrowRightIcon } from "../ui/icons.js";
import { formatClock } from "@/lib/format.js";

function ModeIcon({ meeting }: { meeting: boolean }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden
    >
      {meeting ? (
        <>
          <circle cx="9" cy="8" r="3.5" />
          <path d="M2 20c0-4 2.5-6 7-6s7 2 7 6M16 5a3.5 3.5 0 0 1 0 6.5M18 14q4 1 4 6" />
        </>
      ) : (
        <path d="M3 10v4m4.5-8v12M12 3v18m4.5-13v8M21 10v4" />
      )}
    </svg>
  );
}

export function MeetingMode({
  tracks,
  shortcut,
}: {
  tracks: readonly TrackKind[] | null;
  shortcut: string | null;
}) {
  const armed = useMeetingStore((s) => s.armed);
  const selectNextRecordingMode = useMeetingStore((s) => s.selectNextRecordingMode);
  const continueRecordingAsMeeting = useMeetingStore((s) => s.continueRecordingAsMeeting);

  if (tracks) {
    return (
      <div className="flex flex-col items-center">
        <button
          className="capture-promote inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm text-playback hover:bg-playback/10"
          aria-label="Switch to meeting"
          aria-describedby="meeting-carry-over"
          onClick={continueRecordingAsMeeting}
          title="Keep recording the same audio and start notes. No text will be inserted."
        >
          <ModeIcon meeting />
          Switch to meeting
          {shortcut && <kbd>{shortcut}</kbd>}
        </button>
        <p
          id="meeting-carry-over"
          className="text-center text-xs text-muted-foreground"
        >
          {!tracks.includes("system")
            ? "Keeps mic only"
            : !tracks.includes("mic")
            ? "Keeps system audio only"
            : "Keeps mic and system audio"}
          <span className="sr-only">. No text will be inserted.</span>
        </p>
      </div>
    );
  }

  return (
    <div role="group" aria-label="Next recording" className="capture-modes">
      {[false, true].map((meeting) => (
        <button
          key={String(meeting)}
          aria-pressed={armed === meeting}
          onClick={() => selectNextRecordingMode(meeting ? "meeting" : "voice")}
        >
          <ModeIcon meeting={meeting} />
          {meeting ? "Meeting" : "Voice"}
        </button>
      ))}
    </div>
  );
}

export function MeetingNotesEditor() {
  const meeting = useMeetingStore((s) => s.meeting);
  const draft = useMeetingStore((s) => s.draft);
  const draftAtMs = useMeetingStore((s) => s.draftAtMs);
  const setDraft = useMeetingStore((s) => s.setDraft);
  const mark = useMeetingStore((s) => s.mark);
  const addNote = useMeetingStore((s) => s.addNote);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const notes = meeting?.notes;

  const previousNotes = useRef(notes);
  useEffect(() => {
    const container = list.current;
    const previous = previousNotes.current;
    previousNotes.current = notes;
    if (!container || !notes) return;
    // An earlier draft can land above several bookmarks. Scroll only the
    // list, keeping the recording controls and input in place.
    const index = notes.findIndex((note, i) => note !== previous?.[i]);
    const added = container.children.item(index);
    if (added && index < notes.length - 1) {
      container.scrollTop += added.getBoundingClientRect().top - container.getBoundingClientRect().top;
    } else {
      container.scrollTop = container.scrollHeight;
    }
  }, [notes]);

  if (!notes) return null;

  const occurrences = new Map<number, number>();
  const submit = () => {
    if (!draft.trim()) return;
    addNote(draft);
    input.current?.focus();
  };

  return (
    <section aria-label="Meeting notes" className="w-full max-w-lg">
      <div className="mb-2 flex items-center gap-2">
        <label htmlFor="meeting-note" className="text-sm font-medium">
          Notes
        </label>
        {draftAtMs !== null && (
          <span id="meeting-note-time" className="text-xs tabular-nums text-muted-foreground">
            <span className="sr-only">Note time </span>
            {formatClock(draftAtMs).replace(/^00:/, "")}
          </span>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto h-8 gap-1.5 px-2 text-xs text-playback"
          onClick={mark}
          title="Bookmark the current time"
        >
          <svg
            width="14"
            height="14"
            aria-hidden
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          >
            <path d="M3.5 2h9v12L8 11l-4.5 3Z" />
          </svg>
          Add bookmark
        </Button>
      </div>
      {notes.length > 0 && (
        <ol
          ref={list}
          tabIndex={0}
          aria-label="Notes so far"
          aria-live="polite"
          aria-relevant="additions"
          className="mb-3 max-h-20 space-y-2 overflow-y-auto border-b border-border pb-2"
        >
          {notes.map((note) => {
            const order = occurrences.get(note.atMs) ?? 0;
            occurrences.set(note.atMs, order + 1);
            return (
              <li
                key={`${note.atMs}-${order}`}
                className="flex items-baseline gap-3 text-xs leading-relaxed"
              >
                <span className="shrink-0 tabular-nums text-playback">
                  {formatClock(note.atMs).replace(/^00:/, "")}
                </span>
                <span className="min-w-0 select-text whitespace-pre-wrap wrap-break-word">
                  {note.text}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex items-center gap-2">
        <input
          ref={input}
          id="meeting-note"
          aria-label="Meeting note"
          aria-describedby={draftAtMs === null ? undefined : "meeting-note-time"}
          className="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-sm placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          placeholder="Press Enter to save"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229
            )
              return;
            event.preventDefault();
            submit();
          }}
        />
        <Button
          size="icon"
          variant="secondary"
          aria-label="Add note"
          title="Add note (Enter)"
          disabled={!draft.trim()}
          onClick={submit}
        >
          <ArrowRightIcon className="size-4" />
        </Button>
      </div>
    </section>
  );
}

export function MeetingNotesRecovery() {
  const meetings = useMeetingStore((state) => state.unsavedMeetings);
  const dismiss = useMeetingStore((state) => state.dismissUnsavedMeeting);
  if (!meetings.length) return null;

  return (
    <section aria-label="Unsaved meeting notes" className="w-full max-w-lg space-y-2">
      <p role="alert" className="text-sm text-amber-300">
        Meeting notes weren’t saved. Copy them before closing the app.
      </p>
      <div className="max-h-48 divide-y divide-border overflow-y-auto">
        {meetings.map((meeting, index) => {
          const text = meeting.notes.map(({ atMs, text }) => `[${formatClock(atMs)}] ${text}`).join("\n");
          return (
            <div key={index} className="py-1">
              <p tabIndex={0} className="max-h-20 select-text overflow-y-auto whitespace-pre-wrap wrap-anywhere text-sm">
                {text}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <CopyText label="Copy notes" text={text} />
                <Button size="sm" variant="ghost" onClick={() => dismiss(meeting)}>
                  Dismiss
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
