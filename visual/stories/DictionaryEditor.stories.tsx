import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, spyOn, waitFor } from "storybook/test";
import { defaultPreferences, type FillerModelStatus } from "@shared/dictationPreferences.js";
import { DictionaryEditor } from "../../src/mainview/components/settings/DictionaryEditor";
import { readPreferences, savePreferences } from "../../src/mainview/lib/dictationPreferences";
import type { rpc } from "../../src/mainview/rpc";
import { useRecordingStore } from "../../src/mainview/stores/recordingStore";
import { resetRpc } from "./electrobun-view";

const probe = fn<typeof rpc.request.getFillerModelStatus>();
const cleanup = { name: "Dictation cleanup" };
const rule = { from: "notes", to: "minutes" };

const meta = {
  component: DictionaryEditor,
  decorators: [(Story) => (
    <main className="@container mx-auto w-full max-w-[41rem] px-5 pt-5 sm:px-8 sm:pt-8">
      <Story />
    </main>
  )],
  beforeEach() {
    savePreferences(defaultPreferences);
    useRecordingStore.setState({ platform: "darwin" });
    probe.mockReset().mockResolvedValue("unavailable");
    resetRpc([], "desktop", "ready", { getFillerModelStatus: probe });
    return () => { savePreferences(defaultPreferences); };
  },
} satisfies Meta<typeof DictionaryEditor>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Standard: Story = {
  tags: ["visual"],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const select = canvas.getByRole("combobox", cleanup);
    await expect(select).toHaveDisplayValue("Standard");
    await expect(select).toHaveAccessibleDescription(/fixes spacing/);
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent(/^send the notes\.$/);
    await expect(probe).not.toHaveBeenCalled();
  },
};

const compact = { name: "PNPM" };
const spaced = { name: "P N P M" };
const kana = { name: "ピーエヌピーエム" };

const dictionaryKey = "cross-recorder-dictation-preferences";
const reset = { name: "Reset dictionary" };

export const DamagedDictionary: Story = {
  tags: ["visual"],
  beforeEach() { localStorage.setItem(dictionaryKey, "{"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    await userEvent.type(canvas.getByLabelText("Written"), "pnpm");
    await userEvent.click(canvas.getByRole("checkbox", compact));
    await expect(canvas.getByRole("combobox", cleanup)).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Add rule" })).toBeDisabled();
    await expect(canvas.getByRole("button", reset)).toHaveAccessibleDescription(/damaged.*clear saved rules/);
    await expect(localStorage.getItem(dictionaryKey)).toBe("{");
  },
};

export const ResetDictionary: Story = {
  beforeEach() { savePreferences({ cleanup: false, replacements: [rule] }); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    await expect(canvas.queryByRole("button", reset)).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Edit notes" }));
    const written = canvas.getByLabelText("Written");
    await userEvent.type(written, " today");
    localStorage.setItem(dictionaryKey, "{");
    await userEvent.click(canvas.getByRole("button", { name: "Save rule" }));
    const button = canvas.getByRole("button", reset);
    const write = spyOn(localStorage, "setItem").mockImplementationOnce(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    try {
      await userEvent.click(button);
      await expect(canvas.getByRole("alert")).toHaveTextContent(/Couldn’t reset/);
      await expect(localStorage.getItem(dictionaryKey)).toBe("{");
    } finally {
      write.mockRestore();
    }
    await userEvent.click(button);
    await expect(canvas.queryByRole("button", reset)).not.toBeInTheDocument();
    await expect(written).toHaveFocus();
    await expect(written).toHaveValue("minutes today");
    await expect(readPreferences()).toEqual(defaultPreferences);
    await userEvent.selectOptions(canvas.getByRole("combobox", cleanup), "off");
    await userEvent.click(canvas.getByRole("button", { name: "Add rule" }));
    await expect(readPreferences()).toEqual({ cleanup: false, replacements: [{ ...rule, to: "minutes today" }] });
  },
};

export const WrittenFirst: Story = {
  tags: ["visual"],
  args: { language: "ja-JP" },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    await userEvent.type(canvas.getByLabelText("Written"), "pnpm");
    await expect(canvas.getByRole("group", { name: "Match" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Add rule" })).toBeDisabled();
    for (const form of [compact, spaced, kana]) await expect(canvas.getByRole("checkbox", form)).not.toBeChecked();
    await userEvent.tab();
    await expect(canvas.getByLabelText("Spoken")).toHaveFocus();
    await userEvent.tab();
    await expect(canvas.getByRole("checkbox", compact)).toHaveFocus();
    await userEvent.keyboard("[Space]{Tab}{Tab}[Space]");
    await expect(canvas.getByRole("checkbox", kana)).toBeChecked();
    await expect(canvas.getByLabelText("Spoken")).toHaveAttribute("placeholder", "Optional");
    await expect(canvas.getByLabelText("Spoken")).not.toBeRequired();
    await expect(canvas.getByRole("button", { name: "Add 2 rules" })).toBeEnabled();
    await expect(canvas.getByLabelText("Sample text")).toHaveValue("PNPM");
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent(/^pnpm$/);
    await expect(readPreferences()).toEqual(defaultPreferences);
  },
};

export const SaveSpellings: Story = {
  tags: ["visual"],
  args: { language: "ja" },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const written = canvas.getByLabelText("Written");
    await userEvent.type(written, "pnpm");
    for (const form of [compact, spaced, kana]) await userEvent.click(canvas.getByRole("checkbox", form));
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Add 3 rules" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(written).toHaveFocus();
    await expect(written).toHaveValue("");
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("pnpm");
    await expect(canvas.getByRole("list", { name: "Dictionary rules" })).toHaveTextContent("ピーエヌピーエム");
    await expect(readPreferences().replacements).toEqual([compact, spaced, kana].map(({ name }) => ({ from: name, to: "pnpm" })));
  },
};

export const EditSampleBackToPreviousPhrase: Story = {
  args: { language: "ja-JP" },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const written = canvas.getByLabelText("Written");
    await userEvent.type(written, "npm");
    await userEvent.click(canvas.getByRole("checkbox", { name: "NPM" }));
    await userEvent.click(canvas.getByRole("button", { name: "Add rule" }));
    const sample = canvas.getByLabelText("Sample text");
    await expect(sample).toHaveValue("NPM");
    await userEvent.type(written, "pnpm");
    await userEvent.click(canvas.getByRole("checkbox", compact));
    await expect(sample).toHaveValue("PNPM");
    await userEvent.click(sample);
    await userEvent.keyboard("{Home}{Delete}");
    await expect(sample).toHaveValue("NPM");
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent(/^npm$/);
  },
};

export const TypedPhrase: Story = {
  tags: ["visual"],
  args: { language: "ja-JP" },
  decorators: [(Story) => <div className="mx-auto max-w-72"><Story /></div>],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    await userEvent.type(canvas.getByLabelText("Written"), "pnpm");
    await userEvent.click(canvas.getByRole("checkbox", spaced));
    const spoken = canvas.getByLabelText("Spoken");
    await userEvent.type(spoken, "DNPM");
    await expect(canvas.queryByRole("checkbox")).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Add rule" })).toBeEnabled();
    await userEvent.clear(spoken);
    await userEvent.type(spoken, "PNPM");
    await expect(canvas.getByRole("group", { name: "Also match" })).toBeVisible();
    const sample = canvas.getByLabelText("Sample text");
    await userEvent.clear(sample);
    await userEvent.type(sample, "ピーエヌピーエムを確認");
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("ピーエヌピーエムを確認");
    await expect(canvas.queryByRole("checkbox", compact)).not.toBeInTheDocument();
    await expect(canvas.getByRole("checkbox", spaced)).not.toBeChecked();
    await userEvent.click(canvas.getByRole("checkbox", kana));
    await expect(canvas.getByRole("button", { name: "Add 2 rules" })).toBeEnabled();
    await expect(sample).toHaveValue("ピーエヌピーエムを確認");
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("pnpmを確認");
    await expect(readPreferences()).toEqual(defaultPreferences);
  },
};

export const ChangedChoices: Story = {
  args: { language: "ja" },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    await userEvent.type(canvas.getByLabelText("Written"), "pnpm");
    await userEvent.click(canvas.getByRole("checkbox", kana));
    await userEvent.click(canvas.getByRole("checkbox", spaced));
    window.dispatchEvent(new CustomEvent("resident-language-changed", { detail: { language: "en" } }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(/spellings changed/);
    await expect(canvas.queryByRole("checkbox", kana)).not.toBeInTheDocument();
    await expect(canvas.getByRole("checkbox", spaced)).toBeChecked();
    await userEvent.click(canvas.getByRole("checkbox", compact));
    const existing = { from: "PNPM", to: "other" };
    savePreferences({ cleanup: false, replacements: [existing] });
    await waitFor(() => expect(canvas.queryByRole("checkbox", compact)).not.toBeInTheDocument());
    await expect(canvas.getByRole("checkbox", spaced)).toBeChecked();
    await userEvent.click(await canvas.findByRole("button", { name: "Add rule" }));
    await expect(readPreferences()).toEqual({ cleanup: false, replacements: [existing, { from: spaced.name, to: "pnpm" }] });
  },
};

export const RetryReadWhileEditing: Story = {
  beforeEach() { savePreferences({ cleanup: true, replacements: [rule] }); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    await userEvent.click(canvas.getByRole("button", { name: "Edit notes" }));
    await userEvent.type(canvas.getByLabelText("Written"), " today");
    const save = canvas.getByRole("button", { name: "Save rule" });
    const read = spyOn(localStorage, "getItem").mockImplementationOnce(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
    try {
      await userEvent.click(save);
      await expect(canvas.getByRole("alert")).toHaveTextContent(/Couldn’t read/);
      await expect(save).toBeEnabled();
      await expect(readPreferences().replacements).toEqual([rule]);
    } finally {
      read.mockRestore();
    }
    await userEvent.click(save);
    await expect(readPreferences().replacements).toEqual([{ ...rule, to: "minutes today" }]);
  },
};

export const RuleLimit: Story = {
  tags: ["visual"],
  args: { language: "en" },
  beforeEach() {
    savePreferences({ cleanup: true, replacements: Array.from({ length: 49 }, (_, i) => ({ from: "phrase " + i, to: "word" })) });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    await userEvent.type(canvas.getByLabelText("Written"), "pnpm");
    await userEvent.click(canvas.getByRole("checkbox", compact));
    await expect(canvas.getByRole("button", { name: "Add rule" })).toBeEnabled();
    const second = canvas.getByRole("checkbox", spaced);
    await userEvent.click(second);
    await expect(second).toHaveAccessibleDescription(/fewer spellings.*50/);
    await expect(canvas.getByRole("button", { name: "Add 2 rules" })).toBeDisabled();
    await expect(readPreferences().replacements).toHaveLength(49);
    const write = spyOn(localStorage, "setItem").mockImplementationOnce(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    try {
      await userEvent.click(canvas.getByRole("button", { name: "Remove phrase 0" }));
      await expect(canvas.getByRole("alert")).toHaveTextContent(/Couldn’t save/);
      await expect(readPreferences().replacements).toHaveLength(49);
    } finally {
      write.mockRestore();
    }
    await userEvent.click(second);
    await userEvent.click(second);
    await expect(second).toHaveAccessibleDescription(/fewer spellings.*50/);
  },
};

export const Off: Story = {
  beforeEach() {
    useRecordingStore.setState({ platform: "win32" });
    savePreferences({ cleanup: false, replacements: [rule] });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const select = canvas.getByRole("combobox", cleanup);
    await expect(select).toHaveDisplayValue("Off");
    await expect(canvas.queryByRole("option", { name: "Apple Intelligence" })).not.toBeInTheDocument();
    await expect(canvas.getByRole("option", { name: "Local Qwen3 (Ollama)" })).toBeEnabled();
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("Um, send the minutes.");
    await expect(probe).not.toHaveBeenCalled();
  },
};

export const BrowserPreview: Story = {
  beforeEach() { useRecordingStore.setState({ platform: "browser-preview" }); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    await expect(canvas.getByRole("combobox", cleanup)).toHaveDisplayValue("Standard");
    await expect(canvas.getByRole("option", { name: "Local Qwen3 (Ollama)" })).toBeDisabled();
    await expect(canvas.queryByRole("option", { name: "Apple Intelligence" })).not.toBeInTheDocument();
    await expect(probe).not.toHaveBeenCalled();
  },
};

export const Checking: Story = {
  tags: ["visual"],
  play: async ({ canvas, userEvent }) => {
    probe.mockReturnValueOnce(new Promise<FillerModelStatus>(() => {}));
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const select = canvas.getByRole("combobox", cleanup);
    await userEvent.selectOptions(select, "apple");
    await expect(await canvas.findByText(/Checking Apple Intelligence…/)).toBeVisible();
    await expect(select).toHaveAccessibleDescription(/short excerpts .*on this device/);
    await expect(canvas.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
    await expect(probe).toHaveBeenCalledExactlyOnceWith("apple");
  },
};

export const OtherLanguage: Story = {
  tags: ["visual"],
  args: { language: "pt-BR" },
  beforeEach() {
    savePreferences({ cleanup: true, fillerModel: "ollama", replacements: [rule] });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const select = canvas.getByRole("combobox", cleanup);
    await expect(select).toHaveAccessibleDescription(/choose English or Japanese/);
    await expect(probe).not.toHaveBeenCalled();
    await userEvent.selectOptions(select, "standard");
    const sample = canvas.getByLabelText("Sample text");
    await userEvent.clear(sample);
    await userEvent.type(sample, "Quero um café.");
    await expect(canvas.getByLabelText("Dictation preview")).toHaveTextContent("Quero um café.");
  },
};

export const AppleEnglishOnly: Story = {
  tags: ["visual"],
  args: { language: "ja-JP" },
  play: async ({ canvas, userEvent }) => {
    probe.mockResolvedValueOnce("english-only");
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const select = canvas.getByRole("combobox", cleanup);
    await userEvent.selectOptions(select, "apple");
    await expect(await canvas.findByText(/supports English only/)).toBeVisible();
    await expect(select).toHaveAccessibleDescription(/For Japanese, try Local Qwen3/);
    await expect(canvas.queryByText(/is ready/)).not.toBeInTheDocument();
    await expect(probe).toHaveBeenCalledExactlyOnceWith("apple");
  },
};

export const AppleUnavailable: Story = {
  tags: ["visual"],
  beforeEach() {
    savePreferences({ cleanup: true, fillerModel: "apple", replacements: [rule] });
  },
  play: async ({ canvas, userEvent }) => {
    await expect(probe).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const select = canvas.getByRole("combobox", cleanup);
    await expect(select).toHaveDisplayValue("Apple Intelligence");
    await expect(await canvas.findByText(/Turn on Apple Intelligence on macOS 26/)).toBeVisible();
    await expect(select).toHaveAccessibleDescription(/^Unavailable\. .*short excerpts .*on this device/);
    await expect(canvas.queryByText(/ollama pull/)).not.toBeInTheDocument();
    await expect(canvas.getByLabelText("Dictionary preview")).toHaveTextContent("Um, send the minutes.");
    await expect(probe).toHaveBeenCalledExactlyOnceWith("apple");
  },
};

export const OllamaUnavailable: Story = {
  tags: ["visual"],
  beforeEach() { useRecordingStore.setState({ platform: "linux" }); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const select = canvas.getByRole("combobox", cleanup);
    await userEvent.selectOptions(select, "Local Qwen3 (Ollama)");
    await expect(await canvas.findByText("ollama pull qwen3:0.6b")).toBeVisible();
    await expect(select).toHaveAccessibleDescription(/^Unavailable\. Start Ollama .*short excerpts .*on this device/);
    await expect(select).not.toHaveAccessibleDescription(/Check again/);
    await expect(canvas.getByRole("button", { name: "Check again" })).toBeEnabled();
    await expect(canvas.queryByText(/macOS 26/)).not.toBeInTheDocument();
    await expect(probe).toHaveBeenCalledExactlyOnceWith("ollama");
  },
};

export const OllamaReady: Story = {
  tags: ["visual"],
  play: async ({ canvas, userEvent }) => {
    probe.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce("ready");
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const select = canvas.getByRole("combobox", cleanup);
    await userEvent.selectOptions(select, "ollama");
    await userEvent.click(await canvas.findByRole("button", { name: "Check again" }));
    await expect(await canvas.findByText(/Ollama is ready\./)).toBeVisible();
    await expect(select).toHaveFocus();
    await expect(select).toHaveAccessibleDescription(/short excerpts .*on this device/);
    await expect(canvas.queryByText(/ollama pull/)).not.toBeInTheDocument();
    const sample = canvas.getByLabelText("Sample text (dictionary only)");
    await userEvent.clear(sample);
    await userEvent.type(sample, "Um, send the notes.");
    await userEvent.type(canvas.getByLabelText("Spoken"), rule.from);
    await userEvent.type(canvas.getByLabelText("Written"), rule.to);
    await userEvent.click(canvas.getByRole("button", { name: "Add rule" }));
    await expect(canvas.getByLabelText("Dictionary preview")).toHaveTextContent("Um, send the minutes.");
    await expect(readPreferences()).toEqual({ cleanup: true, fillerModel: "ollama", replacements: [rule] });
    await expect(probe.mock.calls).toEqual([["ollama"], ["ollama"]]);
  },
};

export const ChangeMode: Story = {
  beforeEach() { savePreferences({ cleanup: true, replacements: [rule] }); },
  play: async ({ canvas, userEvent }) => {
    let resolveApple!: (status: FillerModelStatus) => void;
    const pending = new Promise<FillerModelStatus>((resolve) => { resolveApple = resolve; });
    probe.mockReturnValueOnce(pending).mockResolvedValueOnce("ready");
    await userEvent.click(canvas.getByText("Personal dictionary"));
    const select = canvas.getByRole("combobox", cleanup);
    await userEvent.selectOptions(select, "apple");
    await expect(await canvas.findByText(/Checking Apple Intelligence…/)).toBeVisible();
    await userEvent.selectOptions(select, "ollama");
    await expect(await canvas.findByText(/Ollama is ready\./)).toBeVisible();
    resolveApple("unavailable");
    await userEvent.click(canvas.getByRole("button", { name: "Edit notes" }));
    await userEvent.type(canvas.getByLabelText("Written"), " today");
    await userEvent.click(canvas.getByRole("button", { name: "Save rule" }));
    await expect(readPreferences()).toMatchObject({ fillerModel: "ollama", replacements: [{ to: "minutes today" }] });
    await userEvent.click(canvas.getByRole("button", { name: "Remove notes" }));
    await expect(readPreferences()).toEqual({ cleanup: true, fillerModel: "ollama", replacements: [] });
    await expect(select).toHaveAccessibleDescription(/Ollama is ready\./);
    await userEvent.selectOptions(select, "off");
    await expect(readPreferences()).toEqual({ cleanup: false, replacements: [] });
    await userEvent.selectOptions(select, "standard");
    await expect(readPreferences()).toEqual(defaultPreferences);
    await expect(probe.mock.calls).toEqual([["apple"], ["ollama"]]);
  },
};
