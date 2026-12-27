import { SAVED_DICTATION_MESSAGE } from "@shared/floating.js";
import { SelectableText } from "../SelectableText.js";
import { rpc } from "../../rpc.js";
import { type DictationFeedbackResult, isPartialDictation, PARTIAL_DICTATION_MESSAGE, useDictationStore } from "../../stores/dictationStore.js";
import { Button } from "../ui/button.js";

const reasons: Record<string, string> = {
  "pasteboard-changed": "The clipboard changed before pasting.",
  "pasteboard-unavailable": "Couldn’t use the clipboard safely.",
  "focus-changed": "The field or cursor changed.",
  "focus-busy": "The active app didn’t respond in time.",
  "focus-window-busy": "Timed out identifying the active window.",
  "focus-app-busy": "The app didn’t report the active field in time.",
  "focus-unavailable": "macOS couldn’t identify the active app or field.",
  "focus-access": "Couldn’t enable accessibility in the active app.",
  "bind-timeout": "Timed out checking the active text field.",
  "bind-failed": "Couldn’t verify the active text field.",
  expired: "The five-minute limit for automatic insertion passed.",
  permission: "Allow Accessibility access to insert text automatically.",
  unsupported: "This field or selection doesn’t support insertion.",
  "unsupported-focus": "macOS didn’t report an active input field.",
  "unsupported-role": "The active element was not reported as a text field.",
  "unsupported-enabled": "macOS didn’t confirm that the active field is enabled.",
  "unsupported-focused": "macOS didn’t confirm focus inside the active field.",
  "unsupported-protected": "Text is not inserted into protected fields.",
  "protection-unknown": "Couldn’t verify whether this field is protected.",
  "unsupported-write-access": "The focused field doesn’t allow direct text insertion.",
  "unsupported-caret": "Couldn’t verify a single text cursor.",
  "unsupported-write": "The focused field rejected the insertion request.",
  failed: "Text may already be there. Check before pasting.",
  timeout: "Text may already be there. Check before pasting.",
  "unsafe-text": "Review the text before pasting.",
};

function ResultHeader({ result, label }: { result: DictationFeedbackResult; label: string }) {
  const dismiss = useDictationStore((s) => s.dismiss);
  const { status, text, reason, copiedToClipboard } = result;
  const partial = isPartialDictation(result);
  const feedback = useDictationStore((s) => s.manualCopy);
  const copyResult = useDictationStore((s) => s.copyResult);
  const copying = feedback === "pending";
  const copied = feedback === "copied" || (!feedback && copiedToClipboard === true);
  const uncertain = reason === "failed" || reason === "timeout";
  const copyStatus = copying ? "Copying…"
    : status === "paste-sent" && !feedback ? null
    : copied ? "Copied"
    : feedback === "failed" || copiedToClipboard === false ? "Copy failed"
    : null;
  const heading = status === "library-saved" ? SAVED_DICTATION_MESSAGE : partial ? PARTIAL_DICTATION_MESSAGE : status === "copy"
    ? copyStatus ?? (uncertain ? "Check field" : "Not inserted")
    : [status === "inserted" ? "Text inserted" : status === "paste-sent" ? "Paste sent" : "Dictation failed", copyStatus]
        .filter(Boolean).join(" · ");

  // A sent paste is not confirmed insertion. Keep that distinction visible.
  const inserted = status === "inserted" && !copyStatus;
  const compact = copied || inserted || (status === "paste-sent" && !feedback);

  return (
    <div className="flex flex-wrap items-center gap-1">
      <h3 className="mr-auto text-sm font-medium">
        {inserted && (
          <span title={heading} aria-hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="size-4 text-playback">
              <path d="m4 12 5 5 11-11" />
            </svg>
          </span>
        )}
        <span className={inserted ? "sr-only" : partial ? "text-amber-300" : undefined} role="status">{heading}</span>
      </h3>
      {!partial && text && (
        <Button
          variant={compact ? "ghost" : "secondary"}
          size={compact ? "icon" : "sm"}
          title={label}
          aria-label={label}
          onClick={() => void copyResult(result, rpc.request)}
          aria-disabled={copying}
          className={compact ? "size-8" : "h-8 px-2 text-xs text-playback"}
        >
          {compact ? (
            <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" className="size-4">
              <rect x="8" y="8" width="13" height="13" rx="3" />
              <path d="M4 15a3 3 0 0 1-1-2V6a3 3 0 0 1 3-3h7a3 3 0 0 1 2 1" />
            </svg>
          ) : label}
        </Button>
      )}
      <Button size="icon" variant="ghost" className="size-8" onClick={dismiss} title="Dismiss" aria-label="Dismiss">
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" className="size-4">
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      </Button>
      {feedback === "failed" && (
        <span role="alert" className="w-full text-xs text-amber-300">
          Select the text below and copy it manually.
        </span>
      )}
    </div>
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
  if (!result || (library && (result.status === "inserted" || result.status === "paste-sent"))) return null;
  const { status, text, reason, raw } = result;
  const partial = isPartialDictation(result);
  const canOpen = status === "error" || status === "library-saved";
  const permission =
    /permission|accessibility|denied|not allowed|not authorized/i.test(
      reason ?? "",
    );
  const uncertain = reason === "failed" || reason === "timeout";
  const warn = uncertain || permission || reason === "unsafe-text";

  return (
    <section
      aria-label="Dictation result"
      className={library
        ? "mb-6 rounded-xl border border-border bg-surface px-4 py-3"
        : "w-full"}
    >
      <ResultHeader key={result.recordingId} result={result} label={library ? "Copy all" : "Copy text"} />
      {status === "copy" && reason && reasons[reason] && (
        <p className={`mt-1 text-xs leading-relaxed ${warn ? "text-amber-300" : "text-muted-foreground"}`}>
          {reasons[reason]}
        </p>
      )}
      {status === "error" && !partial && (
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
      {(permission || canOpen) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {canOpen && onOpenRecording && (
            <Button size="sm" variant="secondary" onClick={() => {
              const current = useDictationStore.getState();
              if (current.result === result && (status === "library-saved" || reason === "timeout")) current.dismiss();
              onOpenRecording(result.recordingId);
            }}>
              Open recording
            </Button>
          )}
          {(permission ||
            (status === "error" &&
              !partial &&
              reason !== "empty" &&
              reason !== "timeout")) && (
            <Button size="sm" variant="ghost" onClick={onSettings}>
              {permission ? "Permissions" : "Check settings"}
            </Button>
          )}
        </div>
      )}
      {!partial && text && (
        <div className="border-t border-border">
          <SelectableText key={result.recordingId} text={text} label="Dictated text" />
        </div>
      )}
      {!partial && !library && raw && raw !== text && (
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1">Original transcript</summary>
          <SelectableText key={result.recordingId} text={raw} label="Original transcript" />
        </details>
      )}
    </section>
  );
}
