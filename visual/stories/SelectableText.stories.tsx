import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { defaultPreferences } from "@shared/dictationPreferences.js";
import { SelectableText } from "../../src/mainview/components/SelectableText";
import { readPreferences, savePreferences } from "../../src/mainview/lib/dictationPreferences";
import { resetRpc, savedSpeech } from "./electrobun-view";

const meta = {
  component: SelectableText,
  args: { text: "PNPMを更新して、P N P Mのバージョンを確認。", label: "Latest transcript", library: true },
  decorators: [(Story) => (
    <main style={{ maxWidth: 640, margin: "auto", padding: 24 }}>
      <Story />
    </main>
  )],
  beforeEach() {
    savePreferences(defaultPreferences);
    return () => { savePreferences(defaultPreferences); };
  },
} satisfies Meta<typeof SelectableText>;

export default meta;
type Story = StoryObj<typeof meta>;
type PlayContext = Parameters<NonNullable<Story["play"]>>[0];
const spaced = { name: "P N P M" };
const kana = { name: "ピーエヌピーエム" };
const save = { name: "Save" };

async function openCorrection({ args, canvas, userEvent }: PlayContext) {
  await userEvent.click(canvas.getByRole("textbox", { name: args.label }));
  await userEvent.keyboard("{Home}{Shift>}{ArrowRight>4/}{/Shift}");
  await userEvent.click(await canvas.findByRole("button", { name: "Add to dictionary" }));
  const input = canvas.getByRole("textbox", { name: "Write" });
  await expect(input).toHaveFocus();
  await expect(canvas.getByRole("button", save)).toBeDisabled();
  return input;
}

export const ChooseSpellings: Story = {
  tags: ["visual"],
  play: async (context) => {
    const { canvas, userEvent } = context;
    await userEvent.type(await openCorrection(context), "pnpm");
    await expect(canvas.getByRole("group", { name: "Also match" })).toBeVisible();
    await expect(canvas.getByRole("checkbox", spaced)).not.toBeChecked();
    await expect(canvas.getByRole("checkbox", kana)).not.toBeChecked();
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("pnpmを更新して、P N P Mのバージョンを確認。");
    await expect(readPreferences()).toEqual(defaultPreferences);
  },
};

export const SaveSelected: Story = {
  play: async (context) => {
    const { args, canvas, userEvent } = context;
    await userEvent.type(await openCorrection(context), "pnpm");
    await userEvent.tab();
    await expect(canvas.getByRole("checkbox", spaced)).toHaveFocus();
    await userEvent.keyboard("[Space]");
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("pnpmを更新して、pnpmのバージョンを確認。");
    await expect(readPreferences()).toEqual(defaultPreferences);
    await userEvent.click(canvas.getByRole("button", save));
    await expect(canvas.getByRole("status")).toHaveTextContent("Saved to your dictionary.");
    await expect(canvas.getByRole("textbox", { name: args.label })).toHaveValue(args.text);
    await expect(readPreferences().replacements).toEqual([{ from: "PNPM", to: "pnpm" }, { from: spaced.name, to: "pnpm" }]);
  },
};

export const ChangedDraft: Story = {
  args: { text: "PNPM is up to date." },
  play: async (context) => {
    const { canvas, userEvent } = context;
    const input = await openCorrection(context);
    await userEvent.type(input, "pnpm");
    await expect(canvas.queryByRole("checkbox", kana)).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("checkbox", spaced));
    await userEvent.type(input, "pnpm2");
    await expect(input).toHaveValue("pnpm2");
    await expect(canvas.queryByRole("checkbox")).not.toBeInTheDocument();
    await userEvent.keyboard("{Backspace}");
    await expect(input).toHaveValue("pnpm");
    await expect(canvas.getByRole("checkbox", spaced)).not.toBeChecked();
    await userEvent.click(canvas.getByRole("button", save));
    await expect(readPreferences().replacements).toEqual([{ from: "PNPM", to: "pnpm" }]);
  },
};

export const DifferentLetters: Story = {
  args: { text: "DNPMを更新します。" },
  play: async (context) => {
    const { canvas, userEvent } = context;
    await userEvent.type(await openCorrection(context), "pnpm");
    await expect(canvas.queryByRole("checkbox")).not.toBeInTheDocument();
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("pnpmを更新します。");
    await userEvent.click(canvas.getByRole("button", save));
    await expect(readPreferences().replacements).toEqual([{ from: "DNPM", to: "pnpm" }]);
  },
};

export const ExistingRule: Story = {
  args: { text: "PNPM" },
  beforeEach() {
    resetRpc([], "desktop", "ready", {
      getTranscriptionConfig: async () => ({ ...savedSpeech, language: "ja-JP", nativeAvailable: true }),
    });
    savePreferences({ cleanup: false, replacements: [{ from: "PNPM", to: "pnpm" }, { from: spaced.name, to: "other" }] });
  },
  play: async (context) => {
    const { canvas, userEvent } = context;
    await expect(await openCorrection(context)).toHaveValue("pnpm");
    await expect(canvas.queryByRole("checkbox", spaced)).not.toBeInTheDocument();
    await userEvent.click(await canvas.findByRole("checkbox", kana));
    await userEvent.click(canvas.getByRole("button", save));
    await expect(readPreferences().replacements).toEqual([
      { from: "PNPM", to: "pnpm" }, { from: spaced.name, to: "other" }, { from: kana.name, to: "pnpm" },
    ]);
  },
};

export const Narrow: Story = {
  tags: ["visual"],
  args: { text: "WWDCの発表を見ました。" },
  decorators: [(Story) => <div style={{ maxWidth: 320, margin: "auto" }}><Story /></div>],
  play: async (context) => {
    const { canvas, userEvent } = context;
    await userEvent.type(await openCorrection(context), "wwdc");
    await userEvent.click(canvas.getByRole("checkbox", { name: "ダブリューダブリューディーシー" }));
    await expect(canvas.getByRole("checkbox", { name: "W W D C" })).not.toBeChecked();
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("wwdcの発表を見ました。");
  },
};

export const RuleLimit: Story = {
  tags: ["visual"],
  beforeEach() {
    const replacements = Array.from({ length: 49 }, (_, i) => ({ from: "phrase " + i, to: "word" }));
    savePreferences({ cleanup: true, replacements });
  },
  play: async (context) => {
    const { canvas, userEvent } = context;
    await userEvent.type(await openCorrection(context), "pnpm");
    const button = canvas.getByRole("button", save);
    const spelling = canvas.getByRole("checkbox", kana);
    await expect(button).toBeEnabled();
    await userEvent.click(spelling);
    await expect(button).toBeDisabled();
    await expect(canvas.queryByLabelText("Dictation preview")).not.toBeInTheDocument();
    await expect(spelling).toHaveFocus();
    await expect(spelling).toHaveAccessibleDescription(/fewer spellings.*50/);
    await userEvent.keyboard("[Space]");
    await expect(button).toBeEnabled();
    await expect(canvas.getByLabelText("Dictation preview")).toBeVisible();
    await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.keyboard("[Space]");
    await expect(canvas.getByRole("alert")).toHaveTextContent(/fewer spellings.*50/);
    await expect(spelling).toBeChecked();
    await expect(readPreferences().replacements).toHaveLength(49);
  },
};
