import { useCallback, useEffect, useRef, useState } from "react";
import { useRecordingStore } from "../stores/recordingStore.js";
import type { TranscriptionResult } from "@shared/types.js";
import { useRpc } from "../hooks/useRpc.js";
import { RecordingCard } from "../components/library/RecordingCard.js";
import { Button } from "../components/ui/button.js";
import type { DesktopControls } from "../hooks/useDesktopControls.js";
import { SettingsPanel } from "../components/settings/SettingsPanel.js";
import { FolderIcon } from "../components/ui/icons.js";

// Keep the library subscription mounted while switching between pages.
export function LibrarySidebar({
  desktop,
  openRequest,
  page,
}: {
  desktop: DesktopControls;
  page: "record" | "library" | "settings";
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

  const requestedCard = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!openRequest) return;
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

  if (page === "record") return null;
  if (page === "settings") return <SettingsPanel desktop={desktop} />;

  return (
    <section
      className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-5 py-8 sm:px-8"
      aria-labelledby="library-title"
    >
      <header className="mb-5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2
          id="library-title"
          className="text-2xl font-semibold tracking-tight"
        >
          Library
        </h2>
        {recordings.length > 0 && (
          <span className="text-sm tabular-nums text-muted-foreground">
            {recordings.length}{" "}
            {recordings.length === 1 ? "recording" : "recordings"}
          </span>
        )}
        {preview && (
          <p className="w-full text-xs text-muted-foreground">
            Browser recordings disappear on reload.
          </p>
        )}
      </header>
      {loadState === "failed" && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-2 text-sm text-destructive"
        >
          Couldn’t load recordings.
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
        <p role="status" className="text-sm text-muted-foreground">
          Loading recordings…
        </p>
      )}
      {recordings.length === 0 && loadState === "ready" && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-16 text-center">
          <FolderIcon className="mb-2 size-8 text-muted-foreground" />
          <p className="text-base font-medium">No recordings yet</p>
          <p className="text-sm text-muted-foreground">
            Stop a recording to save it here.
          </p>
        </div>
      )}
      {recordings.length > 0 && (
        <ul className="space-y-2">
          {recordings.map((recording) => (
            <li
              key={recording.id}
              ref={openRequest?.id === recording.id ? requestedCard : undefined}
              className="scroll-mt-4"
            >
              <RecordingCard
                recording={recording}
                isExpanded={expandedId === recording.id}
                onToggleExpand={() => handleToggleExpand(recording.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
