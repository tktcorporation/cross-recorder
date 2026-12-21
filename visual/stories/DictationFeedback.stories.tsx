import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { DictationFeedback } from "../../src/mainview/components/recording/DictationFeedback";
import { useDictationStore } from "../../src/mainview/stores/dictationStore";
import { dictation } from "./fixtures";

const meta = {
  title: "Recorder/Dictation feedback",
  component: DictationFeedback,
  tags: ["autodocs", "visual", "feedback"],
  args: { onSettings: fn() },
  decorators: [(Story) => (
    <main style={{ maxWidth: 640, margin: "auto", padding: 24 }}>
      <Story />
    </main>
  )],
} satisfies Meta<typeof DictationFeedback>;

export default meta;
type Story = StoryObj<typeof meta>;

export const PasteSent: Story = {
  beforeEach() {
    useDictationStore.setState({ result: { ...dictation, status: "paste-sent" } });
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Paste sent");
  },
};

export const Inserted: Story = {
  beforeEach() {
    useDictationStore.setState({ result: { ...dictation, status: "inserted" } });
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Text inserted");
  },
};

export const CopyFailed: Story = {
  beforeEach() {
    useDictationStore.setState({ result: { ...dictation, status: "copy", reason: "focus-changed" } });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Copy text" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("copy it manually");
    await expect(canvas.getByRole("status")).toHaveTextContent("Copy failed");
  },
};
