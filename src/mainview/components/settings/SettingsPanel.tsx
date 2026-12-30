import { useEffect, useState, useRef, type ReactNode } from "react";
import type { TranscriptionConfig } from "@shared/types.js";
import {
  apiReady,
  appleLanguageError,
  defaults,
  serviceHost,
  setupStatus,
  speechAction,
  speechConfig,
} from "./setupStatus.js";
import { useMicrophonePermission } from "./useSetupStatus.js";
import { MicrophoneHelp } from "./MicrophoneHelp.js";
import { DesktopExit } from "./DesktopExit.js";
import type { DesktopControls } from "../../hooks/useDesktopControls.js";
import { useRpc } from "../../hooks/useRpc.js";
import { useDictationStore } from "../../stores/dictationStore.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { Button } from "../ui/button.js";
import { ChevronDownIcon } from "../ui/icons.js";
import { Switch } from "../ui/switch.js";
import { DictionaryEditor } from "./DictionaryEditor.js";
import { DictationAccess } from "./DictationAccess.js";
import { DictationTest } from "./DictationTest.js";
import { DEFAULT_HOLD, DEFAULT_HANDS_FREE, formatShortcut } from "@shared/shortcuts.js";
import { PermissionHelp } from "./PermissionHelp.js";
import { ShortcutEditor } from "./ShortcutEditor.js";
import { SpeechTranscriberAvailability } from "./SpeechTranscriberAvailability.js";
import { correctionLanguage, notifyCorrectionSettings } from "../../lib/dictationPreferences.js";
import { languages } from "../../lib/speechLanguages.js";

const speechSelect = "min-h-10 w-full min-w-0 rounded-md border border-muted-foreground/60 bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring";

function SettingRow({
  id,
  label,
  hint,
  checked,
  disabled,
  onChange,
  children,
  setup,
  compact,
}: {
  id: string;
  label: ReactNode;
  hint: ReactNode;
  checked: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
  children?: ReactNode;
  setup?: boolean;
  compact?: boolean;
}) {
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-y-1 ${compact ? "" : "py-3 @lg:py-4"}`}>
      <label
        htmlFor={id}
        className={`wrap-anywhere ${hint ? "" : "@lg:row-span-2"} ${setup ? "text-lg font-semibold" : "text-sm font-medium"}`}
      >
        {label}
      </label>
      {hint && <p
        id={id + "-help"}
        className="col-span-3 row-start-2 wrap-anywhere text-[13px] leading-5 text-muted-foreground @lg:col-span-1"
      >
        {hint}
      </p>}
      {children && (
        <div className="col-span-3 row-start-3 @2xs:col-span-1 @2xs:col-start-2 @2xs:row-start-1 @2xs:ml-2 @lg:row-span-2 @lg:ml-5">
          {children}
        </div>
      )}
      <Switch
        id={id}
        className="col-start-3 row-start-1 ml-3 @lg:row-span-2 @lg:ml-5"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-describedby={hint ? id + "-help" : undefined}
      />
    </div>
  );
}

const steps = ["Speech", "Shortcut", "Dictation", "Test"];
const titles = [
  "Choose speech recognition",
  "Choose a dictation shortcut",
  "Turn on dictation",
  "Try your first dictation",
];

export function SettingsPanel({
  desktop,
  setup = false,
}: {
  desktop: DesktopControls;
  setup?: boolean;
}) {
  const [chosenStep, setStep] = useState<number | null>(null);
  const [tested, setTested] = useState(false);
  const [reload, setReload] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const modelSelect = useRef<HTMLSelectElement>(null);
  const platform = useRecordingStore((s) => s.platform);
  const enabled = useDictationStore((s) => s.enabled);
  const setDictationEnabled = useDictationStore((s) => s.setEnabled);
  function setEnabled(value: boolean) {
    if (!value && (desktop.globeEnabled || desktop.globeAvailable === false)) {
      // A failed restore can still have a saved opt-in.
      desktop.setGlobeShortcut(false);
    }
    setDictationEnabled(value);
  }
  const busy = useDictationStore((s) => s.phase !== "idle");
  const [saved, setSaved] = useState<TranscriptionConfig | null>(null);
  const [config, setConfig] = useState(defaults);
  const [speechOpen, setSpeechOpen] = useState(false);
  const [custom, setCustom] = useState(false);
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
        const current = speechConfig(values);
        setConfig(current);
        setSaved(current);
        setNativeAvailable(nativeAvailable);
      })
      .catch(() => {
        if (active) setError("Couldn’t load speech settings.");
      });
    return () => {
      active = false;
    };
  }, [platform, preview, request, reload]);

  const native = nativeAvailable && saved?.useNative;
  const api = !nativeAvailable || !config.useNative;
  const destination = serviceHost(config.apiBaseUrl);
  const customLanguage =
    custom ||
    (config.language !== "" &&
      !languages.some(([code]) => code === config.language));
  const languageError = !api ? appleLanguageError(config)
    : !config.language.trim() && customLanguage ? "Enter a language code or choose Detect automatically." : null;
  const invalid =
    Boolean(languageError) ||
    (api && Boolean(config.apiKey.trim()) && !apiReady(config));
  const disabled =
    !platform || desktop.pending || busy || saving || !desktop.accelerator;
  const conflict =
    !preview &&
    !desktop.pending &&
    Boolean(desktop.accelerator) &&
    (!desktop.shortcutAvailable ||
      (!setup && (desktop.meetingShortcutAvailable === false || desktop.pasteLastShortcutAvailable === false)) ||
      Boolean(desktop.error?.toLowerCase().includes("shortcut")));
  const windowTermsChanged = (saved?.windowTerms === true) !== (config.windowTerms === true);
  const reactivatingWindowTerms = saved?.useNative === false && config.windowTerms === true;
  const speechTranscriber = config.speechTranscriber === true;
  const modelChanged = (saved?.speechTranscriber === true) !== speechTranscriber;
  const checkModel = speechTranscriber && !languageError && (setup || speechOpen);
  // Older API settings on Windows/Linux kept the hidden Apple default. Let
  // the user confirm the displayed service even without changing the key.
  const confirmApi = !nativeAvailable && config.useNative && apiReady(config);
  const dirty = saved !== null && (
    windowTermsChanged || modelChanged || saved.useNative !== config.useNative ||
    saved.language !== config.language || saved.apiKey !== config.apiKey ||
    saved.apiBaseUrl !== config.apiBaseUrl || saved.model !== config.model
  );
  const { microphone, nativeMic, recordingMicrophone } = useMicrophonePermission(
    Boolean(platform), setup ? "shortcut" : "recorder",
  );
  const permissionHelp = (
    <PermissionHelp
      platform={platform}
      desktop={desktop}
      conflict={conflict}
      microphone={recordingMicrophone}
      appleSpeech={saved ? Boolean(native) : undefined}
    />
  );
  const speech = saved
    ? speechAction(saved, nativeAvailable)
    : "Check speech settings";
  const status = setupStatus(speech, desktop, enabled, microphone);
  const macControls = platform === "darwin";
  const setupHint =
    dirty && saved
      ? "Save or cancel your speech changes first."
      : !saved
      ? "Check speech settings below."
      : speech
      ? speech + " in Speech recognition."
      : macControls && status.shortcut === "Enable global shortcut"
      ? "Enable a shortcut below."
      : status.shortcut
      ? status.shortcut + "."
      : null;
  const loading = !platform || (!preview && !saved && !error);
  const firstStep = preview || (saved && dirty) ? 0 : status.step;
  const step = chosenStep ?? firstStep;
  const blocked = !preview && status.blocked;
  const canStart = !loading && !desktop.pending;
  useEffect(() => {
    if (!setup || blocked) {
      setStep(null);
      return;
    }
    // Pin the initial step: changing a switch must not move focus away from it.
    if (chosenStep === null && canStart) setStep(firstStep);
  }, [setup, chosenStep, blocked, canStart, firstStep]);
  useEffect(() => {
    if (setup && !blocked && chosenStep !== null && chosenStep !== 3)
      heading.current?.focus();
  }, [setup, chosenStep, blocked]);
  useEffect(() => {
    setTested(false);
  }, [desktop.accelerator, desktop.shortcutEnabled, desktop.globeEnabled, desktop.holdAccelerator, desktop.handsFreeAccelerator, enabled, saved]);

  const speechLoading = error ? (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <p role="alert">{error}</p>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          setError(null);
          setReload((value) => value + 1);
        }}
      >
        Retry
      </Button>
    </div>
  ) : (
    <p role="status" className="py-4 text-sm text-muted-foreground">
      Loading speech settings…
    </p>
  );

  function edit(update: Partial<TranscriptionConfig>) {
    setError(null);
    setSavedNotice(false);
    setConfig({ ...config, ...update });
  }

  async function save() {
    setSaving(true);
    setError(null);
    const selection = confirmApi ? { ...config, useNative: false } : config;
    const result = await request
      .setTranscriptionConfig(selection)
      .catch(() => null);
    if (result?.success) {
      notifyCorrectionSettings({ language: correctionLanguage(selection, nativeAvailable) });
      if (enabled && api && !apiReady(selection)) setEnabled(false);
      setConfig(selection);
      setSaved(selection);
      setSavedNotice(true);
    } else {
      setError("Couldn’t save speech settings. Try again.");
    }
    setSaving(false);
    return Boolean(result?.success);
  }

  const [showAdditional, setShowAdditional] = useState(false);
  const dictationModes = macControls && (enabled || setup);
  const paired = dictationModes && desktop.globeEnabled;
  const needsShortcut = !dictationModes
    ? "Requires the global shortcut."
    : paired
    ? "Enable the additional shortcut under Hands-free (…)."
    : "Enable Hands-free.";
  const showConflict = paired && (!desktop.shortcutAvailable || !desktop.accelerator || conflict);
  const expanded = Boolean(showAdditional || showConflict);
  const moreShortcuts = (
    <Button
      variant="ghost"
      size="icon"
      className="h-8 w-10"
      aria-label="More hands-free shortcuts"
      title="More hands-free shortcuts"
      aria-expanded={expanded}
      aria-controls="more-hands-free-shortcuts"
      disabled={showConflict}
      onClick={() => setShowAdditional(!expanded)}
    >
      <svg aria-hidden viewBox="0 0 24 24" fill="currentColor" className="size-5">
        <circle cx="5" cy="12" r="2" />
        <circle cx="12" cy="12" r="2" />
        <circle cx="19" cy="12" r="2" />
      </svg>
    </Button>
  );
  const shortcutRow = (
    <SettingRow
      setup={setup && !macControls}
      compact={macControls}
      id="global-shortcut"
      label={paired
        ? <span className="text-[13px] text-muted-foreground">Additional <span className="sr-only">hands-free </span>shortcut</span>
        : dictationModes ? "Hands-free" : setup ? "Enable shortcut" : "Global shortcut"}
      hint={
        setup && conflict
          ? "Shortcut unavailable. Select the keys and press a different combination."
          : setup && !desktop.accelerator
          ? "Restart Cross Recorder to reconnect desktop controls."
          : dictationModes
          ? paired ? null : "Press again to stop."
          : enabled && !preview
          ? "Press to dictate, then again to insert."
          : "Start or stop recording in any app."
      }
      checked={desktop.shortcutEnabled}
      disabled={disabled || preview}
      onChange={desktop.setGlobalShortcut}
    >
      <div className="flex items-center gap-1">
        {dictationModes && !paired && moreShortcuts}
        <ShortcutEditor desktop={desktop} target="recording" mac={mac} disabled={disabled} />
      </div>
    </SettingRow>
  );
  const holdKey = desktop.holdAccelerator ?? DEFAULT_HOLD;
  const handsFreeKey = desktop.handsFreeAccelerator ?? DEFAULT_HANDS_FREE;
  const holdWarning = desktop.globeAvailable === false
    ? setup ? "Try Hold again, or use Hands-free." : "Check Accessibility access, then try again."
    : !enabled && !setup
    ? "Turn on dictation to use Hold."
    : null;
  const pairedEditor = (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-y-1">
      <div className="col-span-2 @2xs:col-span-1">
        {paired ? (
          <>
            <p className="text-sm font-medium">Hands-free</p>
            <p className="wrap-anywhere text-[13px] leading-5 text-muted-foreground">
              {holdKey === DEFAULT_HOLD && handsFreeKey === DEFAULT_HANDS_FREE
                ? "Fn to stop." : "Press again to stop."}
              {desktop.shortcutEnabled && !expanded && ` Also ${formatShortcut(desktop.accelerator, true)}.`}
            </p>
          </>
        ) : <p className="text-[13px] font-medium text-muted-foreground">With Hold</p>}
      </div>
      <div className="col-span-3 row-start-2 @2xs:col-span-1 @2xs:col-start-2 @2xs:row-start-1 @2xs:ml-2 @lg:ml-5">
        <ShortcutEditor desktop={desktop} target="handsFree" mac disabled={disabled} />
      </div>
      <div className="col-start-3 row-start-1 ml-3 w-10 @lg:ml-5">{paired && moreShortcuts}</div>
    </div>
  );
  const additionalRow = (
    <div id="more-hands-free-shortcuts" hidden={!expanded} className="relative pl-6">
      <span aria-hidden className="absolute -top-1 left-1 h-5 w-3 rounded-bl-md border-b border-l border-muted-foreground/50" />
      {expanded && (paired ? shortcutRow : pairedEditor)}
    </div>
  );
  const shortcutRows = macControls ? (
    <div className="grid gap-3 pb-4">
      <SettingRow
        compact
        id="globe-shortcut"
        label="Hold"
        hint={holdWarning}
        checked={Boolean(desktop.globeEnabled)}
        disabled={disabled}
        onChange={(value) => {
          setShowAdditional(false);
          desktop.setGlobeShortcut(value);
        }}
      >
        <div className="flex items-center gap-1">
          {!dictationModes && moreShortcuts}
          <ShortcutEditor desktop={desktop} target="hold" mac disabled={disabled} />
        </div>
      </SettingRow>
      {!dictationModes && additionalRow}
      {paired ? pairedEditor : shortcutRow}
      {dictationModes && additionalRow}
    </div>
  ) : shortcutRow;
  const dictationRow = (
    <SettingRow
      setup={setup}
      id="dictation"
      label={setup ? "Enable dictation" : "Dictation"}
      checked={!preview && enabled}
      disabled={disabled || preview || (!enabled && Boolean(setupHint))}
      onChange={setEnabled}
      hint={
        <>
          {!preview && setupHint && (
            <span className="font-medium text-foreground">{setupHint} </span>
          )}
          {(preview || enabled || !setupHint) &&
            (setup
              ? "The shortcut uses your mic to insert text in the active field."
              : mac && !preview
              ? "Inserts text at the cursor."
              : "Inserts speech in the focused field.")}
          {!preview && saved && (native || apiReady(saved)) && (
            <>
              {" "}
              {native ? (macControls && !setup ? "" : "Uses Apple speech recognition. ")
                : `Audio goes to ${serviceHost(saved.apiBaseUrl)}. `}
              {mac ? "Transcripts" : "Recordings"} stay in Library until deleted.
            </>
          )}
        </>
      }
    />
  );
  const languageField = (
    <>
      <div className="flex min-w-0 flex-col gap-1.5 text-[13px] text-muted-foreground">
        <label htmlFor="speech-language">Language</label>
        <select
          id="speech-language"
          value={customLanguage ? "custom" : config.language}
          onChange={({ target }) => {
            const other = target.value === "custom";
            setCustom(other);
            if (!other) edit({ language: target.value });
          }}
          aria-invalid={Boolean(languageError) && !customLanguage}
          aria-describedby={languageError ? "language-error" : undefined}
          className={speechSelect}
        >
          {languages.map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
          {api ? (
            <option value="">Detect automatically</option>
          ) : (
            !config.language && (
              <option value="" disabled>
                Choose a language
              </option>
            )
          )}
          <option value="custom">Custom language code</option>
        </select>
      </div>
      {customLanguage && (
        <label className="flex min-w-0 flex-col gap-1.5 text-[13px] text-muted-foreground">
          Language code
          <input
            autoComplete="off"
            spellCheck={false}
            value={config.language}
            placeholder="e.g. en-GB"
            aria-invalid={Boolean(languageError)}
            aria-describedby={languageError ? "language-error" : undefined}
            onChange={({ target }) => {
              // Keep editing even if an intermediate prefix matches a preset.
              setCustom(true);
              edit({ language: target.value });
            }}
            className="min-h-10 min-w-0 rounded-md border border-muted-foreground/60 bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          />
        </label>
      )}
      {languageError && (
        <p
          id="language-error"
          role="alert"
          className="text-sm text-destructive sm:col-span-2"
        >
          {languageError}
        </p>
      )}
    </>
  );
  // Moving a Mac configuration to another platform is not consent to upload audio.
  const chooseService = !nativeAvailable && config.useNative && speechTranscriber;
  const speechFields = saved && (chooseService ? (
    <div className="flex flex-wrap items-center justify-between gap-3 py-2">
      <p className="text-sm text-muted-foreground">SpeechTranscriber requires a Mac.</p>
      <Button size="sm" variant="secondary" disabled={busy || saving} onClick={() => edit({ useNative: false })}>
        Set up Whisper API
      </Button>
    </div>
  ) : (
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
            // A hidden Apple-only draft must not be saved with API settings.
            onCheckedChange={(useNative) => edit({
              useNative, windowTerms: saved.windowTerms, speechTranscriber: saved.speechTranscriber,
            })}
          />
        </div>
      )}
      {macControls && !api && (!setup || windowTermsChanged || reactivatingWindowTerms) && (
        <div className="sm:col-span-2">
          <SettingRow
            compact
            id="window-terms"
            label="Use window title hints"
            hint="When dictation starts, use up to 3 terms from the active window title for on-device recognition only. Requires Accessibility access."
            checked={config.windowTerms === true}
            disabled={busy || saving}
            onChange={(windowTerms) => edit({ windowTerms })}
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
      {languageField}
      {macControls && !api && (!setup || modelChanged) && (
        <>
          <div className="flex min-w-0 flex-col gap-1.5 text-[13px] text-muted-foreground">
            <label htmlFor="dictation-model">Dictation model</label>
            <select
              ref={modelSelect}
              id="dictation-model"
              value={speechTranscriber ? "speechTranscriber" : "standard"}
              onChange={({ target }) => edit({ speechTranscriber: target.value === "speechTranscriber" })}
              aria-describedby={checkModel ? "dictation-model-status" : undefined}
              className={speechSelect}
            >
              <option value="standard">Standard</option>
              <option value="speechTranscriber">SpeechTranscriber</option>
            </select>
          </div>
          {checkModel && (
            <SpeechTranscriberAvailability
              key={config.language}
              language={config.language}
              onAction={() => modelSelect.current?.focus({ preventScroll: true })}
            />
          )}
        </>
      )}
      {setup && (
        <p className="wrap-anywhere text-[13px] leading-5 text-muted-foreground sm:col-span-2">
          {api
            ? `Dictation sends microphone audio to ${
                destination || "your API provider"
              }. An API key is required.`
            : "Dictation uses Apple only. No API key is needed."}
        </p>
      )}
      {api && config.apiKey.trim() && !setup && (
        <p className="wrap-anywhere text-[13px] text-muted-foreground sm:col-span-2">
          Transcription sends audio to {destination ?? "the configured API"}.
        </p>
      )}
      {!languageError && (invalid || error) && (
        <p role="alert" className="text-sm text-destructive sm:col-span-2">
          {invalid ? "Enter an HTTP or HTTPS service URL and a model." : error}
        </p>
      )}
      {!setup && (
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
              setCustom(false);
              setConfig(saved);
              setError(null);
            }}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={(!dirty && !confirmApi) || invalid || saving || busy}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : confirmApi && !dirty ? "Use Whisper API" : "Save"}
          </Button>
        </div>
      )}
    </fieldset>
  ));

  if (setup) {
    if (blocked) return <MicrophoneHelp platform={platform} />;
    if (chosenStep === null)
      return <div className="mx-auto max-w-[41rem] p-8">{speechLoading}</div>;
    const completed = [...status.completed, tested && status.step === 3];
    const ready =
      step === 0
        ? !languageError && (preview || (saved && (!api || apiReady(config))))
        : preview || (step === 1 ? status.completed[1] : enabled && !setupHint);
    const needsSave = !preview && step === 0 && (dirty || confirmApi);
    const hold = Boolean(desktop.globeEnabled && !desktop.shortcutEnabled);
    const chord = formatShortcut(hold ? holdKey : desktop.accelerator, mac);
    async function advance() {
      if (step === 3) {
        window.dispatchEvent(new Event("show-recorder"));
        return;
      }
      if (needsSave && !(await save())) return;
      if (preview) setStep(step + 1);
      else setStep(!status.completed[1] ? 1 : !enabled ? 2 : 3);
    }
    return (
      <section
        className="@container mx-auto w-full max-w-[41rem] px-5 py-8 sm:px-8"
        aria-labelledby="settings-title"
      >
        <h2
          id="settings-title"
          className="text-2xl font-semibold tracking-tight"
        >
          Set up dictation
        </h2>
        <ol aria-label="Setup progress" className="my-6 flex gap-2">
          {steps.map((name, i) => {
            const done = !preview && completed[i];
            const reachable =
              preview || (i <= status.step && (!dirty || i === 0));
            return (
              <li key={name} className="min-w-0 flex-1">
                <button
                  type="button"
                  aria-current={step === i ? "step" : undefined}
                  disabled={busy || saving || desktop.pending || !reachable}
                  onClick={() => setStep(i)}
                  className={`flex min-h-9 w-full items-center gap-1 border-t-2 text-xs font-medium focus-visible:outline-ring ${
                    step === i
                      ? "border-playback text-playback"
                      : "border-border text-muted-foreground enabled:hover:text-foreground"
                  }`}
                >
                  {done && (
                    <>
                      <span aria-hidden className="text-playback">
                        ✓
                      </span>
                      <span className="sr-only">Complete </span>
                    </>
                  )}
                  {name}
                </button>
              </li>
            );
          })}
        </ol>
        <h3
          ref={heading}
          tabIndex={-1}
          className="sr-only"
        >
          <span className="sr-only">Step {step + 1} of 4. </span>
          {titles[step]}
        </h3>
        {step === 0 && !preview && (
          <p className="mb-3 text-sm text-muted-foreground">
            {nativeAvailable
              ? "Turn off Apple speech recognition to use a speech API."
              : "Connect an OpenAI-compatible speech API."}
          </p>
        )}
        {preview && step !== 3 && (
          <p className="mb-3 border-l-2 border-playback pl-3 text-[13px] text-muted-foreground">
            Browser preview · These choices aren’t saved.
          </p>
        )}
        {step === 0 && preview && (
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            {languageField}
          </div>
        )}
        {step === 0 && !preview && (speechFields || speechLoading)}
        {step === 1 && shortcutRows}
        {step === 1 && macControls && desktop.globeAvailable === false && (
          <DictationAccess hold />
        )}
        {step === 2 && dictationRow}
        {step === 3 && macControls && (
          <DictationAccess nativeMic={nativeMic} appleSpeech={Boolean(native)} />
        )}
        {step === 3 && (
          <DictationTest
            chord={chord}
            hold={hold}
            promptForMic={microphone === "prompt"}
            preview={preview}
            platform={platform}
            onTested={setTested}
          />
        )}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border py-4">
          {step === 0 ? (
            <Button
              variant="ghost"
              disabled={busy || saving || !saved || !dirty}
              className={saved && dirty ? "" : "invisible"}
              onClick={() => {
                setCustom(false);
                if (saved) setConfig(saved);
                setError(null);
              }}
            >
              Discard
            </Button>
          ) : (
            <Button
              variant="ghost"
              disabled={busy || saving || desktop.pending}
              onClick={() => setStep(step - 1)}
            >
              Back
            </Button>
          )}
          <Button
            className="ml-auto"
            variant={step === 3 && macControls ? "secondary" : "default"}
            disabled={!ready || busy || saving || desktop.pending}
            onClick={() => void advance()}
          >
            {step === 3
              ? "Open recorder"
              : saving
              ? "Saving…"
              : needsSave
              ? "Save and continue"
              : "Continue"}
          </Button>
        </div>
        {!macControls && (step === 1 || step === 3) && permissionHelp}
      </section>
    );
  }

  return (
    <section
      className="@container mx-auto w-full max-w-[41rem] px-5 pt-5 pb-4 sm:px-8 sm:pt-8"
      aria-labelledby="settings-title"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2
          id="settings-title"
          className="text-2xl font-semibold tracking-tight"
        >
          Settings
        </h2>
        <Button
          variant="link"
          size="sm"
          className="h-auto min-h-8 whitespace-normal"
          disabled={saving || busy || !canStart}
          onClick={() => window.dispatchEvent(new Event("show-setup"))}
        >
          {!preview && dirty && saved
            ? "Review speech changes"
            : blocked
            ? status.action
            : preview || status.action
            ? "Set up dictation"
            : "Test dictation"}
          <span aria-hidden>→</span>
        </Button>
      </div>
      {preview && (
        <p className="mb-2 text-[13px] leading-5 text-muted-foreground">
          Preview only. Shortcuts and dictation require the desktop app.
        </p>
      )}
      <div className="divide-y divide-border">
        {macControls ? (
          <div role="group" aria-label="Dictation controls">
            {dictationRow}
            {shortcutRows}
          </div>
        ) : <>{shortcutRow}{dictationRow}</>}
        <SettingRow
          id="meeting-shortcut"
          label="Meeting shortcut"
          hint={
            preview || (enabled && desktop.shortcutEnabled)
              ? "Switch to a meeting without inserting text."
              : enabled
              ? needsShortcut
              : "Requires dictation."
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
        {platform === "darwin" && desktop.pasteLastAccelerator && (
          <SettingRow
            id="paste-last-shortcut"
            label="Paste last dictation"
            hint={desktop.shortcutEnabled
              ? "Paste the last dictation within 5 minutes."
              : needsShortcut}
            checked={Boolean(desktop.pasteLastShortcutEnabled)}
            disabled={disabled || (!desktop.pasteLastShortcutEnabled && !desktop.shortcutEnabled)}
            onChange={desktop.setPasteLastShortcut}
          >
            <ShortcutEditor desktop={desktop} target="pasteLast" mac={mac} disabled={disabled} />
          </SettingRow>
        )}
      </div>
      {permissionHelp}
      {!preview && !saved && speechLoading}
      {saved && (
        <details className="group border-t border-border" onToggle={(event) => setSpeechOpen(event.currentTarget.open)}>
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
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
          {speechFields}
        </details>
      )}
      <DictionaryEditor language={saved ? correctionLanguage(saved, nativeAvailable) : undefined} />
      {platform && !preview && <DesktopExit saving={saving} />}
    </section>
  );
}

function Field({
  label,
  value,
  onChange,
  secret,
}: {
  label: ReactNode;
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
