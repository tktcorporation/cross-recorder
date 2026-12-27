import type { Meta, StoryObj } from "@storybook/react-vite";
import type { Access, PermissionKind, PermissionReport } from "@shared/permissions.js";
import { expect, fn, spyOn, waitFor } from "storybook/test";
import App from "../../src/mainview/App";
import { useDictationStore } from "../../src/mainview/stores/dictationStore";
import { resetRpc, savedSpeech } from "./electrobun-view";
import { dictation, recording } from "./fixtures";

let report: PermissionReport;
let actions: (PermissionKind | `settings:${PermissionKind}` | "copy")[];

function macSetup(microphone: Access, speech: "apple" | "api" = "apple") {
  actions = [];
  report = { microphone, speech: "prompt", accessibility: "not-granted", screen: "not-granted" };
  resetRpc([recording], "desktop", "ready", {
    async getPlatform() {
      return { platform: "darwin", nativeMicAvailable: true, nativeSystemAudioAvailable: true };
    },
    async listMicrophones() { return []; },
    async getTranscriptionConfig() {
      return speech === "apple" ? { ...savedSpeech, nativeAvailable: true } : {
        useNative: false, nativeAvailable: true, language: "en",
        apiKey: "fixture", apiBaseUrl: "https://speech.example/v1", model: "sample",
      };
    },
    async getPermissionStatus() { return { ...report }; },
    async requestDictationAccess({ kind }) {
      actions.push(kind);
      report[kind] = "granted";
      return { success: true };
    },
    async requestAccessibilityAccess() {
      actions.push("accessibility");
      // The request succeeds, but the user must still grant access in System Settings.
      return { success: true };
    },
    async openPermissionSettings({ kind }) {
      actions.push(`settings:${kind}`);
      return { success: true };
    },
    async copyDictationText() {
      actions.push("copy");
      return { success: true };
    },
  });
  useDictationStore.setState({ enabled: true });
  const webView = spyOn(navigator.permissions, "query").mockResolvedValue(
    Object.assign(new EventTarget(), { name: "microphone", state: "denied" as const, onchange: null }),
  );
  return () => webView.mockRestore();
}

const meta = {
  component: App,
  tags: ["visual"],
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Microphone: Story = {
  beforeEach() { return macSetup("prompt"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /Allow microphone access/ }));
    await expect(await canvas.findByRole("button", { name: "Allow microphone" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: /Allow speech recognition|Allow Accessibility/ })).not.toBeInTheDocument();
    const setup = canvas.getByRole("region", { name: "Set up dictation" });
    await expect(setup).not.toHaveTextContent(/System audio|Permissions & shortcut help/i);
    await expect(canvas.getByRole("textbox", { name: "Practice field" })).toBeEnabled();
    await expect(actions).toEqual([]);
  },
};

export const AppleSpeech: Story = {
  beforeEach: Microphone.beforeEach,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /Allow microphone access/ }));
    const mic = await canvas.findByRole("button", { name: "Allow microphone" });
    const field = canvas.getByRole("textbox", { name: "Practice field" });
    await userEvent.click(field);
    await userEvent.click(mic);
    const speech = await canvas.findByRole("button", { name: "Allow speech recognition" });
    await expect(actions).toEqual(["microphone"]);
    await expect(field).toHaveFocus();
    await userEvent.click(speech);
    const accessibility = await canvas.findByRole("button", { name: "Allow Accessibility" });
    await expect(actions).toEqual(["microphone", "speech"]);
    await userEvent.click(accessibility);
    const settings = await canvas.findByRole("button", { name: "Open settings" });
    await waitFor(() => expect(settings).toBeEnabled());
    await expect(field).toHaveFocus();
    await userEvent.click(settings);
    const retry = await canvas.findByRole("button", { name: "Check again" });
    await userEvent.type(field, "Rehearsal starts at ten.");
    report.accessibility = "granted";
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(retry).not.toBeInTheDocument());
    await expect(canvas.queryByRole("button", { name: /^Allow |Open settings|Check again/ })).not.toBeInTheDocument();
    await expect(field).toHaveFocus();
    await expect(field).toHaveValue("Rehearsal starts at ten.");
    await expect(actions).toEqual(["microphone", "speech", "accessibility", "settings:accessibility"]);
  },
};

export const RecheckMicrophone: Story = {
  beforeEach() { return macSetup("denied"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /Allow microphone access/ }));
    await userEvent.click(await canvas.findByRole("button", { name: "Open settings" }));
    const retry = await canvas.findByRole("button", { name: "Check again" });
    report.microphone = "granted";
    await userEvent.click(retry);
    await expect(await canvas.findByRole("button", { name: "Allow speech recognition" })).toBeEnabled();
    await expect(actions).toEqual(["settings:microphone"]);
  },
};

export const ApiPractice: Story = {
  beforeEach() { return macSetup("granted", "api"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /Allow text insertion/ }));
    const accessibility = await canvas.findByRole("button", { name: "Allow Accessibility" });
    await expect(canvas.queryByRole("button", { name: /Allow microphone|Allow speech recognition/ })).not.toBeInTheDocument();
    const field = canvas.getByRole("textbox", { name: "Practice field" });
    await userEvent.click(field);
    const { begin, finish } = useDictationStore.getState();
    const finishDictation = fn(async () => ({ success: true }));
    begin({
      beginDictation: async () => ({ token: dictation.token }),
      finishDictation,
      discardDictation: async () => ({ success: true }),
    });
    await expect(await canvas.findByText(/Listening…/)).toBeVisible();
    await expect(accessibility).toBeDisabled();
    await expect(field).toHaveFocus();
    finish(dictation.recordingId);
    await waitFor(() => expect(finishDictation).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new CustomEvent("dictation-result", {
      detail: { ...dictation, status: "copy", reason: "permission", copiedToClipboard: false },
    }));
    await expect(await canvas.findByText("Added to practice field.")).toBeVisible();
    await expect(field).toHaveValue(dictation.text);
    await waitFor(() => expect(accessibility).toBeEnabled());
    await expect(actions).toEqual([]);
  },
};
