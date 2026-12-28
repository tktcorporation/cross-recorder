import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { normalizePreferences } from "@shared/dictationPreferences.js";
import { useRpc } from "../hooks/useRpc.js";
import { useWindowEvent } from "../hooks/useWindowEvent.js";
import { loadPreferences, previewCorrection, saveCorrection } from "../lib/dictationPreferences.js";
import { Button } from "./ui/button.js";

function CorrectionForm({ from, text, close }: { from: string; text: string; close: (saved: boolean) => void }) {
  const [{ preferences, error: loadError }] = useState(loadPreferences);
  const existing = preferences.replacements.find((rule) => rule.from === from);
  const [to, setTo] = useState(existing?.to ?? "");
  const [error, setError] = useState<string | null>(null);
  const { request } = useRpc();
  const [language, setLanguage] = useState("");
  const [revision, setRevision] = useState(0);
  useWindowEvent("resident-language-changed", () => {
    setLanguage("");
    setRevision((value) => value + 1);
  }, []);
  useEffect(() => {
    // Only Standard removes hesitations locally in this preview. If the
    // language is unknown, leave words such as Portuguese "um" intact.
    if (!preferences.cleanup || preferences.fillerModel) return;
    let active = true;
    request.getTranscriptionConfig({}).then(({ language }) => {
      if (active) setLanguage(language ?? "");
    }).catch(() => {});
    return () => { active = false; };
  }, [preferences, request, revision]);

  const changed = Boolean(to.trim()) && to.trim() !== (existing?.to ?? from);
  const preview = changed && !loadError ? previewCorrection(preferences, { from, to }, text, language) : "";

  return (
    <form className="mt-2 space-y-2 rounded-lg border border-border p-3 text-xs"
      autoComplete="off" aria-label="Personal dictionary"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) close(false);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (loadError || !changed) return;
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
            onChange={(event) => { setError(null); setTo(event.target.value); }} />
        </label>
        <div>
          <Button type="button" size="sm" variant="ghost" onClick={() => close(false)}>Cancel</Button>
          <Button type="submit" size="sm" variant="secondary"
            disabled={Boolean(loadError) || !changed}>Save</Button>
        </div>
      </div>
      {preview && (
        <output aria-label="Dictation preview"
          className="block max-h-24 overflow-y-auto whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-playback">
          {preview}
        </output>
      )}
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

export function SelectableText({ text, label, library = false }: { text: string; label: string; library?: boolean }) {
  const hintId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [phrase, setPhrase] = useState("");
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [invalid, setInvalid] = useState(false);

  // WebKit versions without field-sizing need an explicit height on wrap or resize.
  useLayoutEffect(() => {
    const element = field.current;
    if (!library || !element || CSS.supports("field-sizing", "content")) return;
    let width = 0;
    const observer = new ResizeObserver(() => {
      if (width === element.clientWidth) return;
      width = element.clientWidth;
      element.style.height = "auto";
      element.style.height = element.scrollHeight + "px";
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [library, text]);

  useEffect(() => {
    const element = field.current;
    if (!element || editing) return;
    function select() {
      if (!element || document.activeElement !== element) return;
      const { value, selectionStart, selectionEnd } = element;
      const from = value.slice(selectionStart, selectionEnd);
      const rule = normalizePreferences({ replacements: [{ from, to: from }] }).replacements[0];
      setPhrase(rule?.from ?? "");
      setInvalid(Boolean(from.trim() && !rule));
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
    <div className={library ? "group/transcript" : "group/transcript mt-2"}>
      <textarea aria-describedby={editing || phrase || saved ? undefined : hintId} ref={field} readOnly rows={library ? 1 : 2} onKeyDown={moveCaret} aria-label={label} value={text}
        className={`block w-full resize-none select-text overflow-y-auto bg-transparent text-sm leading-relaxed [field-sizing:content] focus-visible:outline-ring ${library ? "max-h-60" : "max-h-28"}`} />
      {editing ? (
        <CorrectionForm from={phrase} text={text} close={(didSave) => {
          setEditing(false);
          field.current?.focus();
          setSaved(didSave);
          if (didSave) {
            field.current?.setSelectionRange(0, 0);
            setPhrase("");
          }
        }} />
      ) : (
        <div className="text-xs text-muted-foreground">
          {phrase ? (
            <Button size="sm" variant="link" className="h-6 px-0" onClick={() => setEditing(true)}>
              Add to dictionary
            </Button>
          ) : saved ? (
            <p role="status">Saved to your dictionary.</p>
          ) : (
            <p id={hintId} className="hidden pt-1 group-focus-within/transcript:block">
              {invalid ? "Select up to 80 characters on one line." : "Select a phrase to add it to your dictionary."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
