import { afterEach, describe, expect, it, vi } from "vitest";
import { MicrophoneCapture } from "./MicrophoneCapture.js";
import { SystemAudioCapture } from "./SystemAudioCapture.js";
import { createMockStream, createMockTrack } from "./testHelpers/mockMediaStream.js";

describe("device prompts during startup", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(["mic", "display", "display with video fallback"])("releases a late %s grant without replacing the next stream", async (kind) => {
    const controller = new AbortController();
    const prompt = Promise.withResolvers<ReturnType<typeof createMockStream>>();
    const current = createMockTrack();
    const request = vi.fn();
    const fallback = kind === "display with video fallback";
    if (fallback) request.mockRejectedValueOnce(new DOMException("Unsupported", "NotSupportedError"));
    request.mockReturnValueOnce(prompt.promise).mockResolvedValue(createMockStream([current]));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: request, getDisplayMedia: request } });
    const mic = new MicrophoneCapture();
    const display = new SystemAudioCapture(48000, 2);
    const start = (signal?: AbortSignal) => kind === "mic" ? mic.start("usb", signal) : display.start(signal);
    const first = start(controller.signal);
    if (fallback) await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    else expect(request).toHaveBeenCalledOnce();
    controller.abort();
    await expect(first).rejects.toBe(controller.signal.reason);

    await start();
    const late = createMockStream([createMockTrack()], fallback ? [createMockTrack("video")] : []);
    prompt.resolve(late);
    await vi.dynamicImportSettled();
    for (const track of late.getTracks()) {
      expect(track.stop).toHaveBeenCalledOnce();
      expect(track.addEventListener).not.toHaveBeenCalled();
    }
    expect(current.stop).not.toHaveBeenCalled();
    (kind === "mic" ? mic : display).stop();
    expect(current.stop).toHaveBeenCalledOnce();
  });

  it("does not reopen display selection after a cancelled audio-only request fails", async () => {
    const controller = new AbortController();
    const prompt = Promise.withResolvers<MediaStream>();
    const getDisplayMedia = vi.fn().mockReturnValueOnce(prompt.promise);
    vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia } });
    const first = new SystemAudioCapture(48000, 2).start(controller.signal);
    controller.abort();
    await expect(first).rejects.toBe(controller.signal.reason);
    prompt.reject(new DOMException("Unsupported", "NotSupportedError"));
    await vi.dynamicImportSettled();
    expect(getDisplayMedia).toHaveBeenCalledOnce();
  });
});
