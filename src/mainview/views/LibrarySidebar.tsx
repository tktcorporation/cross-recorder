import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDictationStore } from "../stores/dictationStore.js";
import { useRecordingStore } from "../stores/recordingStore.js";
import type { TranscriptionResult } from "@shared/types.js";
import { useRpc } from "../hooks/useRpc.js";
import { groupEntries, libraryEntry, libraryFilters, type LibraryFilter } from "../components/library/library.js";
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
  page: "record" | "library" | "settings" | "setup";
  openRequest: { id: string } | null;
}) {
  const { request } = useRpc();
  const preview = useRecordingStore((s) => s.platform === "browser-preview");
  const formatted = useDictationStore((s) => s.formattedById);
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

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>("All");
  const entries = useMemo(
    () =>
      page === "library"
        ? recordings.map((item) => libraryEntry(item, formatted.get(item.id))).sort((a, b) => b.timestamp - a.timestamp)
        : [],
    [recordings, formatted, page],
  );
  const filters = libraryFilters(entries);
  const activeFilter = filters.includes(filter) ? filter : "All";
  const groups = groupEntries(entries, activeFilter, query);

  function clearFilters() {
    setFilter("All");
    setQuery("");
  }

  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (page !== "library") return;
    const find = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "f") return;
      if (!search.current) return;
      event.preventDefault();
      search.current.select();
      search.current.focus();
    };
    window.addEventListener("keydown", find);
    return () => window.removeEventListener("keydown", find);
  }, [page]);

  const requestedCard = useRef<HTMLLIElement>(null);
  const pending = useRef(openRequest);
  useLayoutEffect(() => {
    pending.current = openRequest;
    if (!openRequest) return;
    clearFilters();
    setExpandedId(openRequest.id);
  }, [openRequest]);

  // Wait for filters to reset, the player to expand and late-loaded rows to mount.
  useLayoutEffect(() => {
    if (query || filter !== "All" || !pending.current) return;
    if (pending.current.id !== expandedId || !requestedCard.current) return;
    requestedCard.current.scrollIntoView({ block: "start" });
    pending.current = null;
  });

  const [loadState, setLoadState] = useState<"loading" | "ready" | "failed">("loading");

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
        loaded.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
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
  if (page !== "library") return <SettingsPanel desktop={desktop} setup={page === "setup"} />;

  return (
    <section
      className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-5 py-8 sm:px-8"
      aria-labelledby="library-title"
    >
      <header className="mb-5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="library-title" className="text-2xl font-semibold tracking-tight">
          Library
        </h2>
        {recordings.length > 0 && (
          <span className="text-sm tabular-nums text-muted-foreground">
            {recordings.length} {recordings.length === 1 ? "recording" : "recordings"}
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
          <Button size="sm" variant="secondary" onClick={() => setLoadState("loading")}>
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
          <p className="text-sm text-muted-foreground">Stop a recording to save it here.</p>
        </div>
      )}
      {recordings.length > 0 && (
        <>
          <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex min-w-0 flex-[1_1_14rem] items-center gap-2 rounded-lg border border-border bg-surface px-3 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
              <svg
                aria-hidden
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                className="size-4 shrink-0"
              >
                <circle cx="10" cy="10" r="6.5" />
                <path d="m15 15 5.5 5.5" />
              </svg>
              <input
                ref={search}
                type="search"
                aria-keyshortcuts="Control+f Meta+f"
                aria-label="Search library"
                placeholder="Search text and notes"
                className="h-9 min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-hidden placeholder:text-muted-foreground"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            {filters.length > 1 && (
              <div role="group" aria-label="Recording type" className="flex max-w-full flex-wrap items-center rounded-lg bg-surface p-0.5">
                {filters.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={kind === activeFilter}
                    onClick={() => setFilter(kind)}
                    className="min-h-8 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-elevated aria-pressed:text-foreground sm:px-3"
                  >
                    {kind}
                  </button>
                ))}
              </div>
            )}
          </div>
          {!groups.size && (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-16 text-center">
              <p role="status" className="text-sm">
                No matching recordings
              </p>
              <p className="text-xs text-muted-foreground">
                {activeFilter === "Dictations" ? "Formatted dictations are available for this session only." :
                  activeFilter === "All" ? "Try a shorter phrase or a different date." : "Try another phrase or search all recordings."}
              </p>
              <Button variant="link" onClick={() => { clearFilters(); search.current?.focus(); }}>
                Clear filters
              </Button>
            </div>
          )}
          {Array.from(groups, ([day, items]) => (
            <section key={day} className="mb-6">
              <h3 className="mb-1 border-b border-border pb-2 text-xs font-medium text-muted-foreground">
                {day}
              </h3>
              <ul className="-mx-2 space-y-1 sm:-mx-3">
                {items.map((entry) => (
                  <li
                    key={entry.recording.id}
                    ref={openRequest?.id === entry.recording.id ? requestedCard : undefined}
                    className="scroll-mt-4"
                  >
                    <RecordingCard
                      entry={entry}
                      query={query}
                      isExpanded={expandedId === entry.recording.id}
                      onToggleExpand={() => handleToggleExpand(entry.recording.id)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </section>
  );
}
