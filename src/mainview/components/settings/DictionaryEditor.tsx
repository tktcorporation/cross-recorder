import { useEffect, useId, useRef, useState } from "react";
import { normalizePreferences, supportsFillerRemoval, type DictationPreferences, type FillerModelStatus } from "@shared/dictationPreferences.js";
import { formatDictation } from "@shared/formatDictation.js";
import { useWindowEvent } from "../../hooks/useWindowEvent.js";
import { editorRule, loadPreferences, resetDamagedPreferences, saveEditorRule, savePreferences, watchCorrectionSettings } from "../../lib/dictationPreferences.js";
import { rpc } from "../../rpc.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { Button } from "../ui/button.js";
import { ChevronDownIcon } from "../ui/icons.js";

const field = "mt-1 block h-9 w-full min-w-0 rounded-md border border-muted-foreground/60 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:ring-2 focus:ring-ring";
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

export function DictionaryEditor({ language: savedLanguage }: { language?: string }) {
  const platform = useRecordingStore((s) => s.platform);
  const desktop = Boolean(platform) && platform !== "browser-preview";
  const [open, setOpen] = useState(false);
  const [{ preferences, error, damaged }, setState] = useState(loadPreferences);
  const [liveLanguage, setLiveLanguage] = useState<string>();
  const language = liveLanguage ?? savedLanguage;
  const { cleanup, fillerModel, replacements } = preferences;
  const supported = language === undefined || supportsFillerRemoval(language);
  const [editing, setEditing] = useState<typeof empty | null>(null);
  const [draft, setDraft] = useState(empty);
  const [checked, setChecked] = useState<string[]>([]);
  const check = editorRule(preferences, draft, editing, checked, language);
  const preview = damaged === undefined ? check.preview : undefined;
  const canSave = Boolean(preview);
  const message = error ?? check.error;
  const errorId = useId();
  const [sample, setSample] = useState({ text: "Um, send the notes.", custom: false });
  const sampleText = preview && !sample.custom ? check.from.trim() : sample.text;
  const cleanupSelect = useRef<HTMLSelectElement>(null);
  const spoken = useRef<HTMLInputElement>(null);
  const written = useRef<HTMLInputElement>(null);

  useWindowEvent("resident-language-changed", ({ language }) => setLiveLanguage(language));
  useEffect(() => watchCorrectionSettings(change => {
    if ("preferences" in change) setState({ preferences: change.preferences, error: null });
    else setLiveLanguage(change.language);
  }), []);
  useEffect(() => {
    if (!check.stale) return;
    setChecked(current => current.filter(value => check.choices.includes(value)));
    setState(current => current.error ? current : { ...current, error: check.error });
  }, [check.stale, check.error, check.choices]);

  // A failed read says nothing about whether the rule being edited still
  // exists. Keep the last readable values and recheck storage on retry.
  function showResult(result: ReturnType<typeof loadPreferences>) {
    setState(current => result.unavailable ? { ...current, error: result.error } : result);
  }

  function save(update: (current: DictationPreferences) => DictationPreferences | null) {
    const current = loadPreferences();
    if (current.error) {
      showResult(current);
      return false;
    }
    const next = update(current.preferences);
    if (!next) {
      setState({ ...current, error: "This rule changed. Review it before removing it." });
      return false;
    }
    if (!savePreferences(next)) {
      setState({ ...current, error: "Couldn’t save changes. Check local storage and try again." });
      return false;
    }
    setState({ preferences: next, error: null });
    return true;
  }

  function change(next: typeof empty, selected: string[] = []) {
    setDraft(next);
    setChecked(selected);
    setState(current => current.damaged === undefined && !current.unavailable ? { ...current, error: null } : current);
  }

  function edit(rule = empty) {
    setEditing(rule.from ? rule : null);
    change(rule);
    (rule.from ? spoken : written).current?.focus();
  }

  function submit() {
    if (!canSave) return;
    const result = saveEditorRule(draft, editing, checked, language);
    showResult(result);
    if (result.error) return;
    if (!sample.custom) setSample({ text: check.from.trim(), custom: false });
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
            <select ref={cleanupSelect} id="dictionary-cleanup" aria-describedby="dictionary-cleanup-hint" disabled={damaged !== undefined}
              className="min-h-9 max-w-full min-w-0 rounded-md border border-muted-foreground/60 bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              value={fillerModel ?? (cleanup ? "standard" : "off")}
              onChange={({ target: { value } }) => save(current => normalizePreferences({
                ...current, cleanup: value !== "off", fillerModel: value,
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
        <form autoComplete="off" className="@container flex flex-wrap items-end gap-2"
          onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <div className="min-w-0 flex-[1_1_20rem] space-y-1">
            <div className="flex flex-wrap gap-2">
              <label className="min-w-0 flex-[1_1_9rem]">
                Written
                <input ref={written} className={field} placeholder="e.g. pnpm" required maxLength={80}
                  aria-describedby={message ? errorId : undefined}
                  value={draft.to} onChange={(event) => change({ ...draft, to: event.target.value })} />
              </label>
              <label className="min-w-0 flex-[1_1_9rem]">
                Spoken
                <input ref={spoken} className={field}
                  placeholder={editing || !check.choices.length ? "e.g. PNPM" : checked.length ? "Optional" : "Type or pick"}
                  required={Boolean(editing) || !checked.length} maxLength={80} aria-describedby={message ? errorId : undefined}
                  value={draft.from} onChange={(event) => change({ ...draft, from: event.target.value })} />
              </label>
            </div>
            {check.choices.length > 0 && (
              <fieldset className="flex min-w-0 flex-wrap items-start gap-x-3">
                <legend className="float-left leading-7">{draft.from ? "Also match" : "Match"}</legend>
                <div className="flex min-w-0 flex-[1_1_10rem] flex-wrap gap-x-3">
                  {check.choices.map(value => (
                    <label key={value} className="flex min-h-7 min-w-0 cursor-pointer items-center gap-1.5 text-foreground wrap-anywhere">
                      <input type="checkbox" checked={checked.includes(value)} aria-describedby={message ? errorId : undefined}
                        className="shrink-0 cursor-pointer accent-playback focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                        onChange={(event) => change(draft, event.target.checked ? [...checked, value] : checked.filter(item => item !== value))} />
                      {value}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </div>
          <div className="ml-auto flex flex-wrap items-center justify-end @lg:mt-6 @lg:self-start">
            {editing && <Button type="button" variant="ghost" size="sm" onClick={() => edit()}>Cancel</Button>}
            <Button type="submit" variant={canSave ? "default" : "secondary"} size="sm" className="h-9" disabled={!canSave}>
              {editing ? "Save" : "Add"} {check.spellings.length ? `${check.spellings.length + 1} rules` : "rule"}
            </Button>
          </div>
        </form>
        {message && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p role="alert" id={errorId} className="min-w-0 flex-[1_1_18rem] text-destructive">{message}</p>
            {damaged !== undefined && (
              <Button type="button" variant="link" size="sm" aria-describedby={errorId} onClick={() => {
                const next = resetDamagedPreferences(damaged);
                showResult(next);
                if (!next.error) setEditing(null);
                if (next.damaged === undefined && !next.unavailable) written.current?.focus();
              }}>Reset dictionary</Button>
            )}
          </div>
        )}
        <div onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest" })}>
          <label className="block">
            Sample text{fillerModel && " (dictionary only)"}
            <input autoComplete="off" className={field} maxLength={500} value={sampleText}
              onChange={(event) => setSample({ text: event.target.value, custom: true })} />
          </label>
          <output aria-label={fillerModel ? "Dictionary preview" : "Dictation preview"} className="mt-2 block min-h-5 wrap-anywhere whitespace-pre-wrap text-playback not-empty:before:content-['→_']">
            {formatDictation(sampleText, preview ?? preferences, language)}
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
                      const removed = save(current => {
                        const remaining = current.replacements.filter(item => item.from !== rule.from || item.to !== rule.to);
                        return remaining.length === current.replacements.length ? null : { ...current, replacements: remaining };
                      });
                      if (removed && editing?.from === rule.from) edit();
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
