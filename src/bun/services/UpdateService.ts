import { Updater } from "electrobun/main";
import type { UpdateStatusEntry } from "electrobun/main";
import { Effect } from "effect";
import {
  UpdateApplyError,
  UpdateCheckError,
  UpdateDownloadError,
} from "../../shared/errors.js";
import type { UpdateStatus } from "../../shared/types.js";

type SendUpdateStatus = (payload: {
  status: UpdateStatus;
  message: string;
  progress?: number;
}) => void;

let sendToWebview: SendUpdateStatus | null = null;

function mapStatus(raw: UpdateStatusEntry["status"]): UpdateStatus {
  switch (raw) {
    case "checking":
      return "checking";
    case "update-available":
      return "available";
    case "download-starting":
    case "downloading":
    case "downloading-full-bundle":
    case "downloading-patch":
    case "download-progress":
    case "decompressing":
      return "downloading";
    case "download-complete":
      return "ready";
    case "applying":
    case "extracting":
    case "replacing-app":
    case "launching-new-version":
    case "complete":
      return "applying";
    case "error":
      return "error";
    default:
      return "idle";
  }
}

export function init(send: SendUpdateStatus) {
  sendToWebview = send;

  Updater.onStatusChange((entry: UpdateStatusEntry) => {
    if (!sendToWebview) return;

    const status = mapStatus(entry.status);
    const progress = entry.details?.progress;
    sendToWebview({
      status,
      message: entry.message,
      progress,
    });
  });

  // Auto-check for updates 5 seconds after startup
  // fire-and-forget: エラーはログに記録して握り潰す
  setTimeout(() => {
    Effect.runPromise(
      Effect.tryPromise({
        try: () => Updater.checkForUpdate(),
        catch: (e) => e,
      }).pipe(
        Effect.tapError((e) =>
          Effect.sync(() =>
            console.error("[UpdateService] auto-check failed:", e),
          ),
        ),
        Effect.catchAll(() => Effect.void),
      ),
    );
  }, 5000);
}

export function checkForUpdate() {
  return Effect.tryPromise({
    try: async () => {
      const result = await Updater.checkForUpdate();
      console.log("[UpdateService] checkForUpdate result:", {
        version: result.version,
        updateAvailable: result.updateAvailable,
        error: result.error,
      });
      return {
        version: result.version || "",
        updateAvailable: result.updateAvailable || false,
        error: result.error || "",
      };
    },
    catch: (e) => {
      console.error("[UpdateService] checkForUpdate failed:", e);
      return new UpdateCheckError({ reason: String(e) });
    },
  });
}

export function downloadUpdate() {
  return Effect.tryPromise({
    try: async () => {
      await Updater.downloadUpdate();
      const info = Updater.updateInfo();
      if (info?.error) {
        return { success: false, error: info.error };
      }
      return { success: true, error: "" };
    },
    catch: (e) => new UpdateDownloadError({ reason: String(e) }),
  });
}

export function applyUpdate() {
  return Effect.tryPromise({
    try: async () => {
      await Updater.applyUpdate();
      return { success: true, error: "" };
    },
    catch: (e) => new UpdateApplyError({ reason: String(e) }),
  });
}

export function getAppVersion() {
  return Effect.tryPromise({
    try: async () => {
      const version = await Updater.localInfo.version();
      const channel = await Updater.localInfo.channel();
      return { version, channel };
    },
    catch: (e) => new UpdateCheckError({ reason: String(e) }),
  });
}
