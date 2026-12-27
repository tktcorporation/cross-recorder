import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";
import { DictationTest } from "../../src/mainview/components/settings/DictationTest";
import { useDictationStore } from "../../src/mainview/stores/dictationStore";
import { incompleteResult, librarySavedResult } from "./fixtures";

const meta = {
  component: DictationTest,
  tags: ["visual"],
  args: {
    chord: "Cmd+Shift+R", hold: false, promptForMic: false, preview: false,
    platform: "darwin", onTested: fn(),
  },
  decorators: [(Story) => (
    <main style={{ maxWidth: 640, margin: "auto", padding: 24 }}>
      <Story />
    </main>
  )],
} satisfies Meta<typeof DictationTest>;

export default meta;
type Story = StoryObj<typeof meta>;

function expectSavedTranscript(result: typeof incompleteResult | typeof librarySavedResult, message: string): Story["play"] {
  return async ({ args, canvas, userEvent }) => {
    const field = canvas.getByRole("textbox", { name: "Practice field" });
    await userEvent.click(field);
    useDictationStore.setState({ phase: "recording" });
    await expect(await canvas.findByText(/Listening…/)).toBeVisible();
    useDictationStore.setState({ phase: "transcribing" });
    useDictationStore.setState({ phase: "idle", result });
    await expect(await canvas.findByText(message)).toBeVisible();
    await expect(field).toHaveValue("");
    await expect(canvas.queryByRole("button", { name: "Add transcript" })).not.toBeInTheDocument();
    await waitFor(() => expect(args.onTested).toHaveBeenCalledWith(false));
  };
}

export const PartialTranscript: Story = {
  play: expectSavedTranscript(incompleteResult, "Partial transcript saved in Library. Nothing was pasted."),
};

export const SavedInLibrary: Story = {
  play: expectSavedTranscript(librarySavedResult, "Saved in Library. Nothing was pasted."),
};
