import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";
import { defaultPreferences } from "@shared/dictationPreferences.js";
import App from "../../src/mainview/App";
import { SelectableText } from "../../src/mainview/components/SelectableText";
import { notifyCorrectionSettings, readPreferences, savePreferences } from "../../src/mainview/lib/dictationPreferences";
import { rpc } from "../../src/mainview/rpc";
import { useDictationStore } from "../../src/mainview/stores/dictationStore";
import { useRecordingStore } from "../../src/mainview/stores/recordingStore";
import { resetRpc, savedSpeech } from "./electrobun-view";
import { dictation, shortDictation } from "./fixtures";

const meta = {
  component: SelectableText,
  args: { text: "PNPMを更新して、P N P Mのバージョンを確認。", label: "Latest transcript", library: true },
  decorators: [(Story, { args }) => args.library ? (
    <main style={{ maxWidth: 640, margin: "auto", padding: 24 }}>
      <Story />
    </main>
  ) : <Story />],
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
  await userEvent.click(await canvas.findByRole("textbox", { name: args.label }));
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
      getTranscriptionConfig: async () => ({ ...savedSpeech, language: " JpN_jP ", nativeAvailable: true }),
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

const almostFull = Array.from({ length: 49 }, (_, i) => ({ from: "phrase " + i, to: "word" }));

export const RuleLimit: Story = {
  tags: ["visual"],
  beforeEach() {
    savePreferences({ cleanup: true, replacements: almostFull });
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

// Recorder stays mounted while Settings edits the same dictionary and language.
const recorder = {
  args: { label: "Dictated text", text: "PNPM is up to date.", library: false },
  render: () => <App />,
  beforeEach() { resetRpc([shortDictation], "desktop"); },
};

async function openRecorderDraft(context: PlayContext) {
  const { args, canvas, userEvent } = context;
  await userEvent.click(canvas.getByRole("button", { name: "Recorder" }));
  const { setSessionState } = useRecordingStore.getState();
  setSessionState({ type: "stopping", sessionId: dictation.recordingId });
  setSessionState({ type: "idle" });
  useDictationStore.setState({ result: { ...dictation, text: args.text, status: "inserted" } });
  const input = await openCorrection(context);
  await userEvent.type(input, "pnpm");
  await userEvent.click(canvas.getByRole("checkbox", spaced));
}

export const RemoveRuleInSettings: Story = {
  ...recorder,
  play: async (context) => {
    const { canvas, userEvent } = context;
    savePreferences({ cleanup: true, replacements: almostFull });
    await openRecorderDraft(context);
    await expect(canvas.getByRole("button", save)).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    await userEvent.click(canvas.getByText("Personal dictionary"));
    await userEvent.click(canvas.getByRole("button", { name: "Remove phrase 0" }));
    await userEvent.click(canvas.getByRole("button", { name: "Recorder" }));
    await expect(canvas.getByRole("textbox", { name: "Write" })).toHaveValue("pnpm");
    await expect(canvas.getByRole("checkbox", spaced)).toBeChecked();
    await expect(canvas.getByRole("button", save)).toBeEnabled();
    await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
    const controls = canvas.getByRole("region", { name: "Recording controls" });
    await expect(controls).toContainElement(canvas.getByRole("heading", { level: 2, name: "Recording controls" }));
    await userEvent.click(canvas.getByRole("button", save));
    await expect(readPreferences().replacements).toEqual([
      ...almostFull.slice(1), { from: "PNPM", to: "pnpm" }, { from: spaced.name, to: "pnpm" },
    ]);
  },
};

export const ChangeLanguageInSettings: Story = {
  ...recorder,
  play: async (context) => {
    const { canvas, userEvent } = context;
    async function changeLanguage(language: string) {
      await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
      await userEvent.click(await canvas.findByText("Speech recognition"));
      await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Language" }), language);
      await userEvent.click(canvas.getByRole("button", save));
      await expect(await canvas.findByText("Saved")).toBeVisible();
      await userEvent.click(canvas.getByRole("button", { name: "Recorder" }));
    }
    await openRecorderDraft(context);
    await expect(canvas.queryByRole("checkbox", kana)).not.toBeInTheDocument();
    await changeLanguage("ja");
    await userEvent.click(await canvas.findByRole("checkbox", kana));
    await changeLanguage("en");
    await expect(canvas.queryByRole("checkbox", kana)).not.toBeInTheDocument();
    await expect(canvas.getByRole("checkbox", spaced)).toBeChecked();
    await userEvent.click(canvas.getByRole("button", save));
    await expect(readPreferences().replacements).toEqual([{ from: "PNPM", to: "pnpm" }, { from: spaced.name, to: "pnpm" }]);
  },
};

export const CustomLanguageCode: Story = {
  args: { text: "PNPM um is up to date." },
  beforeEach() {
    resetRpc([], "desktop", "ready", {
      getTranscriptionConfig: async () => ({ ...savedSpeech, language: "ja__JP", nativeAvailable: true }),
    });
  },
  play: async (context) => {
    const { canvas, userEvent } = context;
    await userEvent.type(await openCorrection(context), "pnpm");
    await expect(canvas.queryByRole("checkbox", kana)).not.toBeInTheDocument();
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("pnpm um is up to date.");
    notifyCorrectionSettings({ language: "ja-JP" });
    await userEvent.click(await canvas.findByRole("checkbox", kana));
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("pnpm is up to date.");
    notifyCorrectionSettings({ language: " Ja_jP " });
    await waitFor(() => expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("pnpm um is up to date."));
    await expect(canvas.getByRole("checkbox", kana)).toBeChecked();
    await userEvent.click(canvas.getByRole("button", save));
    await expect(readPreferences().replacements).toEqual([{ from: "PNPM", to: "pnpm" }, { from: kana.name, to: "pnpm" }]);
  },
};

export const ChangeSpeechServiceInSettings: Story = {
  ...recorder,
  args: { ...recorder.args, text: "PNPM um is up to date." },
  async beforeEach() {
    resetRpc([shortDictation], "desktop");
    await rpc.request.setTranscriptionConfig({
      apiKey: "fixture", apiBaseUrl: "https://speech.example/v1", model: "whisper-1", language: " ja-JP ", useNative: false,
    });
  },
  play: async (context) => {
    const { canvas, userEvent } = context;
    await openRecorderDraft(context);
    await userEvent.click(await canvas.findByRole("checkbox", kana));
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("pnpm um is up to date.");
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    await userEvent.click(await canvas.findByText("Speech recognition"));
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const sample = canvas.getByRole("status", { name: "Dictation preview" });
    await expect(sample).toHaveTextContent("Um, send the notes.");
    await userEvent.click(canvas.getByRole("switch", { name: "Use Apple speech recognition" }));
    await expect(canvas.getByRole("combobox", { name: "Dictation model" })).toHaveDisplayValue("Standard");
    await userEvent.click(canvas.getByRole("button", save));
    await expect(await canvas.findByText("Saved")).toBeVisible();
    await expect(savedSpeech).toMatchObject({ language: " ja-JP ", useNative: true });
    await expect(sample).toHaveTextContent(/^send the notes\.$/);
    await userEvent.click(canvas.getByRole("button", { name: "Recorder" }));
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("pnpm is up to date.");
    await expect(canvas.getByRole("checkbox", kana)).toBeChecked();
  },
};

function chooseMenuLanguage(language: string) {
  window.dispatchEvent(new CustomEvent("resident-language-changed", { detail: { language } }));
}

export const SaveAfterMenuChange: Story = {
  args: { text: "PNPM is up to date." },
  play: async (context) => {
    const { canvas, userEvent } = context;
    const config = { ...savedSpeech, language: "ja-JP", nativeAvailable: true };
    // Any second read would still be pending when Save is clicked.
    const read = fn(() => new Promise<typeof config>(() => {})).mockResolvedValueOnce(config);
    resetRpc([], "desktop", "ready", { getTranscriptionConfig: read });
    await userEvent.type(await openCorrection(context), "pnpm");
    await userEvent.click(await canvas.findByRole("checkbox", kana));
    chooseMenuLanguage("ja");
    await userEvent.click(canvas.getByRole("button", save));
    await expect(readPreferences().replacements).toEqual([{ from: "PNPM", to: "pnpm" }, { from: kana.name, to: "pnpm" }]);
    await expect(read).toHaveBeenCalledTimes(1);
  },
};

export const ChangeLanguageFromMenu: Story = {
  args: { text: "PNPM is up to date." },
  play: async (context) => {
    const { canvas, userEvent } = context;
    const config = { ...savedSpeech, language: "en", nativeAvailable: true };
    let finishInitial: (() => void) | undefined;
    const read = fn(() => new Promise<typeof config>((resolve) => {
      finishInitial = () => resolve(config);
    }));
    resetRpc([], "desktop", "ready", { getTranscriptionConfig: read });
    await userEvent.type(await openCorrection(context), "pnpm");
    chooseMenuLanguage("ja-JP");
    await userEvent.click(await canvas.findByRole("checkbox", kana));
    finishInitial?.();
    await userEvent.click(canvas.getByRole("checkbox", spaced));
    await expect(canvas.getByRole("checkbox", kana)).toBeChecked();
    chooseMenuLanguage("en");
    await waitFor(() => expect(canvas.queryByRole("checkbox", kana)).not.toBeInTheDocument());
    await expect(canvas.getByRole("checkbox", spaced)).toBeChecked();
    chooseMenuLanguage("ja");
    await expect(await canvas.findByRole("checkbox", kana)).not.toBeChecked();
    await expect(read).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole("button", save));
    await expect(readPreferences().replacements).toEqual([{ from: "PNPM", to: "pnpm" }, { from: spaced.name, to: "pnpm" }]);
  },
};

export const ConflictInSettings: Story = {
  ...recorder,
  play: async (context) => {
    const { canvas, userEvent } = context;
    await openRecorderDraft(context);
    async function addRule(from: string) {
      await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
      await userEvent.click(canvas.getByText("Personal dictionary"));
      await userEvent.type(canvas.getByRole("textbox", { name: "Spoken" }), from);
      await userEvent.type(canvas.getByRole("textbox", { name: "Written" }), "other");
      await userEvent.click(canvas.getByRole("button", { name: "Add rule" }));
      await userEvent.click(canvas.getByRole("button", { name: "Recorder" }));
    }
    await addRule(spaced.name);
    await expect(canvas.getByRole("checkbox", spaced)).toBeChecked();
    await expect(canvas.getByRole("alert")).toHaveTextContent(/P N P M.*changed/);
    await expect(canvas.getByRole("button", save)).toBeDisabled();
    await userEvent.click(canvas.getByRole("checkbox", spaced));
    await expect(canvas.getByRole("button", save)).toBeEnabled();
    await addRule("PNPM");
    await expect(canvas.getByRole("alert")).toHaveTextContent("This rule changed.");
    await expect(canvas.getByRole("button", save)).toBeDisabled();
    await expect(readPreferences().replacements).toEqual([{ from: spaced.name, to: "other" }, { from: "PNPM", to: "other" }]);
  },
};
