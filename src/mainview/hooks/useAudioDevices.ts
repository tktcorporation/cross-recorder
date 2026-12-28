import { useCallback, useEffect, useRef, useState } from "react";
import { beginDeviceScan, useRecordingStore } from "../stores/recordingStore.js";
import { MicrophoneCapture } from "@audio/MicrophoneCapture.js";
import type { AudioDevice } from "@shared/types.js";
import { useRpc } from "./useRpc.js";

export function useAudioDevices() {
  const devices = useRecordingStore((s) => s.devices);
  const setDevices = useRecordingStore((s) => s.setDevices);
  const selectedMicId = useRecordingStore((s) => s.selectedMicId);
  const setSelectedMicId = useRecordingStore((s) => s.setSelectedMicId);
  const native = useRecordingStore((s) => s.nativeMicAvailable);
  const { request } = useRpc();
  const revision = useRef(0);
  const manual = useRef(false);
  const [notice, setNotice] = useState("");

  const enumerate = useCallback(async (explicit = false, requestAccess = false) => {
    if (manual.current) return;
    const version = ++revision.current;
    const scan = beginDeviceScan();
    manual.current = explicit;
    if (explicit) setNotice("Checking microphones…");
    try {
      const list = native
        ? await request.listMicrophones()
        : await MicrophoneCapture.enumerateDevices(requestAccess);
      if (version !== revision.current) return;
      setDevices(list, scan);
      const found = useRecordingStore.getState().devices.some((d) => d.deviceId !== "default");
      setNotice(explicit && !found ? "Check your microphone connection and access in Settings." : "");
    } catch {
      if (explicit && version === revision.current) {
        setNotice("Check microphone access in Settings, then refresh.");
      }
    } finally {
      if (version === revision.current) manual.current = false;
    }
  }, [native, request, setDevices]);

  useEffect(() => {
    // Native shortcuts don't unlock WebKit media device names. Enumerate
    // directly through AVFoundation on macOS, without requesting access.
    const refresh = () => { void enumerate(); };
    refresh();
    const unsubscribe = useRecordingStore.subscribe((next, prev) => {
      if (!native && next.sessionState.type === "recording" && prev.sessionState.type !== "recording" &&
          next.sessionState.activeTracks.includes("mic")) refresh();
    });
    navigator.mediaDevices?.addEventListener("devicechange", refresh);
    window.addEventListener("focus", refresh);
    const onDeviceListChanged = (e: Event) => {
      if (native || manual.current) return;
      revision.current++;
      setDevices((e as CustomEvent<{ devices: AudioDevice[] }>).detail.devices);
    };
    window.addEventListener("device-list-changed", onDeviceListChanged);

    return () => {
      revision.current++;
      manual.current = false;
      unsubscribe();
      navigator.mediaDevices?.removeEventListener("devicechange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("device-list-changed", onDeviceListChanged);
    };
  }, [enumerate, native, setDevices]);

  const needsAccess = !native && !devices.some((d) => d.deviceId !== "default" && d.label);
  return {
    devices, selectedMicId, needsAccess, notice,
    refresh: () => enumerate(true, needsAccess),
    setSelectedMicId: (id: string | null) => {
      setNotice("");
      setSelectedMicId(id);
    },
  };
}
