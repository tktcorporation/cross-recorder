import { Effect } from "effect";
import { dictationLatency } from "./DictationLatency.js";

export type DictationStop = { rendererMs: number; finalizeAt: number };

function validDuration(ms: number) {
  return Number.isFinite(ms) && ms >= 0 && ms <= 300_000;
}

export function captureDictationStop(rendererMs?: number): DictationStop | undefined {
  if (rendererMs === undefined || !validDuration(rendererMs)) return;
  const finalizeAt = performance.now();
  if (Number.isFinite(finalizeAt) && finalizeAt >= 0) return { rendererMs, finalizeAt };
}

// Read concurrently from launch. Never retain diagnostics, or stop draining a
// noisy pipe while the helper could still own the clipboard.
async function readReport(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let line: string | undefined = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (line === undefined || line.length + value.length > 32) line = undefined;
    else line += String.fromCharCode(...value);
  }
  const match = line && /^paste-timing:(-|0|[1-9][0-9]{0,8}):(-|0|[1-9][0-9]{0,6})\n$/.exec(line);
  if (!match) return;
  const sent = match[1] === "-" ? undefined : Number(match[1]) / 1_000;
  const change = match[2] === "-" ? undefined : Number(match[2]) / 1_000;
  if ((sent !== undefined && !validDuration(sent)) || (change !== undefined && change > 2_000)) return;
  return { sent, change };
}

export function observePaste(
  stop: DictationStop, fromFn: boolean, stream: ReadableStream<Uint8Array>, exited: Promise<number>,
) {
  const generation = dictationLatency.generation;
  const reader = stream.getReader();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Exit and EOF can arrive in either order. An inherited descriptor must
  // neither keep the reader alive nor turn a partial report into a sample.
  const onExit = () => {
    if (!closed) timer = setTimeout(() => {
      closed = true;
      void reader.cancel().catch(() => {});
    }, 100);
  };
  void exited.then(onExit, onExit);
  const report = readReport(reader).catch(() => undefined).then(value => {
    clearTimeout(timer);
    if (closed) return;
    closed = true;
    return value;
  });

  let sentAt: number | undefined;
  return {
    dispatched() { sentAt = performance.now(); },
    // Only an owned, successful insertion can accept the early timestamp.
    // Never wait for stderr or for the cache on the delivery path.
    record() {
      if (sentAt === undefined || sentAt < stop.finalizeAt) return;
      const elapsed = stop.rendererMs + (sentAt - stop.finalizeAt);
      if (!validDuration(elapsed)) return;
      void report.then(sample => {
        if (!sample || generation !== dictationLatency.generation || (!fromFn && sample.sent !== undefined)) return;
        const sent = sample.sent ?? elapsed;
        const changed = sample.change === undefined ? undefined : sent + sample.change;
        if (changed !== undefined && !validDuration(changed)) return;
        Effect.runSyncExit(Effect.sync(() => dictationLatency.record(sent, changed)));
      });
    },
  };
}
