import { useEffect, useRef, useState } from "react";
import { useDictationStore } from "../../stores/dictationStore.js";
import { useMeetingStore } from "../../stores/meetingStore.js";
import { selectRecordingState, useRecordingStore } from "../../stores/recordingStore.js";
import { Button } from "../ui/button.js";

export function isPracticeTarget(field: Element, page: Pick<Document, "hasFocus" | "activeElement">) {
  // A background WebView can retain its last active element.
  return page.hasFocus() && page.activeElement === field;
}

export function addAtCaret(
  field: Pick<HTMLTextAreaElement, "selectionStart" | "selectionEnd" | "setRangeText">,
  text: string,
) {
  // Selection can change before React updates the disabled button.
  const caret = field.selectionStart;
  if (caret !== field.selectionEnd) return false;
  field.setRangeText(text, caret, caret, "end");
  return true;
}

export function enableVoiceMicForPractice() {
  // A shortcut can change the active profile while the button is focused.
  const recorder = useRecordingStore.getState();
  if (recorder.audioMode !== "voice" || useMeetingStore.getState().armed ||
      selectRecordingState(recorder.sessionState) !== "idle" ||
      useDictationStore.getState().phase !== "idle") return false;
  recorder.setMicEnabled(true);
  return true;
}

export function DictationTest({
  chord,
  promptForMic,
  preview,
  platform,
  onTested,
}: {
  chord: string;
  promptForMic: boolean;
  preview: boolean;
  platform: string;
  onTested: (inserted: boolean) => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const phase = useDictationStore((s) => s.phase);
  const result = useDictationStore((s) => s.result);
  const error = useRecordingStore((s) => s.recordingError);
  const armed = useMeetingStore((s) => s.armed);
  const micOff = useRecordingStore((s) => s.audioMode === "voice" && !s.micEnabled);
  const idle = useRecordingStore((s) => selectRecordingState(s.sessionState) === "idle");
  const needsMic = !preview && !armed && micOff && idle && phase === "idle";
  const [testing, setTesting] = useState(false);
  const [applied, setApplied] = useState(false);
  const [selected, setSelected] = useState(false);
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    field.focus();
    const checkSelection = () => setSelected(field.selectionStart !== field.selectionEnd);
    field.addEventListener("selectionchange", checkSelection);
    const unsubscribe = useDictationStore.subscribe((next, prev) => {
      if (next.phase === "recording" && prev.phase === "idle") {
        setTesting(isPracticeTarget(field, document));
        checkSelection();
        setApplied(false);
      }
    });
    return () => {
      unsubscribe();
      field.removeEventListener("selectionchange", checkSelection);
    };
  }, []);

  useEffect(() => {
    if (testing && result) onTested(result.status === "inserted");
  }, [testing, result, onTested]);

  // An uncontrolled input keeps native accessibility edits intact. Never
  // insert a transcript from a previous shortcut or a different application.
  const fallback = testing && result?.status === "copy" && !applied;
  const status =
    !testing
      ? null
      : phase === "recording"
      ? "Listening… Press the shortcut again to finish."
      : phase === "transcribing"
      ? "Transcribing…"
      : error || result?.status === "error"
      ? "Couldn’t dictate. Check speech settings and permission help below."
      : fallback && selected
      ? "Place the cursor where you want the transcript. Selected text won’t be replaced."
      : fallback && (result.reason === "failed" || result.reason === "timeout")
      ? "Check the field first. Add the transcript only if it’s missing."
      : fallback
      ? "Not inserted. Place the cursor in the field, then choose Add transcript."
      : result?.status === "inserted" || applied
      ? "Dictation complete."
      : null;

  return (
    <div className="space-y-3">
      {armed && !preview && (
        <Button
          variant="outline"
          onClick={() => {
            useMeetingStore.getState().selectNextRecordingMode("voice");
            input.current?.focus();
          }}
        >
          Turn off meeting mode to test
        </Button>
      )}
      {needsMic && (
        <div className="space-y-2">
          <p id="practice-mic" role="status" className="text-sm text-muted-foreground">
            The Voice microphone is off. Dictation needs it to record your speech.
          </p>
          <Button
            variant="outline"
            onClick={() => {
              if (enableVoiceMicForPractice()) input.current?.focus();
            }}
          >
            Turn on Voice microphone
          </Button>
        </div>
      )}
      <p id="practice-instructions" className="text-sm leading-7">
        {preview ? "Type here to try the field. Voice input requires the desktop app." : (
          <>
            Press <kbd className="rounded-md border border-border bg-surface px-2 py-1 font-sans text-xs font-medium">{chord}</kbd>,
            speak, then press it again. Keep this field focused.
            {promptForMic && " Allow microphone access when prompted."}
          </>
        )}
      </p>
      <textarea
        ref={input}
        id="dictation-test"
        rows={3}
        aria-label="Practice field"
        onSelect={({ currentTarget }) => setSelected(currentTarget.selectionStart !== currentTarget.selectionEnd)}
        spellCheck={false}
        autoComplete="off"
        aria-describedby={`${needsMic ? "practice-mic " : ""}practice-instructions practice-help`}
        placeholder="Your words will appear here…"
        className="w-full resize-y rounded-xl border border-border bg-surface p-4 text-base leading-6 outline-hidden focus:border-playback focus:ring-2 focus:ring-playback/20"
      />
      <p id="practice-status" role="status" className="text-sm text-playback empty:hidden">
        {status}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {fallback && (
          <Button
            size="sm"
            variant="secondary"
            disabled={selected}
            aria-describedby="practice-status"
            onClick={() => {
              const field = input.current;
              if (!field || useDictationStore.getState().result !== result) return;
              if (!addAtCaret(field, result.text)) {
                setSelected(true);
                return;
              }
              field.focus();
              setApplied(true);
            }}
          >
            Add transcript
          </Button>
        )}
        <p id="practice-help" className="min-w-40 flex-1 text-[13px] leading-5 text-muted-foreground">
          This field is temporary.
          {!preview && " Test recordings stay in Library until deleted."}
        </p>
        <Button
          size="sm"
          variant="ghost"
          disabled={phase !== "idle"}
          onClick={() => {
            if (!input.current) return;
            input.current.value = "";
            setSelected(false);
            input.current.focus();
            setTesting(false);
          }}
        >
          Clear text
        </Button>
      </div>
      {!preview && (
        <details className="text-[13px] leading-5 text-muted-foreground">
          <summary className="w-fit cursor-pointer py-1 hover:text-foreground">
            No text appearing?
          </summary>
          {platform === "win32"
            ? "Windows requires a supported native text field. Try the shortcut in a desktop text editor."
            : "Try the shortcut in a text editor in another app."}
        </details>
      )}
    </div>
  );
}
