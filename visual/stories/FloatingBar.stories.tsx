import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { FloatingBar } from "../../src/mainview/floating/FloatingBar";
import { overlay } from "./fixtures";

const meta = {
  title: "Recorder/Floating bar",
  component: FloatingBar,
  tags: ["autodocs", "visual", "floating"],
  args: { state: overlay },
  decorators: [(Story) => (
    <main style={{ display: "grid", placeItems: "center", height: "100vh" }}>
      <Story />
    </main>
  )],
} satisfies Meta<typeof FloatingBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Recording: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("timer")).toHaveTextContent("00:42");
    await expect(canvas.getByRole("status")).toHaveTextContent("Recording");
  },
};

export const MeetingRecording: Story = {
  // Keep the visual snapshot at silence. The live sample below decays over time.
  args: { state: { ...overlay, mode: "meeting", system: true, level: 0 } },
  play: async ({ canvas }) => {
    const bar = canvas.getByRole("group", { name: "Floating recorder" });
    await expect(bar.querySelector("canvas")).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent("Recording · Microphone + System audio");
    await expect(canvas.getByRole("timer")).toHaveTextContent("00:42");
  },
};

export const MeetingAudio: Story = {
  tags: ["!visual"],
  args: { state: { ...overlay, mode: "meeting", system: true } },
  play: MeetingRecording.play,
};

const dictation = { ...overlay, mode: "dictation", level: 0 } as const;

function expectProgress(label: string): Story["play"] {
  return async ({ canvas }) => {
    const bar = canvas.getByRole("group", { name: "Floating recorder" });
    await expect(bar.querySelector(".fb-progress")).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent(label);
    await expect(canvas.queryByRole("timer")).not.toBeInTheDocument();
  };
}

// All three phases share the same ring. Capture it once during transcription.
export const DictationSaving: Story = {
  tags: ["!visual"],
  args: { state: { ...dictation, phase: "saving" } },
  play: expectProgress("Saving…"),
};

export const DictationTranscribing: Story = {
  args: { state: { ...dictation, phase: "transcribing" } },
  play: expectProgress("Transcribing…"),
};

export const DictationCopying: Story = {
  tags: ["!visual"],
  args: { state: { ...dictation, phase: "copy", copyStatus: "pending" } },
  play: expectProgress("Copying…"),
};

export const ErrorState: Story = {
  name: "Error",
  args: { state: { ...overlay, phase: "error" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Error · Check Library");
  },
};
