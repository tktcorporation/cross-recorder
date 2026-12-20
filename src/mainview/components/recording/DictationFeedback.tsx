import { useEffect, useState } from "react";
import { SelectableText } from "../SelectableText.js";
import { rpc } from "../../rpc.js";
import { useDictationStore } from "../../stores/dictationStore.js";
import { Button } from "../ui/button.js";

const reasons: Record<string, string> = {
  "focus-changed": "The field or cursor changed.",
  "focus-busy": "The active app didn’t respond in time.",
  "focus-unavailable": "macOS couldn’t identify the active app or field.",
  "focus-access": "Couldn’t enable accessibility in the active app.",
  "bind-timeout": "Timed out checking the active text field.",
  "bind-failed": "Couldn’t verify the active text field.",
  expired: "The five-minute limit for automatic insertion passed. Paste the text manually.",
  permission: "Allow Accessibility access to insert text automatically.",
  unsupported: "This field or selection doesn’t support insertion.",
  "unsupported-focus": "macOS didn’t report an active input field.",
  "unsupported-role": "The active element was not reported as a text field.",
  "unsupported-enabled": "macOS didn’t confirm that the active field is enabled.",
  "unsupported-focused": "macOS didn’t confirm focus inside the active field.",
  "unsupported-protected": "Text is not inserted into protected fields.",
  "unsupported-write-access": "The focused field doesn’t allow direct text insertion.",
  "unsupported-caret": "Couldn’t verify a single text cursor. Copy and paste the text manually.",
  "unsupported-write": "The focused field rejected the insertion request.",
  failed: "Text may already be there. Check before pasting.",
  timeout: "Text may already be there. Check before pasting.",
  "unsafe-text": "Review the text before pasting.",
};

function CopyText({ text, label }: { text: string; label: string }) {
  const [feedback, setFeedback] = useState<"ready" | "copying" | "copied" | "failed">(
    "ready",
  );
  useEffect(() => {
    if (feedback !== "copied") return;
    const timer = setTimeout(() => setFeedback("ready"), 2500);
    return () => clearTimeout(timer);
  }, [feedback]);
  const copy = async () => {
    if (feedback === "copying") return;
    setFeedback("copying");
    try {
      const { success } = await rpc.request.copyDictationText({ text });
      setFeedback(success ? "copied" : "failed");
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
        disabled={feedback === "copying"}
        className="h-7 min-w-20 px-2 text-xs text-playback"
      >
        <span aria-live="polite">
          {feedback === "copied" ? "Copied" : feedback === "copying" ? "Copying…" : label}
        </span>
      </Button>
      {feedback === "failed" && (
        <span role="alert" className="order-last w-full text-xs text-amber-300">
          Select the text below and copy it manually.
        </span>
      )}
    </>
  );
}

type FeedbackProps = {
  onSettings: () => void;
  onOpenRecording?: (recordingId: string) => void;
  library?: boolean;
};

export function DictationFeedback({
  onSettings,
  onOpenRecording,
  library = false,
}: FeedbackProps) {
  const result = useDictationStore((s) => s.result);
  const dismiss = useDictationStore((s) => s.dismiss);
  if (!result || (library && result.status === "inserted")) return null;
  const { status, text, reason, raw } = result;
  const permission =
    /permission|accessibility|denied|not allowed|not authorized/i.test(
      reason ?? "",
    );
  const uncertain = reason === "failed" || reason === "timeout";
  const warn = uncertain || permission || reason === "unsafe-text";
  const copy = text ? <CopyText key={result.recordingId} text={text} label={library ? "Copy all" : "Copy text"} /> : null;

  return (
    <section
      aria-label="Dictation result"
      className={library
        ? "mb-6 rounded-xl border border-border bg-surface px-4 py-3"
        : "w-full py-2"}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 role="status" className="mr-auto text-sm font-medium">
          {status === "inserted"
            ? "Text inserted"
            : status === "copy"
            ? uncertain ? "Check field" : "Not inserted"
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
        <p className={`mt-1 text-xs leading-relaxed ${warn ? "text-amber-300" : "text-muted-foreground"}`}>
          {reasons[reason ?? ""] ?? "Paste the text manually."}
          {result.copiedToClipboard === true && " Copied to your clipboard."}
          {result.copiedToClipboard === false && " Automatic copy failed. Use the copy button."}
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
            : reason && reason !== "failed"
            ? reason
            : "Couldn’t transcribe your voice."}
        </p>
      )}
      {(permission || status === "error") && (
        <div className="mt-2 flex flex-wrap gap-2">
          {status === "error" && onOpenRecording && (
            <Button size="sm" variant="secondary" onClick={() => onOpenRecording(result.recordingId)}>
              Open recording
            </Button>
          )}
          {(permission ||
            (status === "error" &&
              reason !== "empty" &&
              reason !== "timeout")) && (
            <Button size="sm" variant="ghost" onClick={onSettings}>
              {permission ? "Permissions" : "Check settings"}
            </Button>
          )}
        </div>
      )}
      {text && (
        <div className="mt-2 border-t border-border">
          <SelectableText key={result.recordingId} text={text} label="Dictated text" />
        </div>
      )}
      {!library && raw && raw !== text && (
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1">Original transcript</summary>
          <SelectableText key={result.recordingId} text={raw} label="Original transcript" />
        </details>
      )}
    </section>
  );
}
