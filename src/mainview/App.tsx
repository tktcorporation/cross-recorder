import { useCallback, useEffect, useRef, useState } from "react";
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
  const [page, setPage] = useState<Page>("record");
  const [openRequest, setOpenRequest] = useState<{ id: string } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const desktop = useDesktopControls();
  const previewBar = useRecordingStore((s) => s.platform === "browser-preview") && desktop.compact;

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

  const openMinutes = useCallback((id: string) => {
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
              <button type="button" aria-current={page === "record" ? "page" : undefined}
                onClick={() => navigate("record")}>
                {page === "record" ? "Recorder" : <RecorderLink />}
              </button>
              <button type="button" aria-current={page === "library" ? "page" : undefined}
                onClick={() => navigate("library")}>
                Library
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
                onClick={() => navigate(page === "settings" ? "record" : "settings")}>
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
        <main className={previewBar ? "grid min-h-0 flex-1 place-items-center" : "min-h-0 flex-1 overflow-y-auto"} hidden={page !== "record"}>
          <RecordingView onSetup={() => navigate("setup")} onSettings={() => navigate("settings")} onOpenMinutes={openMinutes} visible={page === "record"} desktop={desktop} />
        </main>
        <div hidden={page === "record"} ref={scroll} className="app-pages min-h-0 flex-1 overflow-y-auto">
          <LibrarySidebar desktop={desktop} openRequest={openRequest}
            page={page} />
          <footer hidden={page !== "settings"} className="pb-8 text-center">
            <UpdateNotification />
          </footer>
        </div>
      </div>
    </MotionConfig>
  );
}

function RecorderLink() {
  const active = useRecordingStore((s) =>
    s.sessionState.type === "recording" || s.sessionState.type === "degraded");
  const elapsed = useRecordingStore((s) => formatClock(s.elapsedMs));
  if (!active) return <>Recorder</>;
  return (
    <span className="inline-flex items-center gap-2 tabular-nums text-recording" title="Return to recording">
      <span className="sr-only">Recorder</span>
      <span className="size-1.5 rounded-full bg-current" />
      {elapsed}
    </span>
  );
}
