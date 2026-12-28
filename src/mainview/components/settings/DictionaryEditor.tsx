import { useEffect, useRef, useState } from "react";
import { normalizePreferences, supportsFillerRemoval, type DictationPreferences, type FillerModelStatus } from "@shared/dictationPreferences.js";
import { formatDictation } from "@shared/formatDictation.js";
import { loadPreferences, savePreferences, saveRule } from "../../lib/dictationPreferences.js";
import { rpc } from "../../rpc.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { Button } from "../ui/button.js";
import { ChevronDownIcon } from "../ui/icons.js";

const field = "mt-1 block h-9 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring";
const empty = { from: "", to: "" };

function FillerStatus({ model, onRetry }: {
  model: NonNullable<DictationPreferences["fillerModel"]>;
  onRetry: () => void;
}) {
  const [status, setStatus] = useState<FillerModelStatus | null>(null);
  useEffect(() => {
    if (status !== null) return;
    let active = true;
    rpc.request.getFillerModelStatus(model).catch(() => "unavailable" as const).then((value) => {
      if (active) setStatus(value);
    });
    return () => { active = false; };
  }, [model, status]);

  const name = model === "apple" ? "Apple Intelligence" : "Ollama";
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <div role="status" id="dictionary-cleanup-hint" className="min-w-0 flex-[1_1_18rem]">
        {status === null && `Checking ${name}… `}
        {status === "ready" && `${name} is ready. `}
        {status === "english-only" && <p>Apple Intelligence supports English only on this Mac. For Japanese, try Local Qwen3.</p>}
        {status === "unavailable" && (
          <p>
            Unavailable. {model === "apple"
              ? "Turn on Apple Intelligence on macOS 26 or later."
              : <>Start Ollama and run <code className="inline-block max-w-full select-all text-foreground">ollama pull qwen3:0.6b</code> in a terminal.</>}
          </p>
        )}
        Only short excerpts are checked for fillers on this device.
      </div>
      {(status === "unavailable" || status === "english-only") && (
        <Button type="button" variant="link" size="sm" onClick={() => {
          onRetry();
          setStatus(null);
        }}>Check again</Button>
      )}
    </div>
  );
}

export function DictionaryEditor({ language }: { language?: string }) {
  const platform = useRecordingStore((s) => s.platform);
  const desktop = Boolean(platform) && platform !== "browser-preview";
  const [open, setOpen] = useState(false);
  const [{ preferences, error }, setState] = useState(loadPreferences);
  const { cleanup, fillerModel, replacements } = preferences;
  const supported = language === undefined || supportsFillerRemoval(language);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState(empty);
  const [sample, setSample] = useState("Um, send the notes.");
  const customSample = useRef(false);
  const cleanupSelect = useRef<HTMLSelectElement>(null);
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
    <details className="group border-t border-border wrap-anywhere"
      onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        Personal dictionary
        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
      </summary>
      <div className="space-y-4 pb-5 text-[13px] leading-5 text-muted-foreground">
        <p>Rules stay on this device and apply only to dictation. Library transcripts stay unchanged.</p>
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <label htmlFor="dictionary-cleanup" className="text-sm font-medium text-foreground">
              Dictation cleanup
            </label>
            <select ref={cleanupSelect} id="dictionary-cleanup" aria-describedby="dictionary-cleanup-hint"
              className="min-h-9 max-w-full min-w-0 rounded-md border border-muted-foreground/60 bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              value={fillerModel ?? (cleanup ? "standard" : "off")}
              onChange={({ target: { value } }) => save(normalizePreferences({
                ...preferences, cleanup: value !== "off", fillerModel: value,
              }))}>
              <option value="off">Off</option>
              <option value="standard">Standard</option>
              {(platform === "darwin" || fillerModel === "apple") && (
                <option value="apple" disabled={platform !== "darwin"}>Apple Intelligence</option>
              )}
              <option value="ollama" disabled={!desktop}>Local Qwen3 (Ollama)</option>
            </select>
          </div>
          {cleanup && !supported
            ? <p role="status" id="dictionary-cleanup-hint">To remove fillers, choose English or Japanese in Speech recognition.</p>
            : fillerModel
            ? open && desktop && (
              <FillerStatus key={fillerModel} model={fillerModel} onRetry={() => cleanupSelect.current?.focus()} />
            )
            : <p id="dictionary-cleanup-hint">{cleanup
              ? "Removes common filler words and fixes spacing."
              : "Keeps filler words and spacing. Dictionary rules still apply."}</p>}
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
            Sample text{fillerModel && " (dictionary only)"}
            <input autoComplete="off" className={field} maxLength={500} value={sample}
              onChange={(event) => {
                customSample.current = true;
                setSample(event.target.value);
              }} />
          </label>
          <output aria-label={fillerModel ? "Dictionary preview" : "Dictation preview"} className="mt-2 block min-h-5 wrap-anywhere whitespace-pre-wrap text-playback not-empty:before:content-['→_']">
            {formatDictation(sample, preferences, language)}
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
                      if (save({ ...preferences, replacements: remaining }) && editing === rule.from) edit();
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
