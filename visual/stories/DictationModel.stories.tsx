import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, spyOn, waitFor } from "storybook/test";
import App from "../../src/mainview/App";
import type { rpc } from "../../src/mainview/rpc";
import { useDictationStore } from "../../src/mainview/stores/dictationStore";
import { resetRpc, savedSpeech } from "./electrobun-view";

const check = fn<typeof rpc.request.getSpeechTranscriberStatus>();
const install = fn<typeof rpc.request.installSpeechTranscriber>();
const model = { name: "Dictation model" };
const download = { name: "Download" };

const meta = {
  component: App,
  tags: ["visual"],
  // As in Workspace/Settings, existing shortcut buttons announce an action instead of keycaps.
  parameters: { a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } } },
  beforeEach() {
    check.mockReset().mockResolvedValue("ready");
    install.mockReset().mockResolvedValue("downloading");
    resetRpc([], "desktop", "ready", {
      getSpeechTranscriberStatus: check,
      installSpeechTranscriber: install,
    });
    useDictationStore.setState({ enabled: true });
  },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;
type PlayContext = Parameters<NonNullable<Story["play"]>>[0];

async function openSpeech({ canvas, userEvent }: PlayContext) {
  await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
  await userEvent.click(await canvas.findByText("Speech recognition"));
  const select = await canvas.findByRole("combobox", model);
  select.scrollIntoView({ block: "center" });
  const version = await canvas.findByRole("button", { name: "v0.0.0-fixture" });
  await waitFor(() => expect(version).toHaveStyle({ opacity: "1" }));
  return select;
}

export const Standard: Story = {
  play: async (context) => {
    const { canvas, userEvent } = context;
    const select = await openSpeech(context);
    const save = canvas.getByRole("button", { name: "Save" });
    await expect(select).toHaveDisplayValue("Standard");
    await expect(save).toBeDisabled();
    await expect(check).not.toHaveBeenCalled();
    await userEvent.selectOptions(select, "speechTranscriber");
    await expect(save).toBeEnabled();
    const apple = canvas.getByRole("switch", { name: "Use Apple speech recognition" });
    await userEvent.click(apple);
    await expect(canvas.queryByRole("combobox", model)).not.toBeInTheDocument();
    await userEvent.click(apple);
    await expect(canvas.getByRole("combobox", model)).toHaveDisplayValue("Standard");
    await expect(save).toBeDisabled();
    await expect(savedSpeech.speechTranscriber).toBeUndefined();
    await expect(install).not.toHaveBeenCalled();
  },
};

export const ReviewDraft: Story = {
  tags: ["!visual"],
  beforeEach() {
    const permission = spyOn(navigator.permissions, "query").mockResolvedValue(
      Object.assign(new EventTarget(), { name: "microphone", state: "granted" as const, onchange: null }),
    );
    return () => permission.mockRestore();
  },
  play: async (context) => {
    const { canvas, userEvent } = context;
    await userEvent.selectOptions(await openSpeech(context), "speechTranscriber");
    await userEvent.click(canvas.getByRole("button", { name: "Review speech changes" }));
    await expect(await canvas.findByRole("button", { name: "Save and continue" })).toBeEnabled();
    const pending = canvas.getByRole("combobox", model);
    await expect(pending).toHaveDisplayValue("SpeechTranscriber");
    await userEvent.selectOptions(pending, "standard");
    await expect(canvas.queryByRole("combobox", model)).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Continue" })).toBeEnabled();
    await expect(savedSpeech.speechTranscriber).toBeUndefined();
    await expect(install).not.toHaveBeenCalled();
  },
};

export const Ready: Story = {
  play: async (context) => {
    const { canvas, userEvent } = context;
    const select = await openSpeech(context);
    await userEvent.selectOptions(select, "speechTranscriber");
    await userEvent.click(canvas.getByRole("switch", { name: "Use window title hints" }));
    await waitFor(() => expect(select).toHaveAccessibleDescription(/is ready/));
    await expect(savedSpeech.speechTranscriber).toBeUndefined();
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await expect(await canvas.findByText("Saved")).toBeVisible();
    await expect(savedSpeech).toMatchObject({ useNative: true, speechTranscriber: true, windowTerms: true });
    await userEvent.click(canvas.getByRole("button", { name: "Library" }));
    const restored = await openSpeech(context);
    await expect(restored).toHaveDisplayValue("SpeechTranscriber");
    await userEvent.selectOptions(restored, "standard");
    await expect(restored).not.toHaveAccessibleDescription();
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(restored).toHaveDisplayValue("SpeechTranscriber");
    await waitFor(() => expect(restored).toHaveAccessibleDescription(/is ready/));
    await expect(install).not.toHaveBeenCalled();
  },
};

export const Download: Story = {
  play: async (context) => {
    const { canvas, userEvent } = context;
    check.mockResolvedValue("download");
    const select = await openSpeech(context);
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Language" }), "ja");
    await userEvent.selectOptions(select, "speechTranscriber");
    await expect(await canvas.findByRole("button", download)).toBeEnabled();
    await expect(select).toHaveAccessibleDescription(/uses Standard.*from Apple/);
    await expect(check).toHaveBeenCalledExactlyOnceWith({ language: "ja" });
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await expect(await canvas.findByText("Saved")).toBeVisible();
    await expect(savedSpeech).toMatchObject({ language: "ja", speechTranscriber: true });
    await expect(install).not.toHaveBeenCalled();
  },
};

export const Downloading: Story = {
  play: async (context) => {
    const { canvas, userEvent } = context;
    check.mockResolvedValueOnce("download").mockResolvedValue("downloading");
    const select = await openSpeech(context);
    await userEvent.selectOptions(select, "speechTranscriber");
    await userEvent.click(await canvas.findByRole("button", download));
    await expect(install).toHaveBeenCalledExactlyOnceWith({ language: "en" });
    await expect(select).toHaveAccessibleDescription(/Downloading.*uses Standard/);
    await expect(canvas.queryByRole("button", download)).not.toBeInTheDocument();
    await expect(savedSpeech.speechTranscriber).toBeUndefined();
  },
};

export const DownloadComplete: Story = {
  tags: ["!visual"],
  play: async (context) => {
    const { canvas, userEvent } = context;
    check.mockResolvedValueOnce("download");
    const select = await openSpeech(context);
    await userEvent.selectOptions(select, "speechTranscriber");
    await userEvent.click(await canvas.findByRole("button", download));
    await waitFor(() => expect(select).toHaveAccessibleDescription(/is ready/), { timeout: 5000 });
    await expect(check).toHaveBeenCalledTimes(2);
    await expect(install).toHaveBeenCalledExactlyOnceWith({ language: "en" });
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await expect(await canvas.findByText("Saved")).toBeVisible();
    await userEvent.selectOptions(select, "standard");
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await expect(await canvas.findByText("Saved")).toBeVisible();
    await expect(savedSpeech.speechTranscriber).toBe(false);
  },
};

export const Unsupported: Story = {
  play: async (context) => {
    const { canvas, userEvent } = context;
    let finish: (() => void) | undefined;
    check.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve("download");
    })).mockResolvedValue("unsupported");
    const select = await openSpeech(context);
    await userEvent.selectOptions(select, "speechTranscriber");
    await waitFor(() => expect(check).toHaveBeenCalledExactlyOnceWith({ language: "en" }));
    await expect(select).toHaveAccessibleDescription(/Checking/);
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Language" }), "ja");
    await waitFor(() => expect(select).toHaveAccessibleDescription(/doesn’t support.*uses Standard/));
    finish?.();
    await expect(check).toHaveBeenLastCalledWith({ language: "ja" });
    await expect(canvas.queryByRole("button", download)).not.toBeInTheDocument();
    await expect(install).not.toHaveBeenCalled();
  },
};

export const ErrorState: Story = {
  play: async (context) => {
    const { canvas, userEvent } = context;
    check.mockResolvedValueOnce("error").mockResolvedValueOnce("download");
    install.mockRejectedValueOnce(new Error("Synthetic download failure"));
    const select = await openSpeech(context);
    await userEvent.selectOptions(select, "speechTranscriber");
    await userEvent.click(await canvas.findByRole("button", { name: "Retry" }));
    const button = await canvas.findByRole("button", download);
    await expect(install).not.toHaveBeenCalled();
    await userEvent.click(button);
    await expect(await canvas.findByRole("button", { name: "Retry" })).toBeEnabled();
    await expect(select).toHaveFocus();
    await expect(select).toHaveAccessibleDescription(/Couldn’t load.*uses Standard/);
    await expect(install).toHaveBeenCalledExactlyOnceWith({ language: "en" });
  },
};

export const InvalidLanguage: Story = {
  play: async (context) => {
    const { canvas, userEvent } = context;
    const select = await openSpeech(context);
    const language = canvas.getByRole("combobox", { name: "Language" });
    await userEvent.selectOptions(language, "custom");
    const code = canvas.getByRole("textbox", { name: "Language code" });
    await userEvent.clear(code);
    await userEvent.type(code, "ja JP");
    await userEvent.selectOptions(select, "speechTranscriber");
    await expect(code).toBeInvalid();
    await expect(code).toHaveAccessibleDescription(/valid language code/);
    await expect(canvas.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect(check).not.toHaveBeenCalled();
    await userEvent.selectOptions(language, "ja");
    await waitFor(() => expect(select).toHaveAccessibleDescription(/is ready/));
    await expect(canvas.getByRole("button", { name: "Save" })).toBeEnabled();
    await expect(check).toHaveBeenCalledExactlyOnceWith({ language: "ja" });
    await userEvent.selectOptions(language, "custom");
    const custom = canvas.getByRole("textbox", { name: "Language code" });
    await userEvent.clear(custom);
    await userEvent.type(custom, "auto");
    await expect(custom).toBeInvalid();
    await expect(canvas.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect(install).not.toHaveBeenCalled();
  },
};

export const SavedApiKey: Story = {
  tags: ["!visual"],
  beforeEach() {
    resetRpc([], "desktop", "ready", {
      getSpeechTranscriberStatus: check,
      async getTranscriptionConfig() {
        return { ...savedSpeech, nativeAvailable: true, speechTranscriber: true,
          apiKey: "fixture", apiBaseUrl: "https://speech.example/v1", model: "sample" };
      },
    });
  },
  play: async (context) => {
    const { canvas, userEvent } = context;
    const select = await openSpeech(context);
    await waitFor(() => expect(select).toHaveAccessibleDescription(/is ready/));
    await expect(canvas.queryByText(/speech\.example/)).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("switch", { name: "Use Apple speech recognition" }));
    await expect(canvas.getByText("Transcription sends audio to speech.example.")).toBeVisible();
  },
};

function apiOnly(platform: "linux" | "win32", apiKey: string) {
  resetRpc([], "desktop", "ready", {
    async getPlatform() { return { platform, nativeSystemAudioAvailable: true }; },
    async getTranscriptionConfig() {
      return { ...savedSpeech, nativeAvailable: false, apiKey, apiBaseUrl: "https://speech.example/v1", model: "sample" };
    },
  });
}

export const FirstApiKey: Story = {
  tags: ["!visual"],
  beforeEach() { apiOnly("win32", ""); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    await userEvent.click(await canvas.findByText("Speech recognition"));
    await userEvent.type(await canvas.findByLabelText("API key"), "fixture");
    await expect(canvas.getByText("Transcription sends audio to speech.example.")).toBeVisible();
    await expect(savedSpeech.useNative).toBe(true);
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await expect(await canvas.findByText("Saved")).toBeVisible();
    await expect(savedSpeech).toMatchObject({ useNative: false, apiKey: "fixture" });
  },
};

export const ConfirmApi: Story = {
  beforeEach() { apiOnly("linux", "fixture"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    await userEvent.click(await canvas.findByText("Speech recognition"));
    const confirm = await canvas.findByRole("button", { name: "Use Whisper API" });
    confirm.scrollIntoView({ block: "center" });
    await expect(canvas.getByText("Transcription sends audio to speech.example.")).toBeVisible();
    await expect(savedSpeech.useNative).toBe(true);
  },
};

export const SaveExistingApi: Story = {
  ...ConfirmApi,
  tags: ["!visual"],
  play: async (context) => {
    await ConfirmApi.play?.(context);
    const { canvas, userEvent } = context;
    await userEvent.click(canvas.getByRole("button", { name: "Use Whisper API" }));
    await expect(await canvas.findByText("Saved")).toBeVisible();
    await expect(savedSpeech).toMatchObject({ useNative: false, apiKey: "fixture" });
    await expect(canvas.getByRole("button", { name: "Save" })).toBeDisabled();
  },
};

export const MovedFromMac: Story = {
  beforeEach() {
    resetRpc([], "desktop", "ready", {
      async getPlatform() { return { platform: "win32", nativeSystemAudioAvailable: true }; },
      async getTranscriptionConfig() {
        return { ...savedSpeech, nativeAvailable: false, speechTranscriber: true,
          apiKey: "fixture", apiBaseUrl: "https://speech.example/v1", model: "sample" };
      },
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    await userEvent.click(await canvas.findByText("Speech recognition"));
    const choose = { name: "Set up Whisper API" };
    await userEvent.click(await canvas.findByRole("button", choose));
    await expect(canvas.getByText("Transcription sends audio to speech.example.")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(savedSpeech.useNative).toBe(true);
    await expect(canvas.queryByRole("combobox", model)).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", choose));
    await expect(savedSpeech.useNative).toBe(true);
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await expect(await canvas.findByText("Saved")).toBeVisible();
    await expect(savedSpeech.useNative).toBe(false);
    await expect(check).not.toHaveBeenCalled();
    await expect(install).not.toHaveBeenCalled();
  },
};
