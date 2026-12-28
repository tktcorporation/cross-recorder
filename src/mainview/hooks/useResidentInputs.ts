import { useLayoutEffect } from "react";
import type { CrossRecorderRPC, ResidentInputs } from "@shared/rpc-schema.js";
import type { AudioDevice } from "@shared/types.js";
import { rpc } from "../rpc.js";
import { useDictationStore } from "../stores/dictationStore.js";
import { beginDeviceScan, recordingBusy, useRecordingStore } from "../stores/recordingStore.js";

type Choice = CrossRecorderRPC["webview"]["requests"]["chooseResidentMicrophone"]["params"];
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

function nativeInputs(devices: AudioDevice[], selected: string | null) {
  // The first of the 32 menu entries is reserved for System Default.
  const available = devices.filter((d) => d.kind === "audioinput" && /^avf:[a-f0-9]+$/.test(d.deviceId));
  const inputs = available.slice(0, 31);
  const current = available.find(d => d.deviceId === selected);
  if (current && !inputs.includes(current)) inputs[30] = current;
  return inputs;
}

function sameInputs(a: AudioDevice[], b: AudioDevice[]) {
  return a.length === b.length && a.every((d, i) => d.deviceId === b[i]?.deviceId && d.label === b[i]?.label && d.isDefault === b[i]?.isDefault);
}

function microphoneLabels(devices: AudioDevice[]) {
  const labels = ["System Default"];
  const encoder = new TextEncoder();
  for (const device of devices) {
    const base = device.label.normalize("NFC").replace(/[\s\p{Cc}\p{Cf}\p{Cs}]+/gu, " ").trim() || "Microphone";
    // Match Recorder's disambiguation without handing the helper a full identifier.
    const duplicate = device.deviceId.length > 8 && devices.some(d => d !== device && d.label === device.label);
    const name = duplicate ? `${device.deviceId.slice(-4)} · ${base}` : base;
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
  // An accepted choice belongs to the recorder. Hiding the menu for
  // Settings revokes new commands, but only unmounting releases the owner.
  useLayoutEffect(() => () => {
    useRecordingStore.setState({ pendingMicChoice: null });
  }, []);

  useLayoutEffect(() => {
    if (!active) return;
    let mounted = true;
    let refreshing: number | undefined;
    let menu: Menu | undefined;

    async function publish() {
      const state = useRecordingStore.getState();
      const { audioMode, selectedMicId, nativeMicAvailable, devices } = state;
      const editable = mounted && state.platform === "darwin" && !recordingBusy(state) &&
        useDictationStore.getState().phase === "idle";
      // Menu rows may change while a newer probe is in flight. Only revoke
      // the probe if its profile or permission to edit went away.
      if (!editable || !nativeMicAvailable || menu?.profile !== audioMode) refreshing = undefined;
      const inputs = editable && nativeMicAvailable ? nativeInputs(devices, selectedMicId) : [];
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

    async function refresh() {
      const { nativeMicAvailable, pendingMicChoice } = useRecordingStore.getState();
      if (refreshing || !menu?.editable || !nativeMicAvailable || pendingMicChoice) return;
      const scan = beginDeviceScan();
      refreshing = scan;
      try {
        // Hidden WebViews can miss devicechange. Keep the last list if this
        // probe fails and try again on the next menu open.
        const fresh = await rpc.request.listMicrophones({});
        if (mounted && refreshing === scan && !useRecordingStore.getState().pendingMicChoice) {
          useRecordingStore.getState().setDevices(fresh, scan);
        }
      } catch {
        // A failed probe is not evidence that a microphone was disconnected.
      } finally {
        if (refreshing === scan) refreshing = undefined;
      }
    }

    function unavailable() {
      useRecordingStore.setState(state => ({
        pendingMicChoice: null, failedMicChoices: { ...state.failedMicChoices, [state.audioMode]: true },
      }));
    }

    function choose(event: Event) {
      const choice = (event as CustomEvent<Choice>).detail;
      if (!menu?.editable || menu.profile !== choice?.profile ||
          !Number.isInteger(choice.index) || choice.index < 0 || choice.index >= 32) return;
      if (menu.revision !== choice.revision) {
        // A background refresh can remove or reorder a row while it's
        // visible. Never use the same index in the new list or start on
        // the old mic after a rejected click.
        if (!useRecordingStore.getState().pendingMicChoice) unavailable();
        return;
      }
      if (choice.index === 0) return useRecordingStore.getState().setSelectedMicId(null);
      const device = menu.devices[choice.index - 1];
      if (!device) return;
      // A newer Recorder scan may have already published by the time
      // confirmation returns. Resolve identities against the accepted list.
      const scan = beginDeviceScan();
      const pending: Promise<boolean> = Promise.resolve()
        .then(() => rpc.request.listMicrophones({}))
        .then(fresh => {
          const state = useRecordingStore.getState();
          if (state.pendingMicChoice !== pending) return false;
          state.setDevices(fresh, scan);
          const current = useRecordingStore.getState();
          if (current.pendingMicChoice !== pending ||
              !current.devices.some(d => d.deviceId === device.deviceId)) return false;
          current.setSelectedMicId(device.deviceId);
          return true;
        })
        .catch(() => false)
        .finally(() => {
          const state = useRecordingStore.getState();
          if (state.pendingMicChoice === pending) {
            // Successful choices clear the pending request when the selection
            // is saved. A failure must reach even a shortcut pressed later.
            unavailable();
          }
        });
      useRecordingStore.setState({ pendingMicChoice: pending });
    }

    // Revoke a menu synchronously, even when React batches a start and stop.
    const unsubscribe = useRecordingStore.subscribe((next, prev) => {
      if (next.platform !== prev.platform || next.sessionState !== prev.sessionState ||
          next.audioMode !== prev.audioMode || next.selectedMicId !== prev.selectedMicId ||
          next.nativeMicAvailable !== prev.nativeMicAvailable || next.devices !== prev.devices ||
          next.fileTranscription !== prev.fileTranscription || next.recordings !== prev.recordings) void publish();
    });
    const unsubscribeDictation = useDictationStore.subscribe((next, prev) => {
      if (next.phase !== prev.phase) void publish();
    });
    window.addEventListener("refresh-resident-microphones", refresh);
    window.addEventListener("choose-resident-microphone", choose);
    void publish();
    return () => {
      mounted = false;
      unsubscribe();
      unsubscribeDictation();
      window.removeEventListener("refresh-resident-microphones", refresh);
      window.removeEventListener("choose-resident-microphone", choose);
      void publish();
    };
  }, [active]);
}
