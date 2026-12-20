import { useRef, useState } from "react";
import type { DictationPreferences } from "@shared/dictationPreferences.js";
import { formatDictation } from "@shared/formatDictation.js";
import { loadPreferences, savePreferences, saveRule } from "../../lib/dictationPreferences.js";
import { Button } from "../ui/button.js";
import { ChevronDownIcon } from "../ui/icons.js";
import { Switch } from "../ui/switch.js";

const field = "mt-1 block h-9 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring";
const empty = { from: "", to: "" };

export function DictionaryEditor() {
  const [{ preferences, error }, setState] = useState(loadPreferences);
  const { cleanup, replacements } = preferences;
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState(empty);
  const [sample, setSample] = useState("Um, send the notes.");
  const customSample = useRef(false);
  const spoken = useRef<HTMLInputElement>(null);

  function save(next: DictationPreferences) {
    if (!savePreferences(next)) {
      setState({ preferences, error: "Couldn’t save changes. Check local storage and try again." });
      return false;
    }
    setState({ preferences: next, error: null });
    return true;
  }

  function edit(rule = empty) {
    setEditing(rule.from || null);
    setDraft(rule);
    setState((current) => ({ ...current, error: null }));
    spoken.current?.focus();
  }

  function submit() {
    const result = saveRule(preferences, draft, editing);
    setState(result);
    if (result.error) return;
    if (!customSample.current) setSample(draft.from.trim());
    edit();
  }

  return (
    <details className="group border-t border-border wrap-anywhere">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        Personal dictionary
        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
      </summary>
      <div className="space-y-4 pb-5 text-[13px] leading-5 text-muted-foreground">
        <p>Rules stay on this device and apply only to dictation. Library transcripts stay unchanged.</p>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="dictionary-cleanup" className="text-sm font-medium text-foreground">
            Remove filler words and fix spacing
          </label>
          <Switch id="dictionary-cleanup" checked={cleanup}
            onCheckedChange={(checked) => save({ ...preferences, cleanup: checked })} />
        </div>
        <form autoComplete="off" className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <label className="min-w-0 flex-[1_1_9rem]">
            Spoken
            <input ref={spoken} className={field} placeholder="git hub" required maxLength={80}
              value={draft.from} onChange={(event) => setDraft({ ...draft, from: event.target.value })} />
          </label>
          <label className="min-w-0 flex-[1_1_9rem]">
            Written
            <input className={field} placeholder="GitHub" required maxLength={80}
              value={draft.to} onChange={(event) => setDraft({ ...draft, to: event.target.value })} />
          </label>
          <div className="ml-auto flex flex-wrap items-center justify-end">
            {editing && <Button type="button" variant="ghost" size="sm" onClick={() => edit()}>Cancel</Button>}
            <Button type="submit" variant="secondary" size="sm" className="h-9">{editing ? "Save rule" : "Add rule"}</Button>
          </div>
        </form>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest" })}>
          <label className="block">
            Sample text
            <input autoComplete="off" className={field} maxLength={500} value={sample}
              onChange={(event) => {
                customSample.current = true;
                setSample(event.target.value);
              }} />
          </label>
          <output aria-label="Dictation preview" className="mt-2 block min-h-5 wrap-anywhere whitespace-pre-wrap text-playback not-empty:before:content-['→_']">
            {formatDictation(sample, preferences)}
          </output>
        </div>
        {replacements.length > 0 && (
          <ul aria-label="Dictionary rules" className="max-h-56 divide-y divide-border overflow-y-auto">
            {replacements.map((rule) => (
              <li key={rule.from} className="flex flex-wrap items-center justify-between gap-1 py-1">
                <span className="min-w-0 flex-[1_1_10rem] wrap-anywhere">
                  {rule.from} → <span className="font-medium text-foreground">{rule.to}</span>
                </span>
                <div className="ml-auto flex flex-wrap justify-end">
                  <Button size="sm" variant="ghost" type="button" aria-label={"Edit " + rule.from}
                    onClick={() => edit(rule)}>Edit</Button>
                  <Button size="sm" variant="ghost" type="button" aria-label={"Remove " + rule.from}
                    onClick={() => {
                      const remaining = replacements.filter((item) => item.from !== rule.from);
                      if (save({ cleanup, replacements: remaining }) && editing === rule.from) edit();
                    }}>Remove</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
