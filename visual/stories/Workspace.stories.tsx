import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import App from "../../src/mainview/App";
import { useDictationStore } from "../../src/mainview/stores/dictationStore";
import { useRecordingStore } from "../../src/mainview/stores/recordingStore";
import { resetRpc } from "./electrobun-view";
import { expiredRecording, recording } from "./fixtures";

const meta = {
  title: "Workspace/Main window",
  component: App,
  tags: ["visual"],
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const LibraryEmpty: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("No recordings yet")).toBeVisible();
  },
};

export const LibraryHistory: Story = {
  beforeEach() { resetRpc([recording, expiredRecording]); },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: /next rehearsal/ })).toBeVisible();
  },
};

export const LibraryExpiredAudio: Story = {
  beforeEach() { resetRpc([expiredRecording]); },
  play: async ({ canvas, userEvent }) => {
    const row = await canvas.findByRole("button", { name: /sample agenda/ });
    await userEvent.click(row);
    await expect(await canvas.findByText(/Audio expired. Transcripts and notes are still available/)).toBeVisible();
  },
};

export const Settings: Story = {
  // Existing shortcut buttons announce their action instead of the visible keycaps.
  parameters: { a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } } },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    await expect(await canvas.findByText(/Shortcuts and dictation require the desktop app/)).toBeVisible();
    // The version control fades in after its RPC resolves; axe needs its final contrast.
    const version = await canvas.findByRole("button", { name: "v0.0.0-fixture" });
    await waitFor(() => expect(version).toHaveStyle({ opacity: "1" }));
  },
};

// The floating window now hides during processing and after a successful stop.
export const Processing: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Recorder$/ }));
    useDictationStore.setState({ phase: "transcribing" });
    await expect(await canvas.findByText("Transcribing…")).toBeVisible();
  },
};

export const Saved: Story = {
  beforeEach() { resetRpc([recording]); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Recorder$/ }));
    const { setSessionState } = useRecordingStore.getState();
    setSessionState({ type: "stopping", sessionId: recording.id });
    setSessionState({ type: "idle" });
    await expect(await canvas.findByText("Saved for this session only")).toBeVisible();
  },
};
