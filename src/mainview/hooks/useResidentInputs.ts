import { useLayoutEffect } from "react";
import type { CrossRecorderRPC, ResidentInputs } from "@shared/rpc-schema.js";
import type { AudioDevice } from "@shared/types.js";
import { rpc } from "../rpc.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { recordingBusy, useRecordingStore } from "../stores/recordingStore.js";

type Choice = CrossRecorderRPC["webview"]["messages"]["chooseResidentMicrophone"];
type Menu = Pick<ResidentInputs, "revision" | "profile" | "editable"> & {
  selectedMicId: string | null;
  devices: AudioDevice[];
};

function newRevision(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  // WebKit can reserve randomUUID for secure origins, even for local app pages.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte, i) => {
    if (i === 6) byte = (byte & 0x0f) | 0x40;
    if (i === 8) byte = (byte & 0x3f) | 0x80;
    return ([4, 6, 8, 10].includes(i) ? "-" : "") + byte.toString(16).padStart(2, "0");
  }).join("");
}

function nativeInputs(devices: AudioDevice[]) {
  // The first of the 32 menu entries is reserved for System Default.
  return devices.filter((d) => d.kind === "audioinput" && /^avf:[a-f0-9]+$/.test(d.deviceId)).slice(0, 31);
}

function sameInputs(a: AudioDevice[], b: AudioDevice[]) {
  return a.length === b.length && a.every((d, i) => d.deviceId === b[i]?.deviceId && d.label === b[i]?.label);
}

function microphoneLabels(devices: AudioDevice[]) {
  const labels = ["System Default"];
  const encoder = new TextEncoder();
  for (const device of devices) {
    const name = device.label.normalize("NFC").replace(/[\s\p{Cc}\p{Cf}\p{Cs}]+/gu, " ").trim() || "Microphone";
    // Reserve room for an ASCII suffix even when truncation causes the collision.
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? "" : ` (${n})`;
      const { read } = encoder.encodeInto(name, new Uint8Array(96 - suffix.length));
      const label = name.slice(0, read).trimEnd() + suffix;
      if (labels.includes(label)) continue;
      labels.push(label);
      break;
    }
  }
  return labels;
}

export function useResidentInputs(active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    let mounted = true;
    let attempt = 0;
    let menu: Menu | undefined;

    async function publish() {
      const state = useRecordingStore.getState();
      const { audioMode, selectedMicId, nativeMicAvailable, devices } = state;
      const editable = mounted && state.platform === "darwin" && !recordingBusy(state) &&
        useDictationStore.getState().phase === "idle";
      const inputs = editable && nativeMicAvailable ? nativeInputs(devices) : [];
      if (menu?.profile === audioMode && menu.editable === editable &&
          menu.selectedMicId === selectedMicId && sameInputs(menu.devices, inputs)) return;
      const revision = newRevision();
      menu = { revision, profile: audioMode, editable, selectedMicId, devices: inputs };
      try {
        await rpc.send.residentInputs({
          revision, profile: audioMode, editable,
          microphones: editable ? microphoneLabels(inputs) : [],
          selected: editable ? [null, ...inputs.map((d) => d.deviceId)].indexOf(selectedMicId) : -1,
        });
      } catch {
        // A disconnected status item must not interrupt a recorder transition.
        if (menu?.revision === revision) menu = undefined;
      }
    }

    async function choose(event: Event) {
      const choice = (event as CustomEvent<Choice>).detail;
      if (!menu?.editable || menu.revision !== choice?.revision || !Number.isInteger(choice.index) ||
          choice.index < 0 || choice.index > menu.devices.length) return;
      const current = ++attempt;
      if (choice.index === 0) return useRecordingStore.getState().setSelectedMicId(null);
      const offered = menu;
      const device = offered.devices[choice.index - 1];
      if (!device) return;
      // Hidden WebViews may miss a devicechange. Never apply an old index to a
      // new device or profile, even if the two display names are identical.
      const fresh = await rpc.request.listMicrophones({}).catch(() => []);
      if (attempt !== current || menu !== offered) return;
      if (!sameInputs(menu.devices, nativeInputs(fresh))) return useRecordingStore.getState().setDevices(fresh);
      useRecordingStore.getState().setSelectedMicId(device.deviceId);
    }

    // Revoke a pending selection synchronously, including starts and stops
    // that React may batch into one render. Ignore meter and clock updates.
    const unsubscribe = useRecordingStore.subscribe((next, prev) => {
      if (next.platform !== prev.platform || next.sessionState !== prev.sessionState ||
          next.audioMode !== prev.audioMode || next.selectedMicId !== prev.selectedMicId ||
          next.nativeMicAvailable !== prev.nativeMicAvailable || next.devices !== prev.devices ||
          next.fileTranscription !== prev.fileTranscription || next.recordings !== prev.recordings) void publish();
    });
    const unsubscribeDictation = useDictationStore.subscribe((next, prev) => {
      if (next.phase !== prev.phase) void publish();
    });
    window.addEventListener("choose-resident-microphone", choose);
    void publish();
    return () => {
      mounted = false;
      unsubscribe();
      unsubscribeDictation();
      window.removeEventListener("choose-resident-microphone", choose);
      void publish();
    };
  }, [active]);
}
