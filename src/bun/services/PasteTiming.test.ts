import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DictationService } from "./DictationService.js";
import { captureDictationStop, observePaste } from "./PasteTiming.js";
import { pinPlatform, restorePlatform } from "./testHelpers/platformMock.js";

const fixture = vi.hoisted(() => ({ record: vi.fn(), generation: 0, cue: vi.fn(), helper: "" }));
vi.mock("./DictationLatency.js", () => ({ dictationLatency: fixture }));
vi.mock("./DictationCue.js", () => ({ playDictationCue: fixture.cue }));
vi.mock("node:path", async (original) => {
  const path = await original<typeof import("node:path")>();
  return { ...path, resolve(...parts: string[]) {
    return parts.at(-1) === "dictation-target" ? fixture.helper : path.resolve(...parts);
  } };
});

afterEach(() => {
  vi.useRealTimers();
  fixture.record.mockReset();
  fixture.cue.mockReset();
});

function pipe(...chunks: string[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(Buffer.from(chunk));
      controller.close();
    },
  });
}

it("rejects invalid renderer intervals at the RPC boundary", () => {
  for (const ms of [undefined, -1, NaN, Infinity, 300_001]) expect(captureDictationStop(ms)).toBeUndefined();
  expect(captureDictationStop(0)?.rendererMs).toBe(0);
});

it.for([
  ["-:-", false, 112.5, undefined],
  ["-:500", false, 112.5, 113],
  ["-:2000000", true, 112.5, 2112.5],
  ["250600:20190", true, 250.6, 270.79],
  ["0:0", true, 0, 0],
] as const)("combines only elapsed durations for %s", async ([line, fn, sent, change]) => {
  vi.useFakeTimers();
  const stop = { rendererMs: 12.5, finalizeAt: performance.now() };
  const cleanup = Promise.withResolvers<number>();
  const timing = observePaste(stop, fn, pipe("paste-timi", "ng:", line, "\n"), cleanup.promise);
  vi.advanceTimersByTime(100);
  timing.dispatched();
  await vi.advanceTimersByTimeAsync(1_500);
  expect(fixture.record).not.toHaveBeenCalled();
  cleanup.resolve(0);
  timing.record();
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.record).toHaveBeenCalledExactlyOnceWith(sent, change);
});

it("drops missing, malformed, oversized and unrelated reports without logging helper output", async ({ onTestFinished }) => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  const stop = { rendererMs: 10, finalizeAt: 0 };
  for (const line of [
    "", "paste-timing:-:-", "paste-timing:-:-\r\n", "paste-timing:-:-\n\n", "paste-timing:-:-\npaste-timing:-:-\n",
    "paste-timing:01:7\n", "paste-timing:-:-4\n", "paste-timing:0:0.1\n", "paste-timing:1e3:-\n",
    "paste-timing:-:2000001\n", "paste-timing:300000001:-\n", "paste-timing:300000000:1\n",
    "\uFEFFpaste-timing:-:-\n", "private".repeat(20_000) + "paste-timing:-:-\n",
  ]) {
    const timing = observePaste(stop, true, pipe(line), Promise.resolve(0));
    timing.dispatched();
    timing.record();
  }
  const unrelated = observePaste(stop, false, pipe("paste-timing:1000:-\n"), Promise.resolve(0));
  unrelated.dispatched();
  unrelated.record();
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.record).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
});

it.for(["cleared", "lingering", "clock reversal", "expired"])(
  "drops a report after %s", async mode => {
    vi.useFakeTimers();
    const stop = { rendererMs: 10, finalizeAt: performance.now() + (mode === "clock reversal" ? 1 : 0) };
    const cancel = vi.fn();
    let close = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from("paste-timing:-:10000\n"));
        close = () => controller.close();
      },
      cancel,
    });
    const timing = observePaste(stop, false, stream, Promise.resolve(0));
    if (mode === "expired") vi.advanceTimersByTime(300_000);
    timing.dispatched();
    timing.record();
    if (mode === "cleared") fixture.generation++;
    if (mode !== "lingering") close();
    await vi.advanceTimersByTimeAsync(101);
    expect(cancel).toHaveBeenCalledTimes(mode === "lingering" ? 1 : 0);
    expect(fixture.record).not.toHaveBeenCalled();
  },
);

it.skipIf(process.platform === "win32").for(["Fn", "toggle", "failed exit", "untimed"])(
  "keeps real helper status, timing and cleanup separate (%s)", async (mode, { onTestFinished }) => {
    const directory = mkdtempSync(join(tmpdir(), "paste-timing-"));
    const platform = pinPlatform("darwin");
    const clock = vi.spyOn(performance, "now").mockReturnValue(20);
    fixture.cue.mockImplementation(() => clock.mockReturnValue(600));
    onTestFinished(() => {
      clock.mockRestore();
      restorePlatform(platform);
      rmSync(directory, { recursive: true, force: true });
    });
    const release = mode === "Fn" ? 123 : undefined;
    fixture.helper = join(directory, "dictation-target");
    writeFileSync(fixture.helper, `#!/bin/sh
set -eu
test "$#" = 0
test "$CROSS_RECORDER_PASTE_TIMING" = "${mode === "untimed" ? "" : "1"}"
test "$CROSS_RECORDER_FN_RELEASE_US" = "${release ?? ""}"
echo ready
test "$(cat)" = hello
echo paste-sent
echo 'paste-timing:${release ? "123000" : "-"}:5000' >&2
exit ${mode === "failed exit" ? 1 : 0}
`, { mode: 0o700 });
    const service = new DictationService(undefined, () => ({ status: "done", text: "hello" }));
    const { token } = service.begin();
    const notify = vi.fn();
    const stop = mode === "untimed" ? undefined : captureDictationStop(1);
    clock.mockReturnValue(100);
    service.requestTranscriptionAndInsertion(token, "clip", notify, undefined, undefined, undefined, undefined, release, stop);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
    expect(fixture.cue).toHaveBeenCalledExactlyOnceWith("complete");
    expect(notify.mock.calls[0]?.[0].status).toBe(mode === "failed exit" ? "copy" : "paste-sent");
    if (mode === "Fn") await vi.waitFor(() => expect(fixture.record).toHaveBeenCalledExactlyOnceWith(123, 128));
    else if (mode === "toggle") await vi.waitFor(() => expect(fixture.record).toHaveBeenCalledExactlyOnceWith(81, 86));
    else expect(fixture.record).not.toHaveBeenCalled();
  },
);
