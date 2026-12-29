import { useEffect, useCallback, useRef, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { rpc } from "../rpc.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { recordingBusy, useRecordingStore } from "../stores/recordingStore.js";
import { useUpdateStore } from "../stores/updateStore.js";

/**
 * アプリのアップデート状態を表示・操作するコンポーネント。
 *
 * 背景: Electrobun のアップデート機能と連携し、バージョン表示・確認・
 * ダウンロード・適用の UI を提供する。状態遷移時にフェードアニメーションを適用。
 *
 * 呼び出し元: App.tsx (フッター領域)
 */

/** 状態遷移時のフェードアニメーション設定 */
const statusFade = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.15 },
};

// MotionConfig は opacity の変化を止めないため、起動後の設定変更も監視する。
function useReducedMotion() {
  const [query] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)"));
  const subscribe = useCallback((notify: () => void) => {
    query.addEventListener("change", notify);
    return () => query.removeEventListener("change", notify);
  }, [query]);
  return useSyncExternalStore(subscribe, () => query.matches);
}

export function UpdateNotification() {
  const fadeVariants = useReducedMotion() ? {} : statusFade;
  const {
    updateStatus,
    progress,
    errorMessage,
    currentVersion,
    setCurrentVersion,
  } = useUpdateStore();

  const dictating = useDictationStore((s) => s.phase !== "idle");
  const busy = useRecordingStore((s) => updateStatus === "ready" && s.platform === "darwin" &&
    (dictating || recordingBusy(s)));
  const [postponed, setPostponed] = useState(false);
  const upToDateTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (!postponed) return;
    const timer = setTimeout(() => setPostponed(false), 5000);
    return () => clearTimeout(timer);
  }, [postponed]);

  useEffect(() => {
    rpc.request
      .getAppVersion({})
      .then(({ version, channel }) => setCurrentVersion(version, channel))
      .catch(() => {});
  }, [setCurrentVersion]);

  useEffect(() => {
    const handler = (e: Event) => {
      const { status, message, progress } = (e as CustomEvent).detail;
      useUpdateStore.getState().setStatus(status, message, progress);
    };
    window.addEventListener("update-status", handler);
    return () => window.removeEventListener("update-status", handler);
  }, []);

  useEffect(() => {
    return () => {
      if (upToDateTimerRef.current) clearTimeout(upToDateTimerRef.current);
    };
  }, []);

  const handleCheckForUpdate = useCallback(async () => {
    useUpdateStore.getState().setStatus("checking", "");
    try {
      const result = await rpc.request.checkForUpdate({});
      if (result.error) {
        useUpdateStore.getState().setStatus("error", result.error);
      } else if (!result.updateAvailable) {
        useUpdateStore.getState().setStatus("up-to-date", "");
        if (upToDateTimerRef.current) clearTimeout(upToDateTimerRef.current);
        upToDateTimerRef.current = setTimeout(() => {
          useUpdateStore.getState().reset();
        }, 3000);
      }
      // updateAvailable === true is handled by onStatusChange callback
    } catch (e) {
      useUpdateStore.getState().setStatus("error", String(e));
    }
  }, []);

  const handleDownload = useCallback(async () => {
    try {
      const result = await rpc.request.downloadUpdate({});
      if (!result.success) {
        useUpdateStore.getState().setStatus("error", result.error);
      }
    } catch (e) {
      useUpdateStore.getState().setStatus("error", String(e));
    }
  }, []);

  const handleApply = useCallback(async () => {
    if (busy) return;
    setPostponed(false);
    try {
      const result = await rpc.request.applyUpdate({});
      // A host-only export or a new recording can race the button. Keep
      // the download ready and explain why the host didn't restart.
      if (!result.success) {
        setPostponed(true);
        const snapshot = await rpc.request.getFileTranscription({}).catch(() => null);
        if (snapshot) useRecordingStore.getState().setFileTranscription(snapshot);
      }
    } catch (e) {
      useUpdateStore.getState().setStatus("error", String(e));
    }
  }, [busy]);

  const handleRetry = useCallback(async () => {
    await handleCheckForUpdate();
  }, [handleCheckForUpdate]);

  const renderContent = () => {
    if (updateStatus === "idle") {
      return currentVersion ? (
        <motion.button
          key="idle"
          onClick={handleCheckForUpdate}
          className="text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:rounded-sm"
          title="Check for updates"
          {...fadeVariants}
        >
          v{currentVersion}
        </motion.button>
      ) : null;
    }

    if (updateStatus === "checking") {
      return (
        <motion.span
          key="checking"
          className="flex items-center gap-1.5 text-xs text-muted-foreground"
          {...fadeVariants}
        >
          <svg
            className="h-3 w-3 animate-spin"
            viewBox="0 0 24 24"
            fill="none"
          >
            <circle
              className="opacity-25"
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="4"
            />
            <path
              className="opacity-75"
              fill="currentColor"
              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
            />
          </svg>
          Checking…
        </motion.span>
      );
    }

    if (updateStatus === "up-to-date") {
      return (
        <motion.span
          key="up-to-date"
          className="text-xs text-green-400"
          {...fadeVariants}
        >
          Up to date (v{currentVersion})
        </motion.span>
      );
    }

    if (updateStatus === "available") {
      return (
        <motion.button
          key="available"
          onClick={handleDownload}
          className="rounded bg-playback px-2 py-0.5 text-xs text-playback-foreground hover:bg-playback/90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          {...fadeVariants}
        >
          Update available
        </motion.button>
      );
    }

    if (updateStatus === "downloading") {
      return (
        <motion.div
          key="downloading"
          className="flex items-center gap-2"
          {...fadeVariants}
        >
          <div className="h-1.5 w-20 overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full rounded-full bg-playback transition-all"
              style={{ width: `${progress}%` }}
            />
          </div>
          <span className="text-xs text-muted-foreground">
            {progress > 0 ? `${progress}%` : "Downloading…"}
          </span>
        </motion.div>
      );
    }

    if (updateStatus === "ready") {
      return (
        <motion.span
          key="ready"
          {...fadeVariants}
        >
          <button
            disabled={busy}
            onClick={handleApply}
            className="rounded bg-green-600 px-2 py-0.5 text-xs text-foreground enabled:hover:bg-green-500 disabled:opacity-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            Restart to update
          </button>
          {(busy || postponed) && (
            <span role="status" className="ml-2 text-xs text-muted-foreground">
              {busy ? "Finish recording or transcription first." : "Recorder was busy. Try again."}
            </span>
          )}
        </motion.span>
      );
    }

    if (updateStatus === "applying") {
      return (
        <motion.span
          key="applying"
          className="text-xs text-yellow-400"
          {...fadeVariants}
        >
          Updating…
        </motion.span>
      );
    }

    if (updateStatus === "error") {
      return (
        <motion.div
          key="error"
          className="flex items-center gap-1"
          {...fadeVariants}
        >
          <span className="max-w-32 truncate text-xs text-destructive" title={errorMessage}>
            Update failed
          </span>
          <button
            onClick={handleRetry}
            className="rounded bg-secondary px-1.5 py-0.5 text-xs text-secondary-foreground hover:bg-secondary/80 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            Retry
          </button>
        </motion.div>
      );
    }

    return null;
  };

  return (
    <AnimatePresence mode="wait">
      {renderContent()}
    </AnimatePresence>
  );
}
