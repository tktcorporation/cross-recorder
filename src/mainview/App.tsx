import { useCallback, useEffect, useRef, useState } from "react";
import { useRecorderSetup } from "./components/settings/useSetupStatus.js";
import { useDictationStore } from "./stores/dictationStore.js";
import { MotionConfig } from "framer-motion";
import { useDesktopControls } from "./hooks/useDesktopControls.js";
import { CompactIcon, SettingsIcon } from "./components/ui/icons.js";
import { UpdateNotification } from "./components/UpdateNotification.js";
import { RecordingView } from "./views/RecordingView.js";
import { LibrarySidebar } from "./views/LibrarySidebar.js";
import { useRecordingStore } from "./stores/recordingStore.js";
import { formatClock } from "./lib/format.js";
import "./app.css";

type Page = "record" | "library" | "settings" | "setup";

export default function App() {
  const [page, setPage] = useState<Page>("library");
  const [openRequest, setOpenRequest] = useState<{ id: string } | null>(null);
  const scroll = useRef<HTMLElement>(null);
  const desktop = useDesktopControls();
  const platform = useRecordingStore((s) => s.platform);
  const previewBar = platform === "browser-preview" && desktop.compact;
  const dictationEnabled = useDictationStore((s) => s.enabled);
  const workspace = page === "library" || page === "record";
  const setup = useRecorderSetup(
    workspace && Boolean(platform) && platform !== "browser-preview",
    desktop,
    dictationEnabled,
  );

  useEffect(() => {
    const show = () => navigate("record");
    const setup = () => navigate("setup");
    window.addEventListener("show-recorder", show);
    window.addEventListener("show-setup", setup);
    return () => {
      window.removeEventListener("show-recorder", show);
      window.removeEventListener("show-setup", setup);
    };
  }, []);

  const openRecording = useCallback((id: string) => {
    setOpenRequest({ id });
    setPage("library");
  }, []);

  function navigate(next: Page) {
    setOpenRequest(null);
    setPage(next);
    scroll.current?.scrollTo(0, 0);
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen flex-col overflow-hidden bg-background">
        {!previewBar && (
          <header className="app-bar">
            <div className="app-brand">
              <svg width="24" height="24" aria-hidden viewBox="0 0 24 24" fill="none"
                stroke="currentColor" strokeWidth="3.2" strokeLinecap="round">
                <path d="M2.4 10v4M7.2 6v12M12 2.5v19M16.8 8v8M21.6 10.5v3" />
              </svg>
              <h1>Cross Recorder</h1>
            </div>
            <nav aria-label="Workspace">
              <button type="button" aria-current={page === "library" ? "page" : undefined}
                onClick={() => navigate("library")}>
                Library
              </button>
              <button type="button" aria-label="Recorder" aria-controls="recorder" aria-current={page === "record" ? "page" : undefined}
                onClick={() => navigate("record")}>
                <RecorderLink current={page === "record"} />
              </button>
            </nav>
            <div className="app-actions">
              <button type="button" aria-label="Compact mode" title="Floating recorder"
                disabled={desktop.pending}
                onClick={() => {
                  navigate("record");
                  desktop.setCompactMode(true);
                }}>
                <CompactIcon aria-hidden />
              </button>
              <button type="button" aria-label="Settings" title="Settings"
                aria-current={page === "settings" || page === "setup" ? "page" : undefined}
                onClick={() => navigate(page === "settings" ? "library" : "settings")}>
                <SettingsIcon aria-hidden />
              </button>
            </div>
          </header>
        )}
        {desktop.error && (
          <p role="alert" className="px-4 pt-2 text-center text-sm text-destructive">{desktop.error}</p>
        )}
        {/* The recorder owns the streams and the library owns transcript events.
            Keep both mounted while navigating or hiding the native window. */}
        <main ref={scroll} className="app-pages min-h-0 flex-1 overflow-y-auto">
          <div id="recorder" hidden={page !== "record" && !previewBar}
            className={previewBar ? "grid h-full place-items-center" : undefined}>
            <RecordingView onSetup={() => navigate("setup")} onSettings={() => navigate("settings")}
              setup={setup} onOpenRecording={openRecording} visible={page === "record"} desktop={desktop} />
          </div>
          <div hidden={previewBar}>
            <LibrarySidebar desktop={desktop} openRequest={openRequest} page={page}
              setup={setup} onSetup={() => navigate("setup")} onRecorder={() => navigate("record")}
              onSettings={() => navigate("settings")} onOpenRecording={openRecording} />
            <footer hidden={page !== "settings"} className="pb-8 text-center">
              <UpdateNotification />
            </footer>
          </div>
        </main>
      </div>
    </MotionConfig>
  );
}

function RecorderLink({ current }: { current: boolean }) {
  const phase = useRecordingStore((s) => s.sessionState.type);
  const elapsed = useRecordingStore((s) => formatClock(s.elapsedMs));
  const transcribing = useDictationStore((s) => s.phase === "transcribing");
  const error = useRecordingStore((s) => s.recordingError);
  const active = phase === "recording" || phase === "degraded";
  const label = current ? "Recorder"
    : active ? elapsed.replace(/^00:/, "")
    : phase === "acquiring" ? "Connecting…"
    : phase === "stopping" ? "Saving…"
    : transcribing ? "Transcribing…"
    : "Recorder";
  return (
    <span className="inline-flex items-center gap-2 tabular-nums">
      <span aria-hidden className={`size-2 rounded-full ${error ? "bg-amber-300" : active ? "bg-recording" : "border-[1.5px] border-recording"}`} />
      {label}
    </span>
  );
}
