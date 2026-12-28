import { useEffect, useRef, useState } from "react";
import { fileSpeechLanguage, type FileTranscriptionCommand, type FileTranscriptionState } from "@shared/fileTranscription.js";
import { useRpc } from "../hooks/useRpc.js";
import { useWindowEvent } from "../hooks/useWindowEvent.js";
import { languages } from "../lib/speechLanguages.js";
import { fileTranscriptionBusy, useRecordingStore } from "../stores/recordingStore.js";
import { usePermissionReport } from "./settings/useSetupStatus.js";
import { Button } from "./ui/button.js";

const errors: Record<NonNullable<FileTranscriptionState["error"]>, string> = {
  busy: "Cross Recorder is busy. Try again in a moment.",
  unsupported: "Choose one MP3, M4A or WAV file.",
  access: "Check access to the file and Speech Recognition.",
  language: "This language isn’t available on this Mac. Choose another.",
  recognition: "Apple speech recognition failed. Try again.",
  "no-speech": "No speech detected. Check the language or choose another file.",
  save: "Couldn’t save the TXT file. Check access to Downloads and free space.",
  reveal: "Couldn’t show the transcript in Finder. Check Downloads.",
  decode: "Couldn’t read this audio. Choose a playable MP3, M4A or WAV file.",
};

export function FileTranscription() {
  const { request } = useRpc();
  const state = useRecordingStore((s) => s.fileTranscription);
  const update = useRecordingStore((s) => s.setFileTranscription);
  useWindowEvent("file-transcription-status", update, [update]);

  useEffect(() => {
    // The menu can be used before the view mounts, or a result can arrive while hidden.
    let active = true;
    async function sync() {
      if (document.hidden) return;
      const snapshot = await request.getFileTranscription({}).catch(() => null);
      if (active && snapshot) update(snapshot);
    }
    void sync();
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      active = false;
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [request, update]);

  return state.phase === "idle" ? null : <FileTranscriptionBar state={state} />;
}

function FileTranscriptionBar({ state }: { state: FileTranscriptionState }) {
  const { request } = useRpc();
  const { phase, revision, outputName, error } = state;
  const busy = fileTranscriptionBusy(state);
  const saved = phase === "done" || phase === "partial";
  const choose = phase === "ready" || (phase === "error" && error !== "reveal");
  const { permissions, idle, checking, refresh } = usePermissionReport(choose);
  const speech = permissions?.speech ?? "unknown";
  // Keep a saved region available after switching languages and cancelling a picker.
  const [savedLanguage] = useState(() => fileSpeechLanguage(state.language));
  const [language, setLanguage] = useState(savedLanguage ?? "");
  const [custom, setCustom] = useState(false);
  const code = fileSpeechLanguage(language);
  const [pending, setPending] = useState<FileTranscriptionCommand["action"]>();
  const [failed, setFailed] = useState<number>();
  const inFlight = useRef(false);
  const disabled = !idle || checking || !permissions || Boolean(pending);

  async function run(command: FileTranscriptionCommand) {
    const { fileTranscription, setFileTranscription } = useRecordingStore.getState();
    if (document.hidden || inFlight.current || revision !== fileTranscription.revision) return;
    inFlight.current = true;
    setPending(command.action);
    setFailed(undefined);
    const next = await request.fileTranscription(command).catch(() => null);
    if (next) setFileTranscription(next);
    else setFailed(revision);
    // A successful request does not imply that the user granted access.
    if (command.action === "request-speech") refresh();
    setPending(undefined);
    inFlight.current = false;
  }

  const title = phase === "choosing" ? "Choosing audio…"
    : phase === "working" ? "Transcribing on this Mac…"
    : phase === "partial" ? "Partial transcript saved in Downloads"
    : phase === "done" ? "Transcript saved in Downloads"
    : "Transcribe audio file";
  const hint = !idle ? "Finish recording or dictating first."
    : !permissions || checking ? "Checking speech recognition access…"
    : speech === "prompt" ? "Allow Apple speech recognition to transcribe this file."
    : speech === "unknown" ? "Couldn’t check speech recognition access."
    : speech === "restricted" ? "Speech recognition is restricted on this Mac."
    : speech !== "granted" ? "Enable Cross Recorder in System Settings → Privacy & Security → Speech Recognition."
    : custom && !code ? "Enter a language code such as en-GB."
    : null;

  return (
    <section aria-label="Transcribe audio file"
      className="grid [-webkit-app-region:no-drag] max-h-[50vh] shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 overflow-y-auto border-b border-border bg-surface px-4 py-3 wrap-anywhere sm:px-[clamp(16px,3vw,32px)] md:grid-cols-[minmax(0,1fr)_auto_auto]">
      <div role="status" className="min-w-0 text-xs leading-5 text-muted-foreground">
        <h2 className={`text-sm font-medium ${phase === "partial" ? "text-amber-300" : "text-foreground"}`}>{title}</h2>
        {saved ? (
          <p>
            <bdi>{outputName}</bdi>
            {phase === "partial" && " · See the end for unrecognized intervals."}
          </p>
        ) : phase === "working" ? <p>TXT in Downloads when complete</p> : <p>On this Mac · TXT in Downloads</p>}
        {choose && hint && <p id="file-hint">{hint}</p>}
        {error && <p className="text-amber-300">{errors[error]}</p>}
        {failed === revision && <p className="text-destructive">Couldn’t complete that action. Try again.</p>}
      </div>
      {choose && (
        <div className="col-span-2 row-start-2 flex min-w-0 flex-wrap items-center gap-2 md:col-span-1 md:col-start-2 md:row-start-1 md:max-w-[calc(100vw-20rem)]">
          <label htmlFor="file-language" className="text-[13px] text-muted-foreground">Language</label>
          <select id="file-language" value={custom ? "*" : language}
            disabled={Boolean(pending)} className="h-8 w-48 max-w-full min-w-0 rounded-md border border-muted-foreground/60 bg-surface px-2 text-[13px] focus-visible:outline-2 focus-visible:outline-ring"
            onChange={({ target }) => {
              setCustom(target.value === "*");
              setLanguage(target.value === "*" ? "" : target.value);
            }}>
            {!language && <option value="" disabled>Choose a language</option>}
            {languages.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            {savedLanguage && !languages.some(([value]) => value === savedLanguage) && (
              <option value={savedLanguage}>{savedLanguage}</option>
            )}
            <option value="*">Other…</option>
          </select>
          {custom && (
            <input aria-label="Language code" placeholder="en-GB" autoComplete="off" spellCheck={false}
              className="h-8 w-24 rounded-md border border-muted-foreground/60 bg-surface px-2 text-[13px] focus-visible:outline-2 focus-visible:outline-ring"
              value={language} disabled={Boolean(pending)} onChange={({ target }) => setLanguage(target.value)}
              aria-invalid={!code} aria-describedby={hint ? "file-hint" : undefined} />
          )}
          {speech === "granted" ? (
            <Button size="sm" disabled={disabled || !code}
              onClick={() => code && run({ action: "choose", revision, language: code })}>
              Choose audio…
            </Button>
          ) : permissions && (
            <Button size="sm" disabled={disabled} aria-describedby="file-hint"
              onClick={() => speech === "prompt" ? run({ action: "request-speech", revision }) : refresh()}>
              {pending === "request-speech" ? "Requesting…" : speech === "prompt" ? "Allow speech recognition" : "Check again"}
            </Button>
          )}
        </div>
      )}
      {saved && (
        <Button className="col-start-1 row-start-2 justify-self-start md:col-start-2 md:row-start-1"
          size="sm" variant="secondary" disabled={Boolean(pending)} onClick={() => run({ action: "reveal", revision })}>
          Show in Finder
        </Button>
      )}
      {!busy && (
        <Button size="icon" variant="ghost" className="col-start-2 row-start-1 size-8 md:col-start-3"
          aria-label="Dismiss" title="Dismiss" disabled={Boolean(pending)} onClick={() => run({ action: "dismiss", revision })}>
          <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" className="size-4">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </Button>
      )}
    </section>
  );
}
