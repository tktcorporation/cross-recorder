import { useMemo, useState } from "react";
import { searchDetails } from "./search.js";
import { Highlights } from "./Highlights.js";
import { ChevronDownIcon, MicIcon, SpeakerIcon } from "../ui/icons.js";
import { cn } from "@/lib/utils.js";
import { formatDurationMs } from "@/lib/format.js";
import { ExpandedPlayer } from "./ExpandedPlayer.js";
import { CopyText } from "./CopyText.js";
import { hasPartialMic } from "../../stores/recordingStore.js";
import type { LibraryEntry } from "./library.js";

type Props = {
  entry: LibraryEntry;
  partialNoticeShown?: boolean;
  query: string;
  isExpanded: boolean;
  onToggleExpand: () => void;
};

export function RecordingCard({ entry, query, isExpanded, onToggleExpand, partialNoticeShown }: Props) {
  const { recording, title, time, copy, formatted, retry, unrecognized } = entry;
  const search = useMemo(() => searchDetails(entry, query), [entry, query]);
  const [jumpQuery, setJumpQuery] = useState<string | null>(null);
  const moment = search.note && formatDurationMs(search.note.atMs);
  const { meeting, transcription, tracks } = recording;
  const partial = hasPartialMic(recording);
  const interrupted = recording.incompleteAudio && !meeting && tracks?.length === 1 && tracks[0]?.trackKind === "mic";
  const systemOnly = tracks?.length === 1 && tracks[0]?.trackKind === "system";

  const showFullText = isExpanded && Boolean(formatted || meeting?.notes.length || entry.transcripts.length);
  const typeLabel = meeting ? "Meeting" : formatted ? "Dictation" : systemOnly ? "System audio" : "Recording";

  return (
    <div
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_2.75rem] items-center rounded-xl px-2 transition-colors sm:px-3",
        isExpanded ? "surface-panel ring-1 ring-border" : "hover:bg-secondary/60",
      )}
    >
      <button
        type="button"
        className={cn(
          "flex min-w-0 items-center gap-3 rounded-lg py-3 text-left focus-visible:outline-2 focus-visible:outline-ring sm:gap-4",
          isExpanded && "col-span-2",
        )}
        onClick={() => {
          setJumpQuery(null);
          onToggleExpand();
        }}
        aria-expanded={isExpanded}
        title={typeLabel}
      >
        {!showFullText && <span className="sr-only">{typeLabel}</span>}
        {meeting ? (
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            className="size-5 shrink-0 text-playback"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          >
            <rect x="4" y="4" width="16" height="17" rx="3" />
            <path d="M8 2v4m8-4v4M8 11h8m-8 4h5" />
          </svg>
        ) : formatted ? (
          <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="size-5 shrink-0 text-recording">
            <path d="M8 17H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-5l-5 4z" />
            <path d="M8 9v3m4-5v7m4-5v3" />
          </svg>
        ) : systemOnly ? (
          <SpeakerIcon className="size-5 shrink-0 text-muted-foreground" />
        ) : (
          <MicIcon className="size-5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1">
          <span className={showFullText ? "sr-only" : "block truncate text-sm font-medium"} title={title}>
            {title}
          </span>
          <span className={cn("flex flex-wrap items-center gap-x-2 text-xs tabular-nums text-muted-foreground", !showFullText && "mt-1")}>
            {showFullText && <span className="text-sm font-medium text-foreground">{typeLabel}</span>}
            <span>{time}</span>
            <span>·</span>
            <span>{formatDurationMs(recording.durationMs)}</span>
            {(partial || interrupted) && !partialNoticeShown && (
              <span className="text-warning">{interrupted ? "Incomplete audio" : "Partial transcript"}</span>
            )}
            {isExpanded && unrecognized && (
              <span className="wrap-anywhere">{unrecognized.length === 1 ? "Gap" : "Gaps"} {unrecognized.join(", ")}</span>
            )}
            {!isExpanded && transcription?.status === "transcribing" && <span>Transcribing…</span>}
            {!isExpanded && transcription?.status === "error" && (
              <span className="text-destructive">{partial ? "Retry failed" : "Transcription failed"}</span>
            )}
          </span>
        </span>
        <ChevronDownIcon
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            isExpanded && "rotate-180",
          )}
        />
      </button>
      {formatted && !isExpanded && (
        <CopyText compact dictation label={retry ? "Copy latest transcript" : "Copy formatted"} text={retry ?? formatted} />
      )}
      {!formatted && !isExpanded && copy && (
        <CopyText compact label={meeting ? "Copy minutes" : "Copy transcript"} text={copy} />
      )}
      {(!isExpanded || (!formatted && search.transcript)) && search.snippet && (
        <div className="col-span-2 -mt-1 flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 pb-4 pl-8 text-[13px] leading-5 text-muted-foreground sm:pl-9">
          {moment ? (
            <button
              type="button"
              className="rounded-md bg-playback/10 px-2 py-1 text-xs font-medium tabular-nums text-playback hover:bg-playback/20 focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => {
                setJumpQuery(query);
                onToggleExpand();
              }}
            >
              Open at {moment}
            </button>
          ) : search.formatted ? (
            <span className="text-xs">Formatted</span>
          ) : search.transcript ? (
            <span className="text-xs">{formatted ? "Latest transcript" : "Transcript"}</span>
          ) : null}
          <span className="min-w-0 flex-[1_1_10rem] wrap-anywhere">
            <Highlights parts={search.snippet} />
          </span>
        </div>
      )}
      {isExpanded && (
        <div className="col-span-2 min-w-0 px-1 pb-3 sm:px-2">
          <ExpandedPlayer
            entry={entry}
            search={search}
            initialJump={jumpQuery === query}
            onJumpHandled={() => setJumpQuery(null)}
          />
        </div>
      )}
    </div>
  );
}
