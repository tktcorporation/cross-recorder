import { useEffect, useState, type ReactNode } from "react";
import type { TranscriptionConfig } from "@shared/types.js";
import { omitNullishEntries } from "@/lib/utils.js";
import type { DesktopControls } from "../../hooks/useDesktopControls.js";
import { useRpc } from "../../hooks/useRpc.js";
import { useDictationStore } from "../../stores/dictationStore.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { Button } from "../ui/button.js";
import { ChevronDownIcon } from "../ui/icons.js";
import { Switch } from "../ui/switch.js";
import { PermissionHelp } from "./PermissionHelp.js";
import { ShortcutEditor } from "./ShortcutEditor.js";

const defaults: TranscriptionConfig = {
  apiKey: "",
  apiBaseUrl: "https://api.openai.com/v1",
  model: "whisper-1",
  language: "ja",
  useNative: true,
};

// Render only the host, never credentials or query strings from a custom URL.
function serviceHost(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.host
      : null;
  } catch {
    return null;
  }
}

function apiReady(config: TranscriptionConfig) {
  return Boolean(
    config.apiKey.trim() &&
      config.model.trim() &&
      serviceHost(config.apiBaseUrl),
  );
}

function SettingRow({
  id,
  label,
  hint,
  checked,
  disabled,
  onChange,
  children,
}: {
  id: string;
  label: string;
  hint: ReactNode;
  checked: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-2 py-4 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
      <div>
        <label htmlFor={id} className="block text-sm font-medium">
          {label}
        </label>
        <p
          id={id + "-help"}
          className="mt-1 wrap-anywhere text-[13px] leading-5 text-muted-foreground"
        >
          {hint}
        </p>
      </div>
      {children && (
        <div className="col-span-2 row-start-2 sm:col-span-1 sm:col-start-2 sm:row-start-1">
          {children}
        </div>
      )}
      <Switch
        id={id}
        className="col-start-2 row-start-1 sm:col-start-3"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-describedby={id + "-help"}
      />
    </div>
  );
}

export function SettingsPanel({ desktop }: { desktop: DesktopControls }) {
  const platform = useRecordingStore((s) => s.platform);
  const enabled = useDictationStore((s) => s.enabled);
  const setEnabled = useDictationStore((s) => s.setEnabled);
  const busy = useDictationStore((s) => s.phase !== "idle");
  const [saved, setSaved] = useState<TranscriptionConfig | null>(null);
  const [config, setConfig] = useState(defaults);
  const [nativeAvailable, setNativeAvailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const { request } = useRpc();
  const preview = platform === "browser-preview";
  const mac =
    platform === "darwin" || (preview && navigator.platform.startsWith("Mac"));

  useEffect(() => {
    if (!platform || preview) return;
    let active = true;
    request
      .getTranscriptionConfig({})
      .then(({ nativeAvailable, ...values }) => {
        if (!active) return;
        const current = { ...defaults, ...omitNullishEntries(values) };
        setConfig(current);
        setSaved(current);
        setNativeAvailable(nativeAvailable);
      })
      .catch(() => {
        if (active)
          setError(
            "Couldn’t load speech settings. Reopen Settings to try again.",
          );
      });
    return () => {
      active = false;
    };
  }, [platform, preview, request]);

  const native = nativeAvailable && saved?.useNative;
  const api = !nativeAvailable || !config.useNative;
  const destination = serviceHost(config.apiBaseUrl);
  const invalid = api && Boolean(config.apiKey.trim()) && !apiReady(config);
  const disabled =
    !platform || desktop.pending || busy || saving || !desktop.accelerator;
  const conflict =
    !preview &&
    !desktop.pending &&
    Boolean(desktop.accelerator) &&
    (!desktop.shortcutAvailable ||
      desktop.meetingShortcutAvailable === false ||
      Boolean(desktop.error?.toLowerCase().includes("shortcut")));
  const dirty = saved !== config;
  const setupHint = !desktop.shortcutEnabled
    ? "Turn on the global shortcut first."
    : !saved
    ? "Check speech settings below."
    : dirty
    ? "Save or cancel your speech changes first."
    : !native && !apiReady(saved)
    ? "Add an API key in Speech recognition."
    : null;

  function edit(update: Partial<TranscriptionConfig>) {
    setError(null);
    setSavedNotice(false);
    setConfig({ ...config, ...update });
  }

  async function save() {
    setSaving(true);
    setError(null);
    const result = await request
      .setTranscriptionConfig(config)
      .catch(() => null);
    if (result?.success) {
      if (enabled && api && !apiReady(config)) setEnabled(false);
      setSaved(config);
      setSavedNotice(true);
    } else {
      setError("Couldn’t save speech settings. Try again.");
    }
    setSaving(false);
  }

  return (
    <section
      className="mx-auto w-full max-w-[41rem] px-5 pt-8 pb-4 sm:px-8"
      aria-labelledby="settings-title"
    >
      <h2
        id="settings-title"
        className="mb-4 text-2xl font-semibold tracking-tight"
      >
        Settings
      </h2>
      {preview && (
        <p className="mb-2 text-[13px] leading-5 text-muted-foreground">
          Try key combinations here. Global shortcuts and dictation require the
          desktop app.
        </p>
      )}
      <div className="divide-y divide-border">
        <SettingRow
          id="global-shortcut"
          label="Global shortcut"
          hint={
            enabled && !preview
              ? "Press once to dictate, again to insert."
              : "Start and stop recording from any app."
          }
          checked={desktop.shortcutEnabled}
          disabled={disabled || preview}
          onChange={desktop.setGlobalShortcut}
        >
          <ShortcutEditor
            desktop={desktop}
            target="recording"
            mac={mac}
            disabled={disabled}
          />
        </SettingRow>
        <SettingRow
          id="dictation"
          label="Dictation"
          checked={!preview && enabled}
          disabled={disabled || preview || (!enabled && Boolean(setupHint))}
          onChange={setEnabled}
          hint={
            <>
              Insert microphone speech into the focused text field.
              {!preview && saved && (native || apiReady(saved)) && (
                <>
                  {" "}
                  {native
                    ? "Uses Apple speech recognition."
                    : `Audio goes to ${serviceHost(saved.apiBaseUrl)}.`}{" "}
                  Recordings stay in Library until deleted.
                </>
              )}
              {!preview && setupHint && (
                <span className="block">{setupHint}</span>
              )}
            </>
          }
        />
        <SettingRow
          id="meeting-shortcut"
          label="Meeting shortcut"
          hint={
            preview || (enabled && desktop.shortcutEnabled)
              ? "Switch from dictation to a meeting without inserting text."
              : "Enable dictation to switch to a meeting mid-recording."
          }
          checked={Boolean(desktop.meetingShortcutEnabled)}
          disabled={
            disabled ||
            preview ||
            (!desktop.meetingShortcutEnabled &&
              (!desktop.shortcutEnabled || !enabled))
          }
          onChange={desktop.setMeetingShortcut}
        >
          <ShortcutEditor
            desktop={desktop}
            target="meeting"
            mac={mac}
            disabled={disabled}
          />
        </SettingRow>
      </div>
      <PermissionHelp platform={platform} conflict={conflict} />
      {!preview && !saved && (
        <p role="status" className="py-4 text-sm text-muted-foreground">
          {error || "Loading speech settings…"}
        </p>
      )}
      {saved && (
        <details className="group border-t border-border">
          <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <span className="shrink-0">Speech recognition</span>
            <span className="ml-auto truncate text-xs font-normal text-muted-foreground">
              {dirty
                ? "Unsaved changes"
                : native
                ? "Apple"
                : apiReady(saved)
                ? serviceHost(saved.apiBaseUrl)
                : "Set up API"}
            </span>
            <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
          </summary>
          <fieldset
            disabled={busy || saving}
            className="grid min-w-0 gap-4 py-2 sm:grid-cols-2"
          >
            {nativeAvailable && (
              <div className="flex items-center justify-between sm:col-span-2">
                <label htmlFor="native-speech" className="text-sm">
                  Use Apple speech recognition
                </label>
                <Switch
                  id="native-speech"
                  checked={config.useNative}
                  onCheckedChange={(useNative) => edit({ useNative })}
                />
              </div>
            )}
            {api && (
              <>
                <Field
                  label="API key"
                  secret
                  value={config.apiKey}
                  onChange={(apiKey) => edit({ apiKey })}
                />
                <Field
                  label="API base URL"
                  value={config.apiBaseUrl}
                  onChange={(apiBaseUrl) => edit({ apiBaseUrl })}
                />
                <Field
                  label="Model"
                  value={config.model}
                  onChange={(model) => edit({ model })}
                />
              </>
            )}
            <Field
              label="Language"
              value={config.language}
              onChange={(language) => edit({ language })}
            />
            {config.apiKey.trim() && (
              <p className="wrap-anywhere text-[13px] text-muted-foreground sm:col-span-2">
                {api
                  ? `Transcription sends audio to ${
                      destination ?? "the configured API"
                    }.`
                  : `Library transcription may use ${
                      destination ?? "your API"
                    } if Apple speech recognition is unavailable. Dictation uses Apple only.`}
              </p>
            )}
            {(invalid || error) && (
              <p
                role="alert"
                className="text-sm text-destructive sm:col-span-2"
              >
                {invalid
                  ? "Enter an HTTP or HTTPS service URL and a model."
                  : error}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 sm:col-span-2">
              {savedNotice && (
                <span role="status" className="mr-auto text-sm text-playback">
                  Saved
                </span>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={!dirty || saving}
                onClick={() => {
                  setConfig(saved);
                  setError(null);
                }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!dirty || invalid || saving || busy}
                onClick={save}
              >
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          </fieldset>
        </details>
      )}
    </section>
  );
}

function Field({
  label,
  value,
  onChange,
  secret,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  secret?: boolean;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-[13px] text-muted-foreground">
      {label}
      <input
        type={secret ? "password" : "text"}
        value={value}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 rounded-md border border-muted-foreground/60 bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      />
    </label>
  );
}
