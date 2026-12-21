import { MicIcon } from "../ui/icons.js";
import type { SessionState } from "../../audio/types.js";

const labels = {
  idle: "Start recording",
  error: "Retry recording",
  recording: "Stop recording",
  degraded: "Stop recording",
  acquiring: "Cancel",
  cancelling: "Cancelling…",
  stopping: "Saving…",
} satisfies Record<SessionState["type"], string>;

type RecordButtonProps = {
  phase: SessionState["type"];
  disabled: boolean;
  meetingReady: boolean;
  localRecording: boolean;
  onClick: () => void;
};

export function RecordButton({
  phase,
  disabled,
  meetingReady,
  localRecording,
  onClick,
}: RecordButtonProps) {
  const idle = phase === "idle" || phase === "error";
  const busy = phase === "stopping" || phase === "cancelling";
  const label = meetingReady ? "Start meeting" : labels[phase];

  return (
    <button
      className="capture-button"
      data-phase={phase}
      aria-label={label}
      title={disabled ? label : `${localRecording ? "Record locally" : label} (Space)`}
      aria-keyshortcuts="Space"
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.repeat && event.key === "Enter") event.preventDefault();
        if (
          event.code === "Space" &&
          (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
        )
          event.preventDefault();
      }}
      disabled={disabled}
    >
      {idle ? (
        <MicIcon className="size-8" />
      ) : busy ? (
        <span className="size-[46%] animate-spin rounded-full border-2 border-current border-t-transparent" />
      ) : phase === "acquiring" ? (
        <svg
          width="24"
          height="24"
          aria-hidden
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <path d="M5 5l14 14M5 19 19 5" />
        </svg>
      ) : (
        <span className="size-[46%] rounded-[5px] bg-current" />
      )}
    </button>
  );
}
