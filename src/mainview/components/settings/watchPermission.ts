import { useDictationStore } from "../../stores/dictationStore.js";
import { selectRecordingState, useRecordingStore } from "../../stores/recordingStore.js";

// Coalesce activation events and recheck idle just before starting work.
export function watchPermission<T>(
  read: () => Promise<T>,
  apply: (value: T) => void,
  afterRecording = false,
) {
  let revision = 0;
  let frame = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const ready = () => !document.hidden &&
    selectRecordingState(useRecordingStore.getState().sessionState) === "idle" &&
    useDictationStore.getState().phase === "idle";
  const cancel = () => {
    revision++;
    cancelAnimationFrame(frame);
    clearTimeout(retry);
  };
  const check = () => {
    cancel();
    if (!ready()) return;
    const current = revision;
    frame = requestAnimationFrame(async () => {
      if (!ready()) return;
      const value = await read();
      if (current !== revision || !ready()) return;
      // Only the native shortcut guard schedules a retry. Empty reports and
      // unavailable browser permissions are real results, not polling signals.
      if (value && typeof value === "object" && "retryAfterMs" in value &&
          typeof value.retryAfterMs === "number" && value.retryAfterMs > 0) {
        retry = setTimeout(check, value.retryAfterMs);
        return;
      }
      apply(value);
    });
  };
  // Resident shortcuts can finish while another app owns focus. An embedded
  // WebView needn't have focus on first display or on an explicit check.
  if (!afterRecording || document.hasFocus()) check();
  window.addEventListener("focus", check);
  window.addEventListener("blur", cancel);
  document.addEventListener("visibilitychange", check);
  return () => {
    cancel();
    window.removeEventListener("focus", check);
    window.removeEventListener("blur", cancel);
    document.removeEventListener("visibilitychange", check);
  };
}
