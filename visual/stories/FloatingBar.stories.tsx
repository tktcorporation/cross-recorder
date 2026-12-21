import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { FloatingBar } from "../../src/mainview/floating/FloatingBar";
import { overlay } from "./fixtures";

const meta = {
  title: "Recorder/Floating bar",
  component: FloatingBar,
  tags: ["autodocs", "visual", "floating"],
  args: { state: overlay, onAction: fn() },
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
    await expect(canvas.getByRole("button", { name: "Stop recording" })).toBeVisible();
  },
};

export const Processing: Story = {
  args: { state: { ...overlay, phase: "transcribing", mode: "dictation" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Transcribing");
  },
};

export const Saved: Story = {
  args: { state: { ...overlay, phase: "saved" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Saved");
  },
};

export const ErrorState: Story = {
  name: "Error",
  args: { state: { ...overlay, phase: "error" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Check recorder");
  },
};
