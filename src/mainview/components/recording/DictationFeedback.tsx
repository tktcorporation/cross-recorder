import { useState } from "react";
import { useDictationStore } from "../../stores/dictationStore.js";
import { Button } from "../ui/button.js";

const reasons: Record<string, string> = {
  "focus-changed":
    "The active field changed. Paste the text where you want it.",
  permission:
    "Allow accessibility access for text insertion, or paste manually.",
  unsupported: "This field doesn’t support automatic insertion.",
  failed: "Couldn’t confirm insertion. Check the field before pasting.",
  timeout: "The app didn’t respond. Check the field before pasting.",
  "unsafe-text": "Review the text before pasting.",
};

function CopyText({ text, compact }: { text: string; compact: boolean }) {
  const [feedback, setFeedback] = useState<"ready" | "copied" | "failed">(
    "ready",
  );
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("copied");
    } catch {
      setFeedback("failed");
    }
  };
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        onClick={copy}
        className="h-7 px-2 text-xs text-playback"
      >
        <span aria-live="polite">
          {feedback === "copied"
            ? "Copied"
            : feedback === "failed" && compact
            ? "Expand to copy"
            : "Copy text"}
        </span>
      </Button>
      {!compact && feedback === "failed" && (
        <span role="alert" className="w-full text-xs text-amber-300">
          Select the text below and copy it manually.
        </span>
      )}
    </>
  );
}

export function DictationFeedback({ compact = false }: { compact?: boolean }) {
  const result = useDictationStore((s) => s.result);
  const dismiss = useDictationStore((s) => s.dismiss);
  if (!result) return null;
  const { status, text, reason } = result;
  const copy = text ? (
    <CopyText key={result.recordingId} text={text} compact={compact} />
  ) : null;

  if (compact) return copy;

  return (
    <section
      aria-label="Dictation result"
      className="w-full rounded-xl border border-border bg-card px-4 py-3 shadow-card"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 role="status" className="mr-auto text-sm font-medium">
          {status === "inserted"
            ? "Text inserted"
            : status === "copy"
            ? "Ready to paste"
            : "Dictation failed"}
        </h3>
        {copy}
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          onClick={dismiss}
        >
          Dismiss
        </Button>
      </div>
      {status === "copy" && (
        <p className="mt-1 text-xs leading-relaxed text-amber-300">
          {reasons[reason ?? ""] ??
            "Automatic insertion unavailable. Copy the text to paste it manually."}
        </p>
      )}
      {status === "error" && (
        <p
          role="alert"
          className="mt-1 wrap-break-word text-xs leading-relaxed text-destructive"
        >
          {reason === "empty"
            ? "No speech detected. Check your microphone and try again."
            : reason === "timeout"
            ? "Transcription timed out. Check the saved recording for a transcript."
            : `${
                reason && reason !== "failed"
                  ? reason
                  : "Couldn’t transcribe your voice."
              } Check Library → Settings, then retry transcription from the saved recording.`}
        </p>
      )}
      {text && (
        <p
          tabIndex={0}
          className="mt-2 max-h-28 select-text overflow-y-auto whitespace-pre-wrap wrap-break-word border-t border-border pt-2 text-sm leading-relaxed"
        >
          {text}
        </p>
      )}
    </section>
  );
}
