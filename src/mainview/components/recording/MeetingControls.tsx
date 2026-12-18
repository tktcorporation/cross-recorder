import { useEffect, useRef } from "react";
import { useMeetingStore } from "../../stores/meetingStore.js";
import { Button } from "../ui/button.js";
import { formatClock } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";

export function MeetingMode({
  compact,
  live,
}: {
  compact: boolean;
  live: boolean;
}) {
  const armed = useMeetingStore((s) => s.armed);
  const setArmed = useMeetingStore((s) => s.setArmed);
  const promote = useMeetingStore((s) => s.promoteToMeeting);

  if (live) {
    return (
      <Button
        size="sm"
        variant="outline"
        className={cn(
          "rounded-full border-playback/25 bg-playback/5 text-playback hover:bg-playback/15 hover:text-playback",
          compact ? "h-7 px-2 text-[11px]" : "px-4 text-xs",
        )}
        onClick={promote}
        title="Keep recording the same audio and start meeting notes. No text will be inserted."
      >
        Switch to meeting
      </Button>
    );
  }

  if (compact) {
    return (
      <Button
        size="sm"
        variant="secondary"
        className="h-7 rounded-full px-3 text-xs"
        onClick={() => setArmed(!armed)}
        title={
          armed
            ? "Return to normal recording"
            : "Use meeting mode for the next recording"
        }
      >
        {armed ? "Recorder" : "Meeting"}
      </Button>
    );
  }

  return (
    <div
      role="group"
      aria-label="Next recording"
      className="flex rounded-full border border-border bg-surface p-1"
    >
      {[false, true].map((meeting) => (
        <button
          key={String(meeting)}
          aria-pressed={armed === meeting}
          className={cn(
            "h-8 min-w-24 rounded-full px-4 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
            armed === meeting
              ? "bg-elevated text-foreground shadow-card"
              : "text-muted-foreground hover:text-foreground",
          )}
          onClick={() => setArmed(meeting)}
        >
          {meeting ? "Meeting" : "Recorder"}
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
    <section
      aria-label="Meeting notes"
      className="w-full rounded-xl border border-border bg-card px-4 py-3 shadow-card"
    >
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
            : "Time-stamped"}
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
