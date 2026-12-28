import type { Meta, StoryObj } from "@storybook/react-vite";
import type { FileTranscriptionCommand, FileTranscriptionState } from "@shared/fileTranscription.js";
import type { Access } from "@shared/permissions.js";
import { expect, waitFor } from "storybook/test";
import App from "../../src/mainview/App";
import { useRecordingStore } from "../../src/mainview/stores/recordingStore";
import { useUpdateStore } from "../../src/mainview/stores/updateStore";
import { resetRpc, savedSpeech } from "./electrobun-view";
import { recording } from "./fixtures";

let state: FileTranscriptionState;
let speech: Access;
const commands: FileTranscriptionCommand[] = [];
const ready = { phase: "ready", language: "en-GB", revision: 1 } as const;

function mac(initial: FileTranscriptionState, access: Access = "granted") {
  state = initial;
  speech = access;
  commands.length = 0;
  resetRpc([recording], "desktop", "ready", {
    async getFileTranscription() { return state; },
    async getPermissionStatus() {
      return { speech, microphone: "denied", accessibility: "not-granted", screen: "not-granted" };
    },
    async fileTranscription(command) {
      commands.push(command);
      const revision = command.revision + 1;
      switch (command.action) {
        case "choose": return state = { phase: "choosing", language: command.language, revision };
        case "request-speech": return state = { ...state, revision };
        case "dismiss": return state = { phase: "idle", revision };
        case "reveal": return state;
      }
    },
  });
}

function publish(next: FileTranscriptionState) {
  state = next;
  window.dispatchEvent(new CustomEvent("file-transcription-status", { detail: next }));
}

const meta = {
  component: App,
  tags: ["visual"],
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ChooseAudio: Story = {
  beforeEach() { mac(ready); },
  play: async ({ canvas, userEvent }) => {
    const language = await canvas.findByRole("combobox", { name: "Language" });
    await expect(language).toHaveValue("en-GB");
    await expect(canvas.queryByRole("option", { name: "Detect automatically" })).not.toBeInTheDocument();
    await expect(canvas.getByText("On this Mac · TXT in Downloads")).toBeVisible();
    await expect(commands).toEqual([]);
    await userEvent.selectOptions(language, "ja");
    await userEvent.click(await canvas.findByRole("button", { name: "Choose audio…" }));
    await expect(await canvas.findByText("Choosing audio…")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
    await expect(commands).toEqual([{ action: "choose", revision: 1, language: "ja" }]);
    // Cancelling the native picker restores the file choice, leaving dictation alone.
    publish({ phase: "ready", language: "ja", revision: 3 });
    await expect(await canvas.findByRole("button", { name: "Choose audio…" })).toBeEnabled();
    await expect(canvas.getByRole("combobox", { name: "Language" })).toHaveValue("ja");
    await expect(savedSpeech.language).toBe("en");
  },
};

export const SpeechAccess: Story = {
  beforeEach() { mac(ready, "prompt"); },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "Allow speech recognition" })).toBeEnabled();
    await expect(canvas.getByRole("region", { name: "Transcribe audio file" })).not.toHaveTextContent(/microphone|accessibility|screen/i);
    await expect(commands).toEqual([]);
  },
};

export const SpeechDenied: Story = {
  beforeEach: SpeechAccess.beforeEach,
  play: async ({ canvas, userEvent }) => {
    const allow = await canvas.findByRole("button", { name: "Allow speech recognition" });
    speech = "denied";
    await userEvent.click(allow);
    await expect(await canvas.findByText(/Enable Cross Recorder in System Settings/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Choose audio…" })).not.toBeInTheDocument();
    await expect(commands).toEqual([{ action: "request-speech", revision: 1 }]);
  },
};

export const Transcribing: Story = {
  beforeEach() { mac({ phase: "ready", revision: 1 }, "unknown"); },
  play: async ({ canvas, userEvent }) => {
    const check = await canvas.findByRole("button", { name: "Check again" });
    speech = "granted";
    await userEvent.click(check);
    const choose = await canvas.findByRole("button", { name: "Choose audio…" });
    await expect(choose).toBeDisabled();
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Language" }), "Other…");
    const input = canvas.getByRole("textbox", { name: "Language code" });
    await userEvent.type(input, "zh-");
    await expect(choose).toBeDisabled();
    await userEvent.type(input, "Hant-TW");
    await userEvent.click(choose);
    await expect(commands).toEqual([{ action: "choose", revision: 1, language: "zh-Hant-TW" }]);
    publish({ phase: "working", revision: 3 });
    await expect(await canvas.findByText("Transcribing on this Mac…")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
  },
};

export const Retry: Story = {
  beforeEach() { mac({ ...ready, phase: "error", error: "decode" }); },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/Couldn’t read this audio/)).toBeVisible();
    await expect(await canvas.findByRole("button", { name: "Choose audio…" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Show in Finder" })).not.toBeInTheDocument();
  },
};

export const Saved: Story = {
  beforeEach() { mac({ phase: "done", outputName: "Sample rehearsal (2).txt", revision: 4 }); },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("Transcript saved in Downloads")).toBeVisible();
    await expect(canvas.getByText("Sample rehearsal (2).txt")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Show in Finder" }));
    await expect(commands).toEqual([{ action: "reveal", revision: 4 }]);
  },
};

export const MissingResult: Story = {
  beforeEach: Saved.beforeEach,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Show in Finder" }));
    publish({ phase: "error", error: "reveal", revision: 5 });
    await expect(await canvas.findByText(/Couldn’t show the transcript/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Show in Finder" })).not.toBeInTheDocument();
    await expect(commands).toEqual([{ action: "reveal", revision: 4 }]);
  },
};

export const Partial: Story = {
  beforeEach() { mac({ phase: "working", revision: 3 }); },
  play: async ({ canvas }) => {
    await canvas.findByText("Transcribing on this Mac…");
    // A result missed while the resident window was closed is restored on focus.
    state = { phase: "partial", outputName: "Sample rehearsal (partial).txt", revision: 4 };
    window.dispatchEvent(new Event("focus"));
    await expect(await canvas.findByText("Partial transcript saved in Downloads")).toBeVisible();
    await expect(canvas.getByText(/See the end for unrecognized intervals/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Show in Finder" })).toBeEnabled();
  },
};

export const RestartToUpdate: Story = {
  tags: ["!visual"],
  beforeEach() {
    mac(ready);
    return () => useUpdateStore.getState().reset();
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    const choose = await canvas.findByRole("button", { name: "Choose audio…" });
    window.dispatchEvent(new CustomEvent("update-status", { detail: { status: "ready", message: "" } }));
    const restart = await canvas.findByRole("button", { name: "Restart to update" });
    await expect(restart).toBeEnabled();
    await userEvent.click(choose);
    await canvas.findByText("Choosing audio…");
    await expect(restart).toBeDisabled();
    publish({ phase: "working", revision: 3 });
    await canvas.findByText("Transcribing on this Mac…");
    await expect(restart).toBeDisabled();
    publish({ phase: "done", revision: 4, outputName: "Sample rehearsal.txt" });
    await canvas.findByText("Transcript saved in Downloads");
    await expect(restart).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
  },
};

export const RetryRestart: Story = {
  tags: ["!visual"],
  beforeEach() {
    resetRpc([recording], "desktop", "ready", {
      async getFileTranscription() { return { phase: "idle", revision: 0 }; },
      async applyUpdate() { return { success: false, error: "Restart postponed. Try again." }; },
    });
    return () => useUpdateStore.getState().reset();
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    await canvas.findByText("Speech recognition");
    useUpdateStore.getState().setStatus("ready", "");
    const restart = await canvas.findByRole("button", { name: "Restart to update" });
    const { setRecordings } = useRecordingStore.getState();
    setRecordings([{ ...recording, transcription: { status: "transcribing", trackKind: "mic" } }]);
    await waitFor(() => expect(restart).toBeDisabled());
    setRecordings([recording]);
    await waitFor(() => expect(restart).toBeEnabled());
    await userEvent.click(restart);
    await expect(await canvas.findByText("Recorder was busy. Try again.")).toBeVisible();
    await expect(restart).toBeEnabled();
    await expect(useUpdateStore.getState().updateStatus).toBe("ready");
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
  },
};

export const SettingsDraft: Story = {
  tags: ["!visual"],
  beforeEach() { mac({ phase: "idle", revision: 0 }); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    await userEvent.click(await canvas.findByText("Speech recognition"));
    const language = canvas.getByRole("combobox", { name: "Language" });
    await userEvent.selectOptions(language, "es");
    await expect(canvas.queryByText("Transcribe audio file")).not.toBeInTheDocument();
    publish(ready);
    await userEvent.click(await canvas.findByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(canvas.queryByText("Transcribe audio file")).not.toBeInTheDocument());
    await expect(language).toHaveValue("es");
    await expect(canvas.getByText("Unsaved changes")).toBeVisible();
    await expect(commands).toEqual([{ action: "dismiss", revision: 1 }]);
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
  },
};
