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

export const ErrorState: Story = {
  name: "Error",
  args: { state: { ...overlay, phase: "error" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Error · Check Library");
  },
};
