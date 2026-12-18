import { useEffect, useState } from "react";
import { useDesktopControls } from "./hooks/useDesktopControls.js";
import { CompactIcon } from "./components/ui/icons.js";
import { Button } from "./components/ui/button.js";
import { MotionConfig } from "framer-motion";
import { UpdateNotification } from "./components/UpdateNotification.js";
import { RecordingView } from "./views/RecordingView.js";
import { LibrarySidebar } from "./views/LibrarySidebar.js";
import { useDictationStore } from "./stores/dictationStore.js";
import { useRecordingStore } from "./stores/recordingStore.js";
import { formatClock } from "./lib/format.js";

export default function App() {
  // 機器取得・録音のライフサイクルを保つため、狭い画面でも両ペインを維持する。
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [openRequest, setOpenRequest] = useState<{ id: string } | null>(null);
  const dictating = useDictationStore((s) => s.phase !== "idle");
  useEffect(() => {
    if (dictating) setLibraryOpen(false);
  }, [dictating]);
  const desktop = useDesktopControls();
  const { compact, setCompactMode, pending, error } = desktop;
  const preview = useRecordingStore((s) => s.platform === "browser-preview");

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen flex-col overflow-hidden bg-background">
        <header
          className={
            compact
              ? "hidden"
              : "flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2"
          }
        >
          <div className="flex items-center gap-2.5">
            <svg
              className="h-6 w-6 text-recording"
              aria-hidden
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
            >
              <path d="M3 10v4m4.5-8v12M12 3v18m4.5-13v8M21 10v4" />
            </svg>
            <h1 className="text-sm font-semibold tracking-tight">
              Cross Recorder
            </h1>
          </div>
          <div className="flex items-center gap-3">
            <LiveStatus />
            <UpdateNotification />
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 px-2 text-xs text-muted-foreground"
              aria-label="Compact mode"
              title={
                preview
                  ? "Preview compact mode"
                  : "Keep the recorder on top of other windows"
              }
              disabled={pending}
              onClick={() => {
                setLibraryOpen(false);
                setCompactMode(true);
              }}
            >
              <CompactIcon className="h-4 w-4" />
              <span className="hidden md:inline">Compact mode</span>
            </Button>
            <button
              className="rounded-md bg-elevated px-3 py-1 text-xs font-medium focus-visible:ring-2 focus-visible:ring-ring md:hidden"
              onClick={() => setLibraryOpen(!libraryOpen)}
              aria-controls="library"
              aria-expanded={libraryOpen}
            >
              {libraryOpen ? "Recorder" : "Library"}
            </button>
          </div>
        </header>
        {error && !compact && (
          <p
            role="alert"
            className="bg-destructive/10 px-4 py-2 text-center text-xs text-destructive"
          >
            {error}
          </p>
        )}
        <div className="flex flex-1 overflow-hidden">
          <div
            id="library"
            className={
              compact
                ? "hidden"
                : libraryOpen
                ? "flex w-full md:w-auto"
                : "hidden md:flex"
            }
          >
            <LibrarySidebar desktop={desktop} openRequest={openRequest} />
          </div>
          <main
            className={
              !compact && libraryOpen
                ? "hidden flex-1 overflow-y-auto md:block"
                : "flex-1 overflow-y-auto"
            }
          >
            <RecordingView
              onOpenMinutes={(id) => {
                setOpenRequest({ id });
                setLibraryOpen(true);
              }}
              visible={compact || !libraryOpen}
              desktop={desktop}
            />
          </main>
        </div>
      </div>
    </MotionConfig>
  );
}

function LiveStatus() {
  const session = useRecordingStore((s) => s.sessionState);
  const elapsed = useRecordingStore((s) => formatClock(s.elapsedMs));
  if (session.type !== "recording" && session.type !== "degraded") return null;

  return (
    <span className="flex items-center gap-2 text-xs font-medium tabular-nums text-recording">
      <span className="h-2 w-2 rounded-full bg-recording" />
      REC {elapsed}
    </span>
  );
}
