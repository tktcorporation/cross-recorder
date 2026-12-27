import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PermissionReport } from "@shared/permissions.js";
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

it("keeps the previous report until an unused shortcut expires and accepts a real unknown result", async () => {
  const read = vi.fn<() => Promise<PermissionReport>>()
    .mockResolvedValueOnce({ microphone: "granted" })
    .mockResolvedValueOnce({ retryAfterMs: 501 })
    .mockResolvedValueOnce({});
  const apply = vi.fn();
  const stop = watchPermission(read, apply);
  await vi.runAllTimersAsync();
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(500);
  expect(read).toHaveBeenCalledTimes(2);
  expect(apply).toHaveBeenCalledExactlyOnceWith({ microphone: "granted" });
  await vi.runAllTimersAsync();
  expect(read).toHaveBeenCalledTimes(3);
  expect(apply).toHaveBeenCalledTimes(2);
  expect(apply).toHaveBeenLastCalledWith({});
  stop();
});

it.each(["blur", "hide", "stop", "recording", "new check"])("drops a deferred check after %s", async (event) => {
  const read = vi.fn<() => Promise<PermissionReport>>()
    .mockResolvedValueOnce({ retryAfterMs: 501 })
    .mockResolvedValue({ speech: "granted" });
  const apply = vi.fn();
  const stop = watchPermission(read, apply);
  await vi.advanceTimersByTimeAsync(100);
  expect(read).toHaveBeenCalledOnce();
  if (event === "blur") window.dispatchEvent(new Event("blur"));
  if (event === "hide") {
    Object.assign(document, { hidden: true });
    document.dispatchEvent(new Event("visibilitychange"));
    Object.assign(document, { hidden: false });
  }
  if (event === "stop") stop();
  if (event === "recording") useRecordingStore.getState().setSessionState({ type: "acquiring", requestedTracks: ["mic"] });
  if (event === "new check") window.dispatchEvent(new Event("focus"));
  await vi.runAllTimersAsync();
  expect(read).toHaveBeenCalledTimes(event === "new check" ? 2 : 1);
  expect(apply).toHaveBeenCalledTimes(event === "new check" ? 1 : 0);
  stop();
});
