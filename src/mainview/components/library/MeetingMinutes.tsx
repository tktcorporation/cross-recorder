import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatMeetingMinutes, meetingPosition } from "@shared/meetingMinutes.js";
import { transcriptTexts } from "@shared/transcripts.js";
import type { RecordingMetadata } from "@shared/types.js";
import { formatDurationMs } from "@/lib/format.js";
import { CopyText } from "./CopyText.js";
import { Highlights } from "./Highlights.js";
import { highlight, takeSeek, type SearchDetails } from "./search.js";
import { Button } from "../ui/button.js";

type Props = {
  recording: RecordingMetadata;
  duration: number;
  seek: (progress: number) => void;
  preview: boolean;
  search: SearchDetails;
  initialJump: boolean;
  onJumpHandled: () => void;
};

export function MeetingMinutes({
  recording,
  duration,
  seek,
  preview,
  search,
  initialJump,
  onJumpHandled,
}: Props) {
  const { meeting } = recording;
  const minutes = useMemo(() => formatMeetingMinutes(recording), [recording]);
  const { moments, terms } = search;
  const [selected, setSelected] = useState(initialJump ? moments[0] : undefined);
  const pending = useRef(initialJump ? search.note?.atMs ?? null : null);
  const active = useRef<HTMLLIElement>(null);
  const hits = useMemo(
    () =>
      new Map(moments.map((index) => [index, highlight(meeting?.notes[index]?.text ?? "", terms)])),
    [moments, terms, meeting],
  );

  useLayoutEffect(() => {
    if (initialJump) {
      onJumpHandled();
      const section = active.current?.closest("section");
      section?.focus({ preventScroll: true });
      section?.scrollIntoView({ block: "nearest" });
    }
  }, [initialJump, onJumpHandled]);

  useLayoutEffect(() => {
    const progress = takeSeek(pending, duration);
    if (progress !== null) seek(progress);
  }, [duration, seek]);

  useLayoutEffect(() => {
    const row = active.current;
    if (!row || !row.parentElement) return;
    const list = row.parentElement;
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 4;
  }, [selected]);

  if (!meeting) return null;
  const hasTranscript = Object.values(transcriptTexts(recording)).some(
    (text) => text !== undefined,
  );
  const current = selected === undefined ? -1 : moments.indexOf(selected);
  function choose(atMs: number, index?: number) {
    setSelected(index);
    pending.current = atMs;
    const progress = takeSeek(pending, duration);
    if (progress !== null) seek(progress);
  }

  const jump = (atMs: number, index?: number) => {
    const position = meetingPosition(atMs, duration);
    const time = formatDurationMs(atMs);
    return (
      <button
        type="button"
        aria-label={`Jump to ${time}`}
        disabled={position === null}
        onClick={() => choose(atMs, index)}
        className="rounded px-1 py-0.5 font-mono text-xs tabular-nums text-playback hover:bg-playback/10 focus-visible:outline focus-visible:outline-1 disabled:text-muted-foreground"
      >
        {time}
      </button>
    );
  };

  const navigate = (direction: number) => {
    const index = moments[(current + direction + moments.length) % moments.length];
    const note = index === undefined ? undefined : meeting.notes[index];
    if (note) choose(note.atMs, index);
  };

  return (
    <section
      aria-label="Meeting notes"
      tabIndex={-1}
      className="border-t border-border/60 pt-2 outline-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h4 className="text-xs font-semibold">Meeting notes</h4>
        <CopyText label="Copy minutes" text={minutes} />
      </div>
      {meeting.startedAtMs > 0 && (
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          Meeting mode from {jump(meeting.startedAtMs)}
        </div>
      )}
      {moments.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1 text-xs tabular-nums text-muted-foreground">
          <span role="status" className="mr-auto">
            {current < 0
              ? `${moments.length} matching ${moments.length === 1 ? "note" : "notes"}`
              : `Match ${current + 1} of ${moments.length}`}
          </span>
          {current >= 0 && moments.length > 1 && (
            <Button
              size="sm"
              variant="ghost"
              className="px-2"
              aria-label="Previous match"
              onClick={() => navigate(-1)}
            >
              Previous
            </Button>
          )}
          {(current < 0 || moments.length > 1) && (
            <Button
              size="sm"
              variant="ghost"
              className="px-2 text-playback"
              aria-label={current < 0 ? "First match" : "Next match"}
              onClick={() => navigate(1)}
            >
              {current < 0 ? "First match" : "Next"}
            </Button>
          )}
        </div>
      )}
      {meeting.notes.length > 0 ? (
        <ol className="mt-2 max-h-52 space-y-2 overflow-y-auto border-l border-playback/30 pl-1">
          {meeting.notes.map((note, index) => (
            <li
              key={index}
              ref={selected === index ? active : undefined}
              aria-current={selected === index || undefined}
              className="flex items-start gap-2 rounded-md py-1 aria-[current=true]:bg-playback/10 aria-[current=true]:ring-1 aria-[current=true]:ring-inset aria-[current=true]:ring-playback/40"
            >
              {jump(note.atMs, index)}
              <p className="min-w-0 select-text whitespace-pre-wrap pt-0.5 text-xs leading-relaxed [overflow-wrap:anywhere]">
                {hits.has(index) ? <Highlights parts={hits.get(index) ?? []} /> : note.text}
              </p>
            </li>
          ))}
        </ol>
      ) : (
        <p className="my-1 text-xs text-muted-foreground">No notes taken.</p>
      )}
      {!hasTranscript && recording.transcription?.status !== "transcribing" && (
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          {preview
            ? "Transcription is available in the desktop app."
            : "Transcribe a source below to add its transcript to the minutes."}
        </p>
      )}
    </section>
  );
}
