import { useEffect, useId, useRef, useState } from "react";
import { normalizePreferences } from "@shared/dictationPreferences.js";
import { loadPreferences, saveCorrection } from "../../lib/dictationPreferences.js";
import { rpc } from "../../rpc.js";
import { useDictationStore } from "../../stores/dictationStore.js";
import { Button } from "../ui/button.js";

const reasons: Record<string, string> = {
  "focus-changed": "The field or cursor changed.",
  permission: "Allow Accessibility access to insert text automatically.",
  unsupported: "This field or selection doesn’t support insertion.",
  failed: "Check the field before pasting to avoid duplicates.",
  timeout: "No response. Check the field before pasting.",
  "unsafe-text": "Review the text before pasting.",
};

function CopyText({ text }: { text: string }) {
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
          {feedback === "copied" ? "Copied" : feedback === "copying" ? "Copying…" : "Copy text"}
        </span>
      </Button>
      {feedback === "failed" && (
        <span role="alert" className="w-full text-xs text-amber-300">
          Select the text below and copy it manually.
        </span>
      )}
    </>
  );
}

function CorrectionForm({ from, close }: { from: string; close: (saved: boolean) => void }) {
  const [{ preferences, error: loadError }] = useState(loadPreferences);
  const existing = preferences.replacements.find((rule) => rule.from === from);
  const [to, setTo] = useState(existing?.to ?? "");
  const [error, setError] = useState<string | null>(null);

  return (
    <form className="mt-2 space-y-2 rounded-lg border border-border p-3 text-xs"
      autoComplete="off" aria-label="Personal dictionary"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) close(false);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (loadError) return;
        const failure = saveCorrection(from, to, existing?.to);
        if (failure) setError(failure);
        else close(true);
      }}>
      <p className="wrap-anywhere text-muted-foreground">
        {existing ? "Update rule for " : "When I say "}<strong className="text-foreground">{from}</strong>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-w-0 flex-[1_1_12rem] items-center gap-2">
          Write
          <input required autoFocus value={to} maxLength={80}
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-sm outline-none focus:ring-2 focus:ring-ring"
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setTo(event.target.value)} />
        </label>
        <div>
          <Button type="button" size="sm" variant="ghost" onClick={() => close(false)}>Cancel</Button>
          <Button type="submit" size="sm" variant="secondary"
            disabled={Boolean(loadError) || !to.trim() || to.trim() === (existing?.to ?? from)}>Save</Button>
        </div>
      </div>
      {loadError || error
        ? <p role="alert" className="text-destructive">{loadError || error}</p>
        : <p className="text-muted-foreground">Applies to future dictation on this device.</p>}
    </form>
  );
}

// Chromium does not move the caret with arrow keys in read-only textareas.
function moveCaret(event: React.KeyboardEvent<HTMLTextAreaElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const { key, shiftKey, currentTarget: field } = event;
  if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
  event.preventDefault();
  const { value, selectionDirection, selectionStart, selectionEnd } = field;
  const backward = selectionDirection === "backward";
  const anchor = backward ? selectionEnd : selectionStart;
  const caret = backward ? selectionStart : selectionEnd;
  let next = caret;
  if (key === "Home") next = 0;
  if (key === "End") next = value.length;
  if (key === "ArrowLeft") next -= value.slice(0, caret).match(/.$/su)?.[0].length ?? 0;
  if (key === "ArrowRight") next += value.slice(caret).match(/^./su)?.[0].length ?? 0;
  if (!shiftKey) field.setSelectionRange(next, next);
  else field.setSelectionRange(Math.min(anchor, next), Math.max(anchor, next), next < anchor ? "backward" : "forward");
}

function SelectableText({ text, label }: { text: string; label: string }) {
  const hintId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [phrase, setPhrase] = useState("");
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const element = field.current;
    if (!element || editing) return;
    function select() {
      if (!element || document.activeElement !== element) return;
      const { value, selectionStart, selectionEnd } = element;
      const from = value.slice(selectionStart, selectionEnd);
      const rule = normalizePreferences({ replacements: [{ from, to: from }] }).replacements[0];
      setPhrase(rule?.from ?? "");
      if (from) setSaved(false);
    }
    element.addEventListener("select", select);
    element.addEventListener("selectionchange", select);
    return () => {
      element.removeEventListener("select", select);
      element.removeEventListener("selectionchange", select);
    };
  }, [editing]);

  return (
    <div className="group/transcript mt-2">
      <textarea aria-describedby={editing || phrase || saved ? undefined : hintId} ref={field} readOnly rows={2} onKeyDown={moveCaret} aria-label={label} value={text}
        className="block max-h-28 w-full resize-none select-text overflow-y-auto bg-transparent text-sm leading-relaxed [field-sizing:content] focus-visible:outline-ring" />
      {editing ? (
        <CorrectionForm from={phrase} close={(didSave) => {
          setEditing(false);
          field.current?.focus();
          setSaved(didSave);
          if (didSave) {
            field.current?.setSelectionRange(0, 0);
            setPhrase("");
          }
        }} />
      ) : (
        <div className="flex min-h-6 items-center text-xs text-muted-foreground">
          {phrase ? (
            <Button size="sm" variant="link" className="h-6 px-0" onClick={() => setEditing(true)}>
              Add to dictionary
            </Button>
          ) : saved ? (
            <p role="status">Saved to your dictionary.</p>
          ) : (
            <p id={hintId} className="invisible group-focus-within/transcript:visible">
              Select a phrase to add it to your dictionary.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

type FeedbackProps = {
  onSettings: () => void;
  onOpenRecording?: () => void;
};

export function DictationFeedback({
  onSettings,
  onOpenRecording,
}: FeedbackProps) {
  const result = useDictationStore((s) => s.result);
  const dismiss = useDictationStore((s) => s.dismiss);
  if (!result) return null;
  const { status, text, reason, raw } = result;
  const permission =
    /permission|accessibility|denied|not allowed|not authorized/i.test(
      reason ?? "",
    );
  const uncertain = reason === "failed" || reason === "timeout";
  const warn = uncertain || permission || reason === "unsafe-text";
  const copy = text ? <CopyText key={result.recordingId} text={text} /> : null;

  return (
    <section aria-label="Dictation result" className="w-full py-2">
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
            <Button size="sm" variant="secondary" onClick={onOpenRecording}>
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
      {raw && raw !== text && (
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1">Original transcript</summary>
          <SelectableText key={result.recordingId} text={raw} label="Original transcript" />
        </details>
      )}
    </section>
  );
}
