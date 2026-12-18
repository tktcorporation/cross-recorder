import { useEffect, useRef } from "react";
import { useMeetingStore } from "../../stores/meetingStore.js";
import { Button } from "../ui/button.js";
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
  live,
  shortcut,
}: {
  live: boolean;
  shortcut: string | null;
}) {
  const armed = useMeetingStore((s) => s.armed);
  const setArmed = useMeetingStore((s) => s.setArmed);
  const promote = useMeetingStore((s) => s.promoteToMeeting);

  if (live) {
    return (
      <button
        className="capture-promote inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm text-playback hover:bg-playback/10"
        aria-label="Switch to meeting"
        onClick={promote}
        title="Keep recording the same audio and start notes. No text will be inserted."
      >
        <ModeIcon meeting />
        Switch to meeting
        {shortcut && <kbd>{shortcut}</kbd>}
      </button>
    );
  }

  return (
    <div role="group" aria-label="Next recording" className="capture-modes">
      {[false, true].map((meeting) => (
        <button
          key={String(meeting)}
          aria-pressed={armed === meeting}
          onClick={() => setArmed(meeting)}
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
  const setDraft = useMeetingStore((s) => s.setDraft);
  const addNote = useMeetingStore((s) => s.addNote);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const notes = meeting?.notes;

  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [notes?.length]);

  if (!notes) return null;

  const submit = () => {
    if (!draft.trim()) return;
    addNote(draft);
    input.current?.focus();
  };

  return (
    <section aria-label="Meeting notes" className="w-full max-w-lg">
      <div className="mb-2 flex items-center justify-between">
        <label htmlFor="meeting-note" className="text-sm font-medium">
          Meeting notes
        </label>
        <span
          className="text-xs tabular-nums text-muted-foreground"
          role="status"
        >
          {notes.length
            ? `${notes.length} ${notes.length === 1 ? "note" : "notes"}`
            : ""}
        </span>
      </div>
      {notes.length > 0 && (
        <ol
          ref={list}
          tabIndex={0}
          aria-label="Notes so far"
          className="mb-3 max-h-24 space-y-2 overflow-y-auto border-b border-border pb-2"
        >
          {notes.map((note, index) => (
            <li
              key={index}
              className="flex items-baseline gap-3 text-xs leading-relaxed"
            >
              <span className="shrink-0 tabular-nums text-playback">
                {formatClock(note.atMs)}
              </span>
              <span className="min-w-0 select-text whitespace-pre-wrap wrap-break-word">
                {note.text}
              </span>
            </li>
          ))}
        </ol>
      )}
      <div className="flex items-center gap-2">
        <input
          ref={input}
          id="meeting-note"
          aria-label="Meeting note"
          className="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-sm placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          placeholder="Decision or next step…"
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
          size="sm"
          variant="secondary"
          disabled={!draft.trim()}
          onClick={submit}
        >
          Add note
        </Button>
      </div>
    </section>
  );
}
