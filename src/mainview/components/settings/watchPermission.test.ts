import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDictationStore } from "../../stores/dictationStore.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { watchPermission } from "./watchPermission.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true }));
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => setTimeout(callback, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useRecordingStore.getState().reset();
  useDictationStore.setState({ phase: "idle" });
});

it("checks once per visible activation, even in an embedded view without focus", async () => {
  const read = vi.fn(async () => "granted");
  Object.assign(document, { hidden: true });
  const stop = watchPermission(read, vi.fn());
  await vi.runAllTimersAsync();
  Object.assign(document, { hidden: false, hasFocus: () => false });
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  await vi.runAllTimersAsync();
  expect(read).toHaveBeenCalledOnce();
  stop();
  window.dispatchEvent(new Event("focus"));
  await vi.runAllTimersAsync();
  expect(read).toHaveBeenCalledOnce();
});

it("waits for activation when a resident shortcut finishes in another app", async () => {
  const read = vi.fn(async () => "granted");
  Object.assign(document, { hasFocus: () => false });
  const stop = watchPermission(read, vi.fn(), true);
  await vi.runAllTimersAsync();
  expect(read).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("focus"));
  await vi.runAllTimersAsync();
  expect(read).toHaveBeenCalledOnce();
  stop();
});

it("does not probe if a shortcut starts before the scheduled check", async () => {
  const read = vi.fn(async () => "granted");
  const stop = watchPermission(read, vi.fn());
  useRecordingStore.getState().setSessionState({ type: "acquiring", requestedTracks: ["mic"] });
  await vi.runAllTimersAsync();
  useRecordingStore.getState().setSessionState({ type: "idle" });
  useDictationStore.setState({ phase: "transcribing" });
  window.dispatchEvent(new Event("focus"));
  await vi.runAllTimersAsync();
  expect(read).not.toHaveBeenCalled();
  stop();
});

it("drops delayed reports after a new focus check or leaving setup", async () => {
  const old = Promise.withResolvers<string>();
  const late = Promise.withResolvers<string>();
  const read = vi.fn<() => Promise<string>>()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce("granted")
    .mockReturnValueOnce(late.promise);
  const apply = vi.fn();
  const stop = watchPermission(read, apply);
  await vi.runAllTimersAsync();
  window.dispatchEvent(new Event("focus"));
  await vi.runAllTimersAsync();
  old.resolve("denied");
  window.dispatchEvent(new Event("focus"));
  await vi.runAllTimersAsync();
  stop();
  late.resolve("denied");
  await late.promise;
  expect(read).toHaveBeenCalledTimes(3);
  expect(apply).toHaveBeenCalledExactlyOnceWith("granted");
});
