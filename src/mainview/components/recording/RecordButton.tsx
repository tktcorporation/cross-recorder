import { cn } from "@/lib/utils.js";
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
  compact?: boolean;
  meetingReady?: boolean;
  onClick: () => void;
};

export function RecordButton({
  phase,
  disabled,
  compact,
  meetingReady,
  onClick,
}: RecordButtonProps) {
  const isIdle = phase === "idle" || phase === "error";
  const busy = phase === "stopping" || phase === "cancelling";

  return (
    <button
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.repeat && event.key === "Enter") event.preventDefault();
      }}
      disabled={disabled}
      aria-keyshortcuts="Space"
      className={cn(
        "relative z-10 flex items-center justify-center rounded-full font-semibold transition-[transform,background-color] duration-150",
        compact ? "h-9 w-36 gap-2 text-xs" : "h-14 min-w-56 gap-3 px-5 text-sm",
        "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background",
        "enabled:hover:-translate-y-px enabled:active:translate-y-0 enabled:active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60",
        isIdle
          ? "bg-recording text-recording-foreground shadow-[0_6px_24px_-10px_hsl(var(--recording)/0.55)] enabled:hover:bg-recording/90"
          : "border border-border bg-elevated text-foreground enabled:hover:bg-muted",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "transition-all",
          compact ? "h-3 w-3" : "h-4 w-4",
          isIdle && "rounded-full bg-current",
          !busy && !isIdle && "rounded-[4px] bg-recording",
          busy &&
            "animate-spin rounded-full border-2 border-muted-foreground border-t-transparent",
        )}
      />
      {meetingReady ? "Start meeting" : labels[phase]}
      {!disabled && !compact && (
        <kbd
          aria-hidden
          className="rounded-md border border-current bg-black/10 px-1.5 py-0.5 font-sans text-[11px] font-medium"
        >
          Space
        </kbd>
      )}
    </button>
  );
}
