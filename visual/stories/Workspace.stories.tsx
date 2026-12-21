import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import App from "../../src/mainview/App";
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
    await expect(await canvas.findByText(/Audio retention ended/)).toBeVisible();
  },
};

export const Settings: Story = {
  // Existing shortcut buttons announce their action instead of the visible keycaps.
  parameters: { a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } } },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    await expect(await canvas.findByText(/Shortcuts and dictation require the desktop app/)).toBeVisible();
  },
};
