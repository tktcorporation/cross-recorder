import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useDictationStore } from "../stores/dictationStore.js";
import { useRecordingStore } from "../stores/recordingStore.js";
import type { TranscriptionResult } from "@shared/types.js";
import { useRpc } from "../hooks/useRpc.js";
import { ScrollArea } from "../components/ui/scroll-area.js";
import { RecordingCard } from "../components/library/RecordingCard.js";
import { Button } from "../components/ui/button.js";
import type { DesktopControls } from "../hooks/useDesktopControls.js";
import { Switch } from "../components/ui/switch.js";
import { ShortcutEditor } from "../components/settings/ShortcutEditor.js";
import { SettingsPanel } from "../components/settings/SettingsPanel.js";
import { SettingsIcon, FolderIcon } from "../components/ui/icons.js";
import { cn } from "@/lib/utils.js";

/**
 * 録音一覧を表示するサイドバー。広い画面では左側に常時表示される。
 * マウント時に RPC で録音一覧を取得し、カードリストで表示する。
 * カードをクリックすると展開して再生UIが表示される。
 */
export function LibrarySidebar({
  desktop,
  openRequest,
}: {
  desktop: DesktopControls;
  openRequest: { id: string } | null;
}) {
  const { request } = useRpc();
  const preview = useRecordingStore((s) => s.platform === "browser-preview");
  const recordings = useRecordingStore((s) => s.recordings);
  const setRecordings = useRecordingStore((s) => s.setRecordings);

  // The player unmounts when its card collapses. Keep listening for all jobs.
  const finishTranscription = useRecordingStore((s) => s.finishTranscription);
  useEffect(() => {
    const onStatus = (event: Event) => {
      const { recordingId, result } = (
        event as CustomEvent<{
          recordingId: string;
          result: TranscriptionResult;
        }>
      ).detail;
      finishTranscription(recordingId, result);
    };
    window.addEventListener("transcription-status", onStatus);
    return () => window.removeEventListener("transcription-status", onStatus);
  }, [finishTranscription]);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const requestedCard = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!openRequest) return;
    setShowSettings(false);
    setExpandedId(openRequest.id);
    requestedCard.current?.scrollIntoView({ block: "start" });
  }, [openRequest]);

  const [loadState, setLoadState] = useState<"loading" | "ready" | "failed">(
    "loading",
  );

  useEffect(() => {
    if (loadState !== "loading") return;
    let cancelled = false;
    request
      .getRecordings({})
      .then((res) => {
        if (cancelled) return;
        if (!Array.isArray(res)) {
          setLoadState("failed");
          return;
        }
        // 読み込み中に保存された録音を古い一覧で上書きしない。
        const current = useRecordingStore.getState().recordings;
        const ids = new Set(current.map((item) => item.id));
        const loaded = res.filter((item) => !ids.has(item.id));
        loaded.sort(
          (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
        );
        setRecordings([...current, ...loaded]);
        setLoadState("ready");
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("Failed to fetch recordings:", err);
        setLoadState("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [loadState, request, setRecordings]);

  const handleToggleExpand = useCallback((id: string) => {
    setExpandedId((prev) => (prev === id ? null : id));
  }, []);

  return (
    <aside className="flex w-full md:w-80 shrink-0 flex-col overflow-hidden border-r border-border bg-surface">
      {/* ヘッダー */}
      <div className="flex items-center justify-between px-4 py-3.5">
        <div className="flex items-baseline gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-foreground/80">
            Library
          </h2>
          {recordings.length > 0 && (
            <span className="rounded-full bg-elevated px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
              {recordings.length}
            </span>
          )}
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setShowSettings((v) => !v)}
          className={cn(
            "h-7 w-7 p-0",
            showSettings && "bg-elevated text-foreground",
          )}
          title="Settings"
          aria-label="Settings"
          aria-pressed={showSettings}
        >
          <SettingsIcon className="h-[15px] w-[15px]" />
        </Button>
      </div>

      {/* 設定パネル */}
      <AnimatePresence>
        {showSettings && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="max-h-[calc(100vh-8rem)] shrink-0 overflow-y-auto border-y border-border bg-card/40"
          >
            <div className="px-3 py-3">
              <ShortcutSettings desktop={desktop} />
              {preview ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  Dictation and text insertion require the desktop app.
                </p>
              ) : (
                <div className="mt-4 border-t border-border pt-4">
                  <SettingsPanel
                    desktop={desktop}
                    onClose={() => setShowSettings(false)}
                  />
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* コンテンツ */}
      {loadState === "failed" && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 px-4 py-2 text-xs text-destructive"
        >
          Couldn’t load library
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setLoadState("loading")}
          >
            Retry
          </Button>
        </div>
      )}
      {loadState === "loading" && (
        <p role="status" className="px-4 py-2 text-xs text-muted-foreground">
          Loading recordings…
        </p>
      )}
      {recordings.length === 0 && loadState === "ready" ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 overflow-y-auto px-6">
          <div className="flex h-12 w-12 items-center justify-center rounded-full border border-border bg-card text-muted-foreground/70">
            <FolderIcon className="h-5 w-5" />
          </div>
          <div className="flex flex-col items-center gap-1">
            <p className="text-center text-sm font-medium text-foreground/80">
              No recordings yet
            </p>
            <p className="max-w-56 text-center text-xs leading-relaxed text-muted-foreground">
              Your saved sessions will appear here.
            </p>
          </div>
        </div>
      ) : (
        <ScrollArea className="flex-1">
          <div className="flex flex-col gap-2 px-3 py-3">
            <AnimatePresence initial={false}>
              {recordings.map((recording) => (
                <motion.div
                  key={recording.id}
                  ref={
                    openRequest?.id === recording.id ? requestedCard : undefined
                  }
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.15, ease: "easeOut" }}
                >
                  <RecordingCard
                    recording={recording}
                    isExpanded={expandedId === recording.id}
                    onToggleExpand={() => handleToggleExpand(recording.id)}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </ScrollArea>
      )}
    </aside>
  );
}

function ShortcutSettings({ desktop }: { desktop: DesktopControls }) {
  const platform = useRecordingStore((s) => s.platform);
  const busy = useDictationStore((s) => s.phase !== "idle");
  const dictationEnabled = useDictationStore((s) => s.enabled);
  const preview = platform === "browser-preview";
  const mac = platform === "darwin";
  const disabled = !platform || desktop.pending || busy;
  const ready = Boolean(desktop.accelerator);

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor="global-shortcut" className="text-sm font-medium">
          Global shortcut
        </label>
        <Switch
          id="global-shortcut"
          aria-describedby="shortcut-help"
          checked={desktop.shortcutEnabled}
          disabled={preview || disabled}
          onCheckedChange={desktop.setGlobalShortcut}
        />
      </div>
      <p
        id="shortcut-help"
        className="mt-1 text-xs leading-relaxed text-muted-foreground"
      >
        {preview
          ? "Available in the desktop app."
          : !ready
          ? "Loading shortcut…"
          : dictationEnabled
          ? "Starts and stops microphone dictation."
          : "Starts and stops recording from any app."}
      </p>
      {!preview && ready && (
        <>
          <ShortcutEditor
            desktop={desktop}
            target="recording"
            mac={mac}
            disabled={disabled}
          />
          {!desktop.pending && !desktop.shortcutAvailable && !desktop.error && (
            <p className="mt-2 text-xs text-amber-300" role="status">
              Shortcut unavailable. Check for conflicts or choose another
              combination.
            </p>
          )}
          <div className="mt-4 flex items-center justify-between gap-3">
            <label htmlFor="meeting-shortcut" className="text-sm font-medium">
              Meeting shortcut
            </label>
            <Switch
              id="meeting-shortcut"
              aria-describedby="meeting-shortcut-help"
              checked={Boolean(desktop.meetingShortcutEnabled)}
              disabled={
                disabled ||
                (!desktop.meetingShortcutEnabled &&
                  (!desktop.shortcutEnabled || !dictationEnabled))
              }
              onCheckedChange={desktop.setMeetingShortcut}
            />
          </div>
          <p
            id="meeting-shortcut-help"
            className="mt-1 text-xs leading-relaxed text-muted-foreground"
          >
            {!desktop.shortcutEnabled
              ? "Enable the global shortcut and dictation to use this key."
              : !dictationEnabled
              ? "Enable dictation to switch to a meeting from any app."
              : "Switches dictation to a meeting. The microphone keeps recording and no text is inserted."}
          </p>
          <ShortcutEditor
            desktop={desktop}
            target="meeting"
            mac={mac}
            disabled={disabled}
          />
          {!desktop.pending &&
            desktop.meetingShortcutAvailable === false &&
            !desktop.error && (
              <p className="mt-2 text-xs text-amber-300" role="status">
                Meeting shortcut unavailable. Check for conflicts or choose
                another combination.
              </p>
            )}
        </>
      )}
    </div>
  );
}
