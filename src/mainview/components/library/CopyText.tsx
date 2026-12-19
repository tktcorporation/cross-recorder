import { useEffect, useState } from "react";
import { rpc } from "../../rpc.js";
import { Button } from "../ui/button.js";

type Props = { label: string; text: string | (() => string); compact?: boolean; dictation?: boolean };

export function CopyText({ label, text, compact, dictation }: Props) {
  const [feedback, setFeedback] = useState<{
    source: Props["text"];
    status: "copied" | "failed";
  } | null>(null);
  const copyStatus = feedback?.source === text ? feedback.status : "idle";
  const read = () => (typeof text === "string" ? text : text());

  useEffect(() => {
    if (feedback?.status !== "copied") return;
    const timeout = setTimeout(() => setFeedback(null), 3000);
    return () => clearTimeout(timeout);
  }, [feedback]);

  const copy = async () => {
    try {
      if (dictation) {
        const { success } = await rpc.request.copyDictationText({ text: read() });
        if (!success) {
          setFeedback({ source: text, status: "failed" });
          return;
        }
      } else {
        await navigator.clipboard.writeText(read());
      }
      setFeedback({ source: text, status: "copied" });
    } catch {
      setFeedback({ source: text, status: "failed" });
    }
  };

  return (
    <>
      <Button
        variant="ghost"
        size={compact ? "icon" : "sm"}
        title={label}
        className={compact
          ? "ml-2 hover:text-foreground sm:w-[8.5rem] sm:justify-start sm:px-2 sm:text-xs"
          : "h-7 px-2 text-playback"}
        onClick={copy}
      >
        {compact && (
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            className="size-4"
          >
            {copyStatus === "copied" ? (
              <path className="text-playback" d="m4 12 5 5 11-11" />
            ) : (
              <>
                <rect x="8" y="8" width="13" height="13" rx="3" />
                <path d="M4 15a3 3 0 0 1-1-2V6a3 3 0 0 1 3-3h7a3 3 0 0 1 2 1" />
              </>
            )}
          </svg>
        )}
        <span className={compact ? "sr-only sm:not-sr-only" : undefined} aria-live="polite">
          {copyStatus === "copied" ? "Copied" : label}
        </span>
      </Button>
      {copyStatus === "failed" && (
        <label className="col-span-2 w-full pb-3 text-xs text-muted-foreground">
          <span role="alert">Clipboard unavailable. Select and copy the text below.</span>
          <textarea
            readOnly
            value={read()}
            onFocus={(event) => event.currentTarget.select()}
            className="mt-1 block w-full rounded border border-border bg-background p-2 text-foreground"
          />
        </label>
      )}
    </>
  );
}
