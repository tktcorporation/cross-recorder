import { useCallback, useEffect, useState } from "react";
import type { DesktopControls } from "../../hooks/useDesktopControls.js";
import { useDictationStore } from "../../stores/dictationStore.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { Button } from "../ui/button.js";
import { Switch } from "../ui/switch.js";
import { useRpc } from "../../hooks/useRpc.js";
import { omitNullishEntries } from "@/lib/utils.js";
import type { TranscriptionConfig } from "@shared/types.js";

/**
 * アプリ設定パネル。サイドバーヘッダーの歯車アイコンから展開される。
 *
 * 背景: 文字起こし設定（API キー、モデル等）をサイドバー内の専用パネルで管理する。
 * 以前は ExpandedPlayer 内にインラインで表示していたが、
 * 録音に紐づかないアプリ全体の設定であるため独立パネルに移動した。
 *
 * 呼び出し元: LibrarySidebar（設定ボタンから表示）
 */
type Props = {
  onClose: () => void;
  desktop: DesktopControls;
};

// Render only the host, never credentials or query strings from a custom URL.
function serviceHost(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.host : null;
  } catch {
    return null;
  }
}

export function SettingsPanel({ desktop, onClose }: Props) {
  const platform = useRecordingStore((s) => s.platform);
  const enabled = useDictationStore((s) => s.enabled);
  const setEnabled = useDictationStore((s) => s.setEnabled);
  const busy = useDictationStore((s) => s.phase !== "idle");
  const [saved, setSaved] = useState<TranscriptionConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { request } = useRpc();
  const [config, setConfig] = useState<TranscriptionConfig>({
    apiKey: "",
    apiBaseUrl: "https://api.openai.com/v1",
    model: "whisper-1",
    language: "ja",
    useNative: true,
  });
  const [nativeAvailable, setNativeAvailable] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    request
      .getTranscriptionConfig({})
      .then((res) => {
        const { nativeAvailable: available, ...configValues } = res;
        // フィールドが欠けている、または null のレスポンス（初回起動時や
        // 旧スキーマ由来の設定ファイルなど）でも input を uncontrolled に
        // しないよう、undefined/null のフィールドは上書きせず既定値を残す。
        const current = { ...config, ...omitNullishEntries(configValues) };
        setConfig(current);
        setSaved(current);
        setNativeAvailable(available);
      })
      .catch((err) => {
        console.error("Failed to load transcription config:", err);
        setError(
          "Couldn’t load speech settings. Reopen Settings to try again.",
        );
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      const { success } = await request.setTranscriptionConfig(config);
      if (success) {
        if (
          enabled &&
          !(nativeAvailable && config.useNative) &&
          (!config.apiKey.trim() ||
            !config.model.trim() ||
            !serviceHost(config.apiBaseUrl))
        )
          setEnabled(false);
        onClose();
      } else {
        setError("Couldn’t save. Check the speech settings and try again.");
      }
    } catch (err) {
      console.error("Failed to save transcription config:", err);
      setError("Couldn’t save. Check the speech settings and try again.");
    } finally {
      setSaving(false);
    }
  }, [config, enabled, nativeAvailable, onClose, request, setEnabled]);

  if (!saved)
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {error || "Loading speech settings…"}
      </p>
    );

  const showApiSettings = !config.useNative || !nativeAvailable;
  const native = nativeAvailable && saved.useNative;
  const service = serviceHost(saved.apiBaseUrl);
  const destination = serviceHost(config.apiBaseUrl);
  const apiReady = Boolean(saved.apiKey.trim() && saved.model.trim() && service);
  const setupHint = !desktop.shortcutEnabled
    ? "Enable the global shortcut first."
    : saved !== config
    ? enabled
      ? "Save to use these changes for dictation."
      : "Save your speech settings before enabling dictation."
    : !native && !apiReady
    ? "Add an API key, a valid service URL and a model below, then save."
    : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor="dictation" className="text-sm font-medium">
          Dictation
        </label>
        <Switch
          id="dictation"
          aria-describedby="dictation-help"
          disabled={
            busy || saving || desktop.pending || (!enabled && Boolean(setupHint))
          }
          checked={enabled}
          onCheckedChange={setEnabled}
        />
      </div>
      <div
        id="dictation-help"
        className="space-y-2 text-xs leading-relaxed text-muted-foreground"
      >
        <p>
          The shortcut records only your microphone. Press it again to insert
          text in the original field. The record button still uses your selected
          sources.
        </p>
        <p className="wrap-break-word text-foreground">
          {native
            ? "Dictation uses only macOS Speech Recognition."
            : "Uses the transcription API."}
          {!native &&
            saved.apiKey.trim() &&
            ` Audio is sent to ${service || "the configured API"}.`}
          {" WAV files stay in your library until deleted."}
        </p>
        <p>
          {platform === "darwin"
            ? "In Privacy & Security, allow Microphone, Accessibility and Speech Recognition."
            : platform === "win32"
            ? "Allow microphone access. Automatic insertion supports standard Edit and RichEdit fields."
            : "Allow microphone access. Insertion requires AT-SPI, python3-gi and gir1.2-atspi-2.0."}
        </p>
        {setupHint && <p className="text-amber-300">{setupHint}</p>}
      </div>

      <h3 className="mt-1 border-t border-border pt-4 text-xs font-semibold uppercase tracking-[0.14em] text-foreground/80">
        Transcription
      </h3>

      {/* ネイティブ文字起こし切り替え（macOS のみ表示） */}
      {nativeAvailable && (
        <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2.5">
          <div className="flex flex-col gap-0.5">
            <span className="text-xs font-medium text-foreground">
              Native (macOS)
            </span>
            <span className="text-[11px] text-muted-foreground">
              Uses Speech Recognition
            </span>
          </div>
          <Switch
            aria-label="Native macOS speech recognition"
            checked={config.useNative}
            onCheckedChange={(checked) =>
              setConfig((c) => ({ ...c, useNative: checked }))
            }
          />
        </div>
      )}

      {/* API 設定（ネイティブ無効時 or 非 macOS で表示） */}
      {showApiSettings && (
        <>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">API Key</span>
            <input
              type="password"
              value={config.apiKey}
              onChange={(e) =>
                setConfig((c) => ({ ...c, apiKey: e.target.value }))
              }
              placeholder="sk-..."
              className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground transition-colors placeholder:text-muted-foreground/50 hover:border-elevated focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">API Base URL</span>
            <input
              type="text"
              value={config.apiBaseUrl}
              onChange={(e) =>
                setConfig((c) => ({ ...c, apiBaseUrl: e.target.value }))
              }
              className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground transition-colors placeholder:text-muted-foreground/50 hover:border-elevated focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Model</span>
            <input
              type="text"
              value={config.model}
              onChange={(e) =>
                setConfig((c) => ({ ...c, model: e.target.value }))
              }
              className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground transition-colors placeholder:text-muted-foreground/50 hover:border-elevated focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
        </>
      )}

      <label className="flex w-20 flex-col gap-1">
        <span className="text-xs text-muted-foreground">Language</span>
        <input
          type="text"
          value={config.language}
          onChange={(e) =>
            setConfig((c) => ({ ...c, language: e.target.value }))
          }
          placeholder="ja"
          className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground transition-colors placeholder:text-muted-foreground/50 hover:border-elevated focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>

      {nativeAvailable && config.useNative && config.apiKey.trim() && (
        <p className="wrap-break-word text-xs text-muted-foreground">
          Library transcription may use {destination || "your API"} if macOS
          Speech Recognition is unavailable. Dictation stays in native mode.
        </p>
      )}
      {showApiSettings && config.apiKey.trim() && !destination && (
        <p role="alert" className="text-xs text-destructive">Enter an HTTP or HTTPS service URL.</p>
      )}
      {showApiSettings && config.apiKey.trim() && destination && (
        <p className="wrap-break-word text-xs text-muted-foreground">
          Audio will be sent to{" "}
          {destination || "the configured API"}
          .
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" onClick={handleSave} disabled={saving || busy}>
          {saving ? "Saving..." : "Save"}
        </Button>
      </div>
    </div>
  );
}
