import { useEffect } from "react";
import { useRecordingStore } from "../stores/recordingStore.js";
import { MicrophoneCapture } from "@audio/MicrophoneCapture.js";
import type { AudioDevice } from "@shared/types.js";

export function useAudioDevices() {
  const devices = useRecordingStore((s) => s.devices);
  const setDevices = useRecordingStore((s) => s.setDevices);
  const selectedMicId = useRecordingStore((s) => s.selectedMicId);
  const setSelectedMicId = useRecordingStore((s) => s.setSelectedMicId);

  useEffect(() => {
    // Do not prompt for access on launch. Refresh device names once the
    // first explicit microphone capture has unlocked them.
    let revision = 0;
    const enumerate = () => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const request = ++revision;
      void MicrophoneCapture.enumerateDevices().then((list) => {
        if (request === revision) setDevices(list);
      }, () => { /* The OS may restrict enumeration before capture. */ });
    };
    enumerate();
    const unsubscribe = useRecordingStore.subscribe((next, prev) => {
      if (next.sessionState.type === "recording" && prev.sessionState.type !== "recording" &&
          next.sessionState.activeTracks.includes("mic")) enumerate();
    });
    navigator.mediaDevices?.addEventListener("devicechange", enumerate);

    // Listen for device list changes from bun process
    const onDeviceListChanged = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        devices: AudioDevice[];
      };
      revision++;
      setDevices(detail.devices);
    };
    window.addEventListener("device-list-changed", onDeviceListChanged);

    return () => {
      revision++;
      unsubscribe();
      navigator.mediaDevices?.removeEventListener("devicechange", enumerate);
      window.removeEventListener("device-list-changed", onDeviceListChanged);
    };
  }, [setDevices]);

  return { devices, selectedMicId, setSelectedMicId };
}
