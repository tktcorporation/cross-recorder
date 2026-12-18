import { useMemo } from "react";
import { formatMeetingMinutes, meetingPosition } from "@shared/meetingMinutes.js";
import { transcriptTexts } from "@shared/transcripts.js";
import type { RecordingMetadata } from "@shared/types.js";
import { formatDurationMs } from "@/lib/format.js";
import { CopyText } from "./CopyText.js";

type Props = {
  recording: RecordingMetadata;
  duration: number;
  seek: (progress: number) => void;
  preview: boolean;
};

export function MeetingMinutes({ recording, duration, seek, preview }: Props) {
  const { meeting } = recording;
  const minutes = useMemo(() => formatMeetingMinutes(recording), [recording]);
  if (!meeting) return null;
  const hasTranscript = Object.values(transcriptTexts(recording)).some((text) => text !== undefined);

  const jump = (atMs: number) => {
    const position = meetingPosition(atMs, duration);
    const time = formatDurationMs(atMs);
    return (
      <button
        type="button"
        aria-label={`Jump to ${time}`}
        disabled={position === null}
        onClick={() => { if (position !== null) seek(position); }}
        className="rounded px-1 py-0.5 font-mono text-xs tabular-nums text-playback hover:bg-playback/10 focus-visible:outline focus-visible:outline-1 disabled:text-muted-foreground"
      >
        {time}
      </button>
    );
  };

  return (
    <section aria-label="Meeting notes" className="border-t border-border/60 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h4 className="text-xs font-semibold">Meeting notes</h4>
        <CopyText label="Copy minutes" text={minutes} />
      </div>
      <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
        Meeting mode from {jump(meeting.startedAtMs)}
      </div>
      {meeting.notes.length > 0 ? (
        <ol className="mt-2 max-h-52 space-y-2 overflow-y-auto border-l border-playback/30 pl-1">
          {meeting.notes.map((note, index) => (
            <li key={index} className="flex items-start gap-2">
              {jump(note.atMs)}
              <p className="min-w-0 select-text whitespace-pre-wrap pt-0.5 text-xs leading-relaxed [overflow-wrap:anywhere]">
                {note.text}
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
