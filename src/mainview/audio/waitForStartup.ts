// Stop waiting on cancellation. Callers that acquire resources must also
// release any result that arrives after the wait has been abandoned.
export async function waitForStartup<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const result = await Promise.race([pending, cancelled]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

// The browser can grant a cancelled prompt after a different capture starts.
// Only stop tracks belonging to this request, never the current capture.
export function releaseLateStream(pending: Promise<MediaStream>): void {
  void pending.then((stream) => {
    for (const track of stream.getTracks()) track.stop();
  }, () => { /* No stream was granted. */ });
}
