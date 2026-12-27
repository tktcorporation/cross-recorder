import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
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

export const EarlyFnRelease: Story = {
  args: { state: { ...dictation, phase: "retry", retryKey: "Fn" } },
  play: async ({ canvas }) => {
    const status = canvas.getByRole("status");
    await expect(status).toBeVisible();
    await expect(status).toHaveTextContent("Hold longer");
    await expect(canvas.queryByRole("timer")).not.toBeInTheDocument();
  },
};

export const DictationRecording: Story = {
  args: { state: dictation },
  play: async ({ canvas }) => {
    const bar = canvas.getByRole("group", { name: "Floating recorder" });
    await expect(bar.querySelector("canvas")).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent("Dictating · Microphone");
    await expect(canvas.getByRole("timer")).toHaveTextContent("00:42");
  },
};

export const DictationAudio: Story = {
  tags: ["!visual"],
  args: { state: { ...dictation, level: overlay.level } },
  play: async ({ mount, args }) => {
    const silent = await mount(<FloatingBar state={dictation} />);
    const snapshot = silent.getByRole("group").querySelector("canvas")?.toDataURL();
    const live = await mount(<FloatingBar {...args} />);
    const wave = live.getByRole("group").querySelector("canvas");
    await expect(wave).toBeVisible();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    // One sample animates outward, then fades without another recorder update.
    await waitFor(() => expect(wave?.toDataURL()).not.toBe(snapshot));
    await waitFor(() => expect(wave?.toDataURL()).toBe(snapshot), { timeout: 2000 });
  },
};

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

export const DictationSavedInLibrary: Story = {
  args: { state: { ...dictation, phase: "library-saved" } },
  play: async ({ canvas }) => {
    const bar = canvas.getByRole("group", { name: "Floating recorder" });
    const status = canvas.getByRole("status");
    await expect(status).toBeVisible();
    await expect(status).toHaveTextContent("Saved in Library. Nothing was pasted.");
    await expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);
    await expect(bar.scrollHeight).toBeLessThanOrEqual(bar.clientHeight);
    await expect(canvas.queryByRole("timer")).not.toBeInTheDocument();
  },
};

export const ErrorState: Story = {
  name: "Error",
  args: { state: { ...overlay, phase: "error" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Error · Check Library");
  },
};
