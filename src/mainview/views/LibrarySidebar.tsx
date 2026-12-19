import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDictationStore } from "../stores/dictationStore.js";
import { useRecordingStore } from "../stores/recordingStore.js";
import type { TranscriptionResult } from "@shared/types.js";
import { useRpc } from "../hooks/useRpc.js";
import { groupEntries, libraryEntry, libraryFilters, type LibraryFilter } from "../components/library/library.js";
import { DictationFeedback } from "../components/recording/DictationFeedback.js";
import { RecordingCard } from "../components/library/RecordingCard.js";
import { Button } from "../components/ui/button.js";
import type { DesktopControls } from "../hooks/useDesktopControls.js";
import { SettingsPanel } from "../components/settings/SettingsPanel.js";
import { ArrowRightIcon, MicIcon } from "../components/ui/icons.js";
import { useMeetingStore } from "../stores/meetingStore.js";
import type { useRecorderSetup } from "../components/settings/useSetupStatus.js";
import { formatShortcut } from "@shared/shortcuts.js";

// Keep the library subscription mounted while switching between pages.
export function LibrarySidebar({
  desktop,
  openRequest,
  page,
  setup,
  onSetup,
  onRecorder,
  onSettings,
  onOpenRecording,
}: {
  setup: ReturnType<typeof useRecorderSetup>;
  onSetup: () => void;
  onRecorder: () => void;
  onSettings: () => void;
  onOpenRecording: (id: string) => void;
  desktop: DesktopControls;
  page: "record" | "library" | "settings" | "setup";
  openRequest: { id: string } | null;
}) {
  const { request } = useRpc();
  const libraryVisible = page === "record" || page === "library";
  const platform = useRecordingStore((s) => s.platform);
  const preview = platform === "browser-preview";
  const error = useRecordingStore((s) => s.recordingError);
  const mic = useRecordingStore((s) => s.micEnabled);
  const session = useRecordingStore((s) => s.sessionState.type);
  const micWarning = useRecordingStore(({ sessionState, nativeMicInterrupted, nativeMicReceiveState }) => {
    if ((sessionState.type !== "recording" && sessionState.type !== "degraded") ||
        !sessionState.activeTracks.includes("mic")) return null;
    if (nativeMicReceiveState === "gap") return "Mic interrupted";
    return nativeMicInterrupted ? "Mic resumed" : null;
  });
  const transcribing = useDictationStore((s) => s.phase === "transcribing");
  const armed = useMeetingStore((s) => s.armed);
  const recovery = useMeetingStore((s) => s.unsavedMeetings.length > 0);
  const activity = transcribing ? "Transcribing…"
    : session === "recording" || session === "degraded" ? "Recording in progress"
    : session === "acquiring" ? "Connecting…"
    : session === "stopping" ? "Saving…"
    : session === "cancelling" ? "Cancelling…" : null;
  const formatted = useDictationStore((s) => s.formattedById);
  const recordings = useRecordingStore((s) => s.recordings);
  const setRecordings = useRecordingStore((s) => s.setRecordings);
  // Stale "Copy all" feedback can otherwise outrank the corrected row.
  const result = useDictationStore((s) => s.result);
  const superseded = result && recordings.some((item) => item.id === result.recordingId &&
    (item.micRetranscribed || (result.status === "error" && item.transcripts?.mic?.trim())));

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

  // A playing library row could otherwise be picked up by the new recording.
  useEffect(() => useRecordingStore.subscribe(({ sessionState }, previous) => {
    if (sessionState.type === "acquiring" && previous.sessionState.type !== "acquiring")
      setExpandedId(null);
  }), []);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>("All");
  const entries = useMemo(
    () =>
      libraryVisible
        ? recordings.map((item) => libraryEntry(item, formatted.get(item.id))).sort((a, b) => b.timestamp - a.timestamp)
        : [],
    [recordings, formatted, libraryVisible],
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
    if (!libraryVisible) return;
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
  }, [libraryVisible]);

  const requestedCard = useRef<HTMLLIElement>(null);
  const firstMatch = useRef<HTMLLIElement>(null);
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

  if (!libraryVisible) return <SettingsPanel desktop={desktop} setup={page === "setup"} />;

  const filtered = Boolean(query.trim()) || activeFilter !== "All";
  const matches = Array.from(groups.values()).reduce((sum, items) => sum + items.length, 0);
  const empty = recordings.length === 0 && loadState === "ready";
  const attention = micWarning ?? (recovery ? "Recover unsaved notes" : error ? "Check recording" : null);
  const setupAction = !armed && !activity && !attention ? setup : null;
  const showEmpty = empty && page === "library";
  const firstId = groups.values().next().value?.[0]?.recording.id;
  return (
    <section
      className="mx-auto flex w-full max-w-3xl flex-col px-5 py-6 sm:px-8 sm:py-8"
      aria-labelledby="library-title"
    >
      <header className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="library-title" className="text-2xl font-semibold tracking-tight">
          Library
        </h2>
        {recordings.length > 0 && (
          <span role="status" className="text-sm tabular-nums text-muted-foreground">
            {filtered && `${matches} of `}{recordings.length} {recordings.length === 1 ? "item" : "items"}
          </span>
        )}
        {page === "library" && !showEmpty && (
          <div className="ml-auto">
            {activity || attention || armed ? (
              <Button size="sm" variant="ghost" onClick={onRecorder}
                className={attention ? "text-amber-300" : "text-foreground"}>
                {attention ?? (activity ? "Show controls" : "Meeting ready")}
                <ArrowRightIcon className="size-4" />
              </Button>
            ) : setupAction && (setupAction.action ? (
              <Button size="sm" variant="ghost" onClick={onSetup}>
                {setupAction.action}<ArrowRightIcon className="size-4" />
              </Button>
            ) : mic ? (
              <span className="text-xs text-muted-foreground">
                Dictate <kbd className="ml-1 rounded border border-border px-1.5 py-1 font-sans">{formatShortcut(desktop.accelerator, platform === "darwin")}</kbd>
              </span>
            ) : (
              <Button size="sm" variant="ghost" onClick={onRecorder}>
                Enable mic to dictate<ArrowRightIcon className="size-4" />
              </Button>
            ))}
          </div>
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
      {empty && !showEmpty && (
        <p className="text-sm text-muted-foreground">
          {activity ? "Your recording will appear here when saved." : "No recordings yet"}
        </p>
      )}
      {showEmpty && (
        <div className="flex min-h-[52vh] flex-col items-center justify-center text-center">
          <svg aria-hidden viewBox="0 0 192 56" className="mb-5 w-48" strokeWidth="3" strokeLinecap="round">
            {[1, 2, 1, 3, 5, 2, 4, 8, 12, 6, 4, 9, 15, 24, 10, 16, 6, 12, 19, 9, 5, 7, 12, 4, 6, 3, 1, 4, 2, 1, 2, 1].map((h, i) => (
              <line key={i} x1={3 + i * 6} x2={3 + i * 6} y1={28 - h} y2={28 + h}
                stroke="currentColor" className={i > 9 && i < 21 ? "text-recording" : "text-muted-foreground/40"} />
            ))}
          </svg>
          <p className="text-lg font-medium tracking-tight">
            {attention ?? activity ?? "No recordings yet"}
          </p>
          {!activity && !attention && (
            <p className="mt-1 text-sm text-muted-foreground">
              {setupAction && !setupAction.action && mic
                ? <>Dictate in another app with <kbd className="font-sans text-foreground">{formatShortcut(desktop.accelerator, platform === "darwin")}</kbd>.</>
                : "Record voice notes or capture a meeting."}
            </p>
          )}
          <Button className="mt-5 rounded-full px-5" onClick={onRecorder}>
            <MicIcon className="size-4" />
            {activity ? "Show controls" : "Open recorder"}
          </Button>
          {setupAction && setupAction.action && (
            <Button size="sm" variant="ghost" onClick={onSetup} className="mt-2">
              {setupAction.action}<ArrowRightIcon className="size-4" />
            </Button>
          )}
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
                placeholder="Search text, notes or date"
                className="h-9 min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-hidden placeholder:text-muted-foreground"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.defaultPrevented) return;
                  if (event.key === "Escape" && filtered) {
                    event.preventDefault();
                    clearFilters();
                  }
                  if (event.key === "ArrowDown" && firstId) {
                    event.preventDefault();
                    firstMatch.current?.querySelector("button")?.focus();
                  }
                }}
              />
              {!query && <kbd aria-hidden className="hidden shrink-0 font-sans text-xs sm:inline">
                {platform === "darwin" ? "⌘ F" : "Ctrl F"}
              </kbd>}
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
          {/* The last result may be outside the user's current search. */}
          {page === "library" && !activity && !superseded && (
            <DictationFeedback library onSettings={onSettings} onOpenRecording={onOpenRecording} />
          )}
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
              <h3 className="mb-1 flex items-center gap-3 text-xs font-medium text-muted-foreground after:h-px after:flex-1 after:bg-border">
                {day}
              </h3>
              <ul className="-mx-2 space-y-1 sm:-mx-3">
                {items.map((entry) => (
                  <li
                    key={entry.recording.id}
                    ref={(row) => {
                      if (openRequest?.id === entry.recording.id) requestedCard.current = row;
                      if (firstId === entry.recording.id) firstMatch.current = row;
                    }}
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
