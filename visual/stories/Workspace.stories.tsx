import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, spyOn, waitFor } from "storybook/test";
import App from "../../src/mainview/App";
import { useDictationStore } from "../../src/mainview/stores/dictationStore";
import { useRecordingStore } from "../../src/mainview/stores/recordingStore";
import { useUpdateStore } from "../../src/mainview/stores/updateStore";
import { resetRpc, savedSpeech } from "./electrobun-view";
import { dictation, expiredRecording, incompleteResult, longDictation, meeting, partialRecording, recording, shortDictation } from "./fixtures";

const meta = {
  title: "Workspace/Main window",
  component: App,
  tags: ["visual"],
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const LibraryEmpty: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("No recordings yet")).toBeVisible();
  },
};

export const LibraryHistory: Story = {
  beforeEach() { resetRpc([recording, expiredRecording]); },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: /next rehearsal/ })).toBeVisible();
  },
};

export const LibraryUpdateAvailable: Story = {
  beforeEach() {
    resetRpc([recording]);
    useUpdateStore.setState({ updateStatus: "available" });
  },
  play: async ({ canvas, userEvent }) => {
    const settings = await canvas.findByRole("button", { name: "Settings" });
    await expect(settings).toHaveAccessibleDescription("Settings · Update available");
    await userEvent.click(settings);
    await expect(await canvas.findByRole("button", { name: "Update available" })).toBeVisible();
    await userEvent.click(settings);
    await expect(await canvas.findByRole("button", { name: /next rehearsal/ })).toBeVisible();
  },
};

export const LibraryExpiredAudio: Story = {
  beforeEach() { resetRpc([expiredRecording]); },
  play: async ({ canvas, userEvent }) => {
    const row = await canvas.findByRole("button", { name: /sample agenda/ });
    await userEvent.click(row);
    await expect(await canvas.findByText(/Audio expired. Transcripts and notes are still available/)).toBeVisible();
  },
};

export const Settings: Story = {
  // Existing shortcut buttons announce their action instead of the visible keycaps.
  parameters: { a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } } },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    await expect(await canvas.findByText(/Shortcuts and dictation require the desktop app/)).toBeVisible();
    await expect(canvas.queryByText("Use window title hints")).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: /Set up dictation/ }));
    await userEvent.click(await canvas.findByRole("button", { name: "Continue" }));
    await expect(canvas.getByRole("button", { name: "Shortcut" })).toHaveAttribute("aria-current", "step");
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    // The version control fades in after its RPC resolves; axe needs its final contrast.
    const version = await canvas.findByRole("button", { name: "v0.0.0-fixture" });
    await waitFor(() => expect(version).toHaveStyle({ opacity: "1" }));
  },
};

export const ReservedPasteShortcut: Story = {
  parameters: Settings.parameters,
  beforeEach() {
    resetRpc([], "desktop");
    useDictationStore.setState({ enabled: true });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    const meeting = await canvas.findByRole("button", { name: "Change meeting shortcut" });
    const recording = canvas.getByRole("button", { name: "Change recording shortcut" });
    const warning = "Cmd+V is reserved for Paste. Choose a different shortcut.";
    await userEvent.click(meeting);
    await userEvent.keyboard("{Meta>}v{/Meta}");
    await expect(meeting).toHaveAccessibleDescription(warning);
    await userEvent.keyboard("{Meta>}{Shift>}v{/Shift}{/Meta}");
    await waitFor(() => expect(meeting).toHaveTextContent("Cmd+Shift+V"));
    await userEvent.click(canvas.getByRole("button", { name: "Reset meeting shortcut" }));
    await waitFor(() => expect(meeting).toHaveTextContent("Cmd+Option+Shift+M"));
    await userEvent.click(recording);
    await userEvent.keyboard("{Meta>}v{/Meta}");
    await expect(recording).toHaveAccessibleDescription(warning);
    await userEvent.keyboard("{Escape}");
    await expect(recording).toHaveTextContent("Cmd+Shift+R");
    await userEvent.click(recording);
    await userEvent.keyboard("{Meta>}v{/Meta}");
    await expect(canvas.getByText(warning)).toBeVisible();
    const version = await canvas.findByRole("button", { name: "v0.0.0-fixture" });
    await waitFor(() => expect(version).toHaveStyle({ opacity: "1" }));
    // Blurring the shortcut editor cancels capture and clears the warning.
    await expect(recording).toHaveFocus();
    recording.dataset.visualKeepFocus = "true";
  },
};

export const GlobeShortcut: Story = {
  parameters: Settings.parameters,
  beforeEach() {
    resetRpc([], "desktop");
    useDictationStore.setState({ enabled: true });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    const toggle = await canvas.findByRole("switch", { name: "Hold" });
    await waitFor(() => expect(toggle).toBeEnabled());
    await expect(toggle).not.toBeChecked();
    const hold = canvas.getByRole("button", { name: "Change hold shortcut" });
    const group = canvas.getByRole("group", { name: "Dictation controls" });
    await expect(group).toContainElement(canvas.getByRole("switch", { name: "Dictation" }));
    await expect(group).toContainElement(canvas.getByRole("button", { name: "Change recording shortcut" }));
    await expect(group).toContainElement(hold);
    await expect(hold).toHaveTextContent("Fn");
    await expect(canvas.getByRole("switch", { name: "Hands-free" })).toBeChecked();
    await expect(canvas.queryByText("Press to toggle")).not.toBeInTheDocument();
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    const handsFree = canvas.getByRole("button", { name: "Change hands-free shortcut" });
    await expect(group).toContainElement(handsFree);
    await expect(handsFree).toHaveTextContent("Fn+Space");
    const more = canvas.getByRole("button", { name: "More hands-free shortcuts" });
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.queryByRole("button", { name: "Change recording shortcut" })).not.toBeInTheDocument();
    await userEvent.click(more);
    await expect(canvas.getByRole("switch", { name: "Additional hands-free shortcut" })).toBeChecked();
    await expect(canvas.getByRole("button", { name: "Change recording shortcut" })).toHaveTextContent("Cmd+Shift+R");
    await userEvent.click(more);
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.queryByText("Press to toggle")).not.toBeInTheDocument();
    const version = await canvas.findByRole("button", { name: "v0.0.0-fixture" });
    await waitFor(() => expect(version).toHaveStyle({ opacity: "1" }));
  },
};

export const WindowTitleHints: Story = {
  parameters: Settings.parameters,
  beforeEach: GlobeShortcut.beforeEach,
  play: async ({ canvas, userEvent }) => {
    const hints = { name: "Use window title hints" };
    const openSpeech = async () => {
      await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
      await userEvent.click(await canvas.findByText("Speech recognition"));
      return canvas.getByRole("switch", hints);
    };
    const saveAndReopen = async (windowTerms: boolean) => {
      await userEvent.click(canvas.getByRole("button", { name: "Save" }));
      await expect(await canvas.findByText("Saved")).toBeVisible();
      await expect(savedSpeech).toMatchObject({ useNative: true, windowTerms });
      await userEvent.click(canvas.getByRole("button", { name: "Library" }));
      return openSpeech();
    };

    const toggle = await openSpeech();
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toHaveAccessibleDescription(/up to 3 terms.*on-device recognition only.*Accessibility/);
    await userEvent.click(toggle);
    await expect(toggle).toBeChecked();
    await expect(savedSpeech.windowTerms).toBeUndefined();
    await expect(await saveAndReopen(true)).toBeChecked();

    await userEvent.click(canvas.getByRole("switch", { name: "Use Apple speech recognition" }));
    await expect(canvas.getByLabelText("API key")).toBeVisible();
    await expect(canvas.queryByRole("switch", hints)).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    const restored = canvas.getByRole("switch", hints);
    await expect(restored).toBeChecked();
    await userEvent.click(restored);
    const reopened = await saveAndReopen(false);
    await expect(reopened).not.toBeChecked();
    reopened.scrollIntoView({ block: "center" });
  },
};

export const ReviewWindowTitleHints: Story = {
  parameters: Settings.parameters,
  beforeEach() {
    resetRpc([], "desktop");
    const permission = spyOn(navigator.permissions, "query").mockResolvedValue(
      Object.assign(new EventTarget(), { name: "microphone", state: "granted" as const, onchange: null }),
    );
    return () => permission.mockRestore();
  },
  play: async ({ canvas, userEvent }) => {
    const hints = { name: "Use window title hints" };
    const apple = { name: "Use Apple speech recognition" };
    const editHints = async () => {
      await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
      await userEvent.click(await canvas.findByText("Speech recognition"));
      await userEvent.click(canvas.getByRole("switch", hints));
    };
    const save = async () => {
      await userEvent.click(canvas.getByRole("button", { name: "Save" }));
      await expect(await canvas.findByText("Saved")).toBeVisible();
    };

    await editHints();
    await userEvent.click(canvas.getByRole("button", { name: "Review speech changes" }));
    await expect(await canvas.findByRole("button", { name: "Save and continue" })).toBeEnabled();
    const pending = canvas.getByRole("switch", hints);
    await expect(pending).toBeChecked();
    await userEvent.click(pending);
    await expect(canvas.queryByRole("switch", hints)).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Continue" })).toBeEnabled();
    await expect(savedSpeech.windowTerms).toBeUndefined();

    await editHints();
    await userEvent.click(canvas.getByRole("switch", apple));
    await expect(canvas.queryByRole("switch", hints)).not.toBeInTheDocument();
    await save();
    await expect(savedSpeech.useNative).toBe(false);
    await expect(savedSpeech.windowTerms).not.toBe(true);
    await userEvent.click(canvas.getByRole("switch", apple));
    const restored = canvas.getByRole("switch", hints);
    await expect(restored).not.toBeChecked();
    await userEvent.click(restored);
    await save();
    await expect(savedSpeech).toMatchObject({ useNative: true, windowTerms: true });

    // Switching back to Apple from setup would reactivate the previous opt-in.
    await userEvent.click(canvas.getByRole("switch", hints));
    await userEvent.click(canvas.getByRole("switch", apple));
    await save();
    await expect(savedSpeech).toMatchObject({ useNative: false, windowTerms: true });
    await userEvent.click(canvas.getByRole("button", { name: /Set up dictation/ }));
    await userEvent.click(await canvas.findByRole("switch", apple));
    const reactivated = canvas.getByRole("switch", hints);
    await expect(reactivated).toBeChecked();
    await userEvent.click(reactivated);
    await expect(reactivated).not.toBeChecked();
    await expect(savedSpeech).toMatchObject({ useNative: false, windowTerms: true });
  },
};

export const AdditionalHandsFreeShortcut: Story = {
  parameters: Settings.parameters,
  beforeEach: GlobeShortcut.beforeEach,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    const globalShortcut = await canvas.findByRole("switch", { name: "Hands-free" });
    await waitFor(() => expect(globalShortcut).toBeChecked());
    await userEvent.click(globalShortcut);
    await waitFor(() => expect(globalShortcut).not.toBeChecked());
    const hold = canvas.getByRole("switch", { name: "Hold" });
    await userEvent.click(hold);
    await waitFor(() => expect(hold).toBeChecked());
    await expect(canvas.queryByRole("button", { name: "Change recording shortcut" })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "More hands-free shortcuts" }));
    await expect(canvas.getByRole("switch", { name: "Additional hands-free shortcut" })).not.toBeChecked();
    await expect(canvas.getByRole("button", { name: "Change recording shortcut" })).toHaveTextContent("Cmd+Shift+R");
    await expect(canvas.getByRole("button", { name: "Change hands-free shortcut" })).toHaveTextContent("Fn+Space");
    const version = await canvas.findByRole("button", { name: "v0.0.0-fixture" });
    await waitFor(() => expect(version).toHaveStyle({ opacity: "1" }));
  },
};

export const CustomDictationShortcuts: Story = {
  parameters: Settings.parameters,
  beforeEach: GlobeShortcut.beforeEach,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    const toggle = await canvas.findByRole("switch", { name: "Hold" });
    const hold = canvas.getByRole("button", { name: "Change hold shortcut" });
    await waitFor(() => expect(hold).toBeEnabled());
    await userEvent.click(hold);
    await userEvent.keyboard("{Alt>}i{/Alt}");
    await waitFor(() => expect(hold).toHaveTextContent("Option+I"));
    await expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    const handsFree = canvas.getByRole("button", { name: "Change hands-free shortcut" });
    await expect(handsFree).toHaveTextContent("Fn+Space");
    await userEvent.click(handsFree);
    await waitFor(() => expect(handsFree).toHaveAttribute("aria-pressed", "true"));
    window.dispatchEvent(new CustomEvent("toggle-recording", { detail: { globe: "down" } }));
    await waitFor(() => expect(handsFree).toHaveAccessibleDescription(/Already used for hold/));
    await expect(useDictationStore.getState().phase).toBe("idle");
    await userEvent.keyboard("{Alt>}j{/Alt}");
    await waitFor(() => expect(handsFree).toHaveTextContent("Option+J"));
    await userEvent.click(hold);
    await userEvent.click(canvas.getByRole("button", { name: "Fn" }));
    await waitFor(() => expect(hold).toHaveTextContent("Fn"));
    await userEvent.click(canvas.getByRole("button", { name: "Reset hands-free shortcut" }));
    await waitFor(() => expect(handsFree).toHaveTextContent("Fn+Space"));
    await userEvent.click(handsFree);
    await userEvent.keyboard("{Alt>}j{/Alt}");
    await waitFor(() => expect(handsFree).toHaveTextContent("Option+J"));
    await userEvent.click(hold);
    await userEvent.keyboard("{Alt>}i{/Alt}");
    await waitFor(() => expect(hold).toHaveTextContent("Option+I"));
    await expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    await expect(canvas.getByRole("switch", { name: "Hands-free" })).toBeChecked();
    const globalEditor = canvas.getByRole("button", { name: "Change recording shortcut" });
    await userEvent.click(globalEditor);
    await userEvent.keyboard("{Alt>}j{/Alt}");
    await expect(globalEditor).toHaveAccessibleDescription(/Already used for hands-free/);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(canvas.getByRole("button", { name: "More hands-free shortcuts" }));
    const pairedEditor = canvas.getByRole("button", { name: "Change hands-free shortcut" });
    await expect(pairedEditor).toHaveTextContent("Option+J");
    await userEvent.click(pairedEditor);
    await userEvent.keyboard("{Alt>}k{/Alt}");
    await waitFor(() => expect(pairedEditor).toHaveTextContent("Option+K"));
    await expect(toggle).not.toBeChecked();
    await expect(globalEditor).toHaveTextContent("Cmd+Shift+R");
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    await expect(hold).toHaveTextContent("Option+I");
    await expect(canvas.getByRole("button", { name: "Change hands-free shortcut" })).toHaveTextContent("Option+K");
    await expect(canvas.getByRole("button", { name: "More hands-free shortcuts" })).toHaveAttribute("aria-expanded", "false");
  },
};

export const PasteLastDictationShortcut: Story = {
  parameters: Settings.parameters,
  beforeEach() {
    resetRpc([], "desktop");
    useDictationStore.setState({ enabled: true });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
    const toggle = await canvas.findByRole("switch", { name: "Paste last dictation" });
    const editor = canvas.getByRole("button", { name: "Change paste last dictation shortcut" });
    await expect(toggle).not.toBeChecked();
    await expect(editor).toHaveTextContent("Cmd+Option+Shift+P");
    await userEvent.click(editor);
    await userEvent.keyboard("[F8]");
    await expect(canvas.getByText(/Hold Cmd, Ctrl or Option/)).toBeVisible();
    await userEvent.keyboard("{Meta>}v{/Meta}");
    await expect(canvas.getByText(/Cmd\+V is reserved for Paste/)).toBeVisible();
    await userEvent.keyboard("{Meta>}{Shift>}r{/Shift}{/Meta}");
    await expect(canvas.getByText(/Already used for recording/)).toBeVisible();
    await userEvent.keyboard("{Alt>}p{/Alt}");
    await waitFor(() => expect(editor).toHaveTextContent("Option+P"));
    await expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    await userEvent.click(canvas.getByRole("button", { name: "Reset paste last dictation shortcut" }));
    await waitFor(() => expect(editor).toHaveTextContent("Cmd+Option+Shift+P"));
    await expect(toggle).toBeChecked();
    const version = await canvas.findByRole("button", { name: "v0.0.0-fixture" });
    await waitFor(() => expect(version).toHaveStyle({ opacity: "1" }));
  },
};

export const InterruptedDictation: Story = {
  beforeEach() { resetRpc([], "desktop"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Recorder$/ }));
    const state = useRecordingStore.getState();
    useDictationStore.setState({ enabled: true, phase: "recording" });
    state.setSessionState({ type: "recording", sessionId: recording.id, activeTracks: ["mic"], startTime: Date.now() });
    state.setNativeMicReceiveState("gap");
    const save = () => canvas.getByRole("button", { name: "Save audio only" });
    await expect(await canvas.findByText("Check your microphone connection.")).toBeVisible();
    await expect(save()).toBeEnabled();
    state.setNativeMicReceiveState("receiving");
    await expect(await canvas.findByText("Check the partial recording in Library after stopping.")).toBeVisible();
    await expect(save()).toBeEnabled();
    await expect(canvas.queryByText("Stop & transcribe")).not.toBeInTheDocument();
  },
};

export const Processing: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Recorder$/ }));
    useDictationStore.setState({ phase: "transcribing" });
    await expect(await canvas.findByText("Transcribing…")).toBeVisible();
  },
};

export const Saved: Story = {
  beforeEach() { resetRpc([recording]); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Recorder$/ }));
    const { setSessionState } = useRecordingStore.getState();
    setSessionState({ type: "stopping", sessionId: recording.id });
    setSessionState({ type: "idle" });
    await expect(await canvas.findByText("Saved for this session only")).toBeVisible();
  },
};

export const LibraryDictation: Story = {
  beforeEach() { resetRpc([shortDictation, meeting, expiredRecording], "desktop"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /next rehearsal/ }));
    await expect(canvas.getByRole("button", { name: "Copy" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Transcribe again" })).toBeEnabled();
    await expect(canvas.queryByRole("slider")).not.toBeInTheDocument();
    await waitFor(() => expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled(), { timeout: 15000 });
  },
};

export const LibraryLateDictation: Story = {
  beforeEach() {
    resetRpc([{ ...recording, transcripts: undefined }, meeting], "desktop");
    useDictationStore.setState({ enabled: true });
  },
  play: async ({ canvas, userEvent }) => {
    const meetings = await canvas.findByRole("button", { name: "Meetings" });
    await userEvent.click(meetings);
    const { token, recordingId, text } = dictation;
    const { begin, finish, bindPracticeField } = useDictationStore.getState();
    const finishDictation = fn(async () => ({ success: true }));
    const insert = fn(() => true);
    begin({
      beginDictation: async () => ({ token }),
      finishDictation,
      discardDictation: async () => ({ success: true }),
    });
    finish(recordingId);
    bindPracticeField(insert);
    await waitFor(() => expect(finishDictation).toHaveBeenCalledTimes(1));

    // Library can receive the completed transcript before the timeout notification.
    window.dispatchEvent(new CustomEvent("transcription-status", {
      detail: { recordingId, result: { status: "done", trackKind: "mic", text } },
    }));
    window.dispatchEvent(new CustomEvent("dictation-result", {
      detail: { token, recordingId, status: "error", reason: "timeout", text: "" },
    }));
    const notice = await canvas.findByRole("region", { name: "Dictation result" });
    await expect(notice).toHaveTextContent("Saved in Library. Nothing was pasted.");
    await expect(meetings).toHaveAttribute("aria-pressed", "true");
    await expect(canvas.queryByRole("button", { name: /next rehearsal/ })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Open recording" }));
    await expect(canvas.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    await expect(canvas.getByRole("textbox", { name: "Microphone transcript" })).toHaveValue(text);
    await expect(canvas.queryByRole("region", { name: "Dictation result" })).not.toBeInTheDocument();
    await expect(canvas.queryByText("Partial transcript")).not.toBeInTheDocument();
    await expect(insert).not.toHaveBeenCalled();
    await expect(useDictationStore.getState().formattedById.has(recordingId)).toBe(false);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled(), { timeout: 15000 });
  },
};

const joinedSpeech = "The next rehearsal starts at ten.\nPlease bring the revised script.";

export const LibraryInterruptedAudio: Story = {
  beforeEach() {
    resetRpc([{ ...recording, incompleteAudio: true, transcripts: undefined }, expiredRecording], "desktop");
  },
  play: async ({ canvas, userEvent }) => {
    const row = await canvas.findByRole("button", { name: /Incomplete audio/ });
    await userEvent.click(row);
    await expect(row).toHaveTextContent("Incomplete audio");
    await expect(canvas.queryByText("Partial transcript")).not.toBeInTheDocument();
    await waitFor(() => expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled(), { timeout: 15000 });
  },
};

export const LibraryPartialTranscript: Story = {
  beforeEach() {
    resetRpc([partialRecording, expiredRecording, meeting], "desktop");
    useDictationStore.setState({ result: { ...incompleteResult, reason: "timeout" } });
  },
  play: async ({ canvas, userEvent }) => {
    const open = await canvas.findByRole("button", { name: "Open recording" });
    await expect(canvas.getByRole("region", { name: "Dictation result" })).toHaveTextContent("Nothing was pasted.");
    await expect(canvas.queryByText("Partial transcript")).not.toBeInTheDocument();
    const search = canvas.getByRole("searchbox", { name: "Search library" });
    await userEvent.type(search, "agenda");
    await expect(canvas.queryByRole("button", { name: /next rehearsal/ })).not.toBeInTheDocument();
    await userEvent.click(open);
    await expect(search).toHaveValue("");
    await expect(canvas.queryByRole("region", { name: "Dictation result" })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Meetings" }));
    await expect(canvas.queryByRole("textbox", { name: "Microphone transcript" })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Open recording" }));
    await expect(canvas.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    await expect(canvas.getByText("Partial transcript")).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "Microphone transcript" })).toHaveValue(joinedSpeech);
    await expect(canvas.getByText("Gap 00:12–00:21")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Transcribe again" })).toBeEnabled();
    await waitFor(() => expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled(), { timeout: 15000 });
  },
};

export const LibraryPartialRetryFailed: Story = {
  beforeEach() { resetRpc([partialRecording], "desktop"); },
  play: async ({ canvas, userEvent }) => {
    const row = await canvas.findByRole("button", { expanded: false, name: /Partial transcript/ });
    await expect(row).toHaveTextContent("The next rehearsal starts at ten.");
    await expect(row).not.toHaveTextContent("Unrecognized");
    // The preview provides a synthetic clipboard. Exercise both copy actions.
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      await userEvent.click(canvas.getByRole("button", { name: "Copy transcript" }));
      await expect(write).toHaveBeenNthCalledWith(1, joinedSpeech);
      await userEvent.click(row);
      await userEvent.click(canvas.getByRole("button", { name: "Copy mic transcript" }));
      await expect(write).toHaveBeenNthCalledWith(2, joinedSpeech);
    } finally {
      write.mockRestore();
    }
    const retry = canvas.getByRole("button", { name: "Transcribe again" });
    await userEvent.click(retry);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Speech recognition is temporarily unavailable.");
    await expect(retry).toBeEnabled();
    await userEvent.click(row);
    await expect(row).toHaveTextContent("Retry failed");
    await userEvent.click(row);
    await expect(canvas.getByRole("textbox", { name: "Microphone transcript" })).toHaveValue(joinedSpeech);
    await expect(canvas.getByText("Gap 00:12–00:21")).toBeVisible();
    await expect(canvas.getByText("Partial transcript")).toBeVisible();
    await waitFor(() => expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled(), { timeout: 15000 });
  },
};

export const LibraryPartialRetry: Story = {
  beforeEach() {
    resetRpc([partialRecording], "desktop", "transcribing");
    useDictationStore.setState({ result: incompleteResult });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Open recording" }));
    await userEvent.click(canvas.getByRole("button", { name: "Transcribe again" }));
    await expect(canvas.getByRole("button", { name: "Transcribing Mic…" })).toBeDisabled();
    const search = canvas.getByRole("searchbox", { name: "Search library" });
    await userEvent.type(search, "hidden");
    await userEvent.click(canvas.getByRole("button", { name: "Open recording" }));
    await expect(search).toHaveValue("");
    await expect(canvas.getByRole("button", { name: "Transcribing Mic…" })).toBeDisabled();
    const row = canvas.getByRole("button", { expanded: true, name: /Partial transcript/ });
    await expect(row).toHaveTextContent("Gap 00:12–00:21");
    await expect(canvas.getByRole("textbox", { name: "Microphone transcript" })).toHaveValue(joinedSpeech);
    await userEvent.click(row);
    await expect(row).toHaveTextContent("Transcribing…");
    await expect(canvas.queryByRole("region", { name: "Dictation result" })).not.toBeInTheDocument();
    const text = "The next rehearsal starts at ten. Meet in the main hall. Please bring the revised script.";
    window.dispatchEvent(new CustomEvent("transcription-status", {
      detail: { recordingId: partialRecording.id, result: { status: "done", trackKind: "mic", text } },
    }));
    await waitFor(() => expect(row).not.toHaveTextContent("Partial transcript"));
    await expect(canvas.queryByRole("region", { name: "Dictation result" })).not.toBeInTheDocument();
    await userEvent.click(row);
    await expect(row).not.toHaveTextContent("Gap 00:12–00:21");
    await expect(canvas.getByRole("textbox", { name: "Microphone transcript" })).toHaveValue(text);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled(), { timeout: 15000 });
  },
};

export const LibraryLongTranscript: Story = {
  beforeEach() { resetRpc([longDictation, expiredRecording], "desktop"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /revised rehearsal plan/ }));
    const text = canvas.getByRole("textbox", { name: "Latest transcript" });
    await expect(text).toHaveValue(longDictation.formattedDictation);
    await expect(text.scrollHeight).toBeGreaterThan(text.clientHeight);
    await expect(text).toHaveStyle({ overflowY: "auto" });
    await waitFor(() => expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled(), { timeout: 15000 });
  },
};

export const LibraryMeeting: Story = {
  beforeEach() { resetRpc([meeting], "desktop"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /Sound check/ }));
    await expect(canvas.getByRole("button", { name: "Copy minutes" })).toBeVisible();
    const jump = canvas.getByRole("button", { name: "Jump to 0:21" });
    await waitFor(() => expect(jump).toBeEnabled(), { timeout: 15000 });
    await userEvent.click(canvas.getByRole("button", { name: "Play" }));
    await expect(await canvas.findByRole("button", { name: "Pause" })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Pause" }));
    await expect(canvas.queryByText(/Playback unavailable/)).not.toBeInTheDocument();
    await userEvent.click(jump);
    const tracks = canvas.getAllByRole("slider");
    await expect(tracks).toHaveLength(2);
    for (const track of tracks) await expect(track).toHaveAttribute("aria-valuenow", "50");
  },
};

const gap = "[00:21–00:25 未認識]";
const conversation = {
  ...meeting,
  meeting: { startedAtMs: 0, notes: [] },
  transcripts: { mic: "来週の収録、何時にしましょうか。では、会議室を予約します。", system: `午後三時でお願いします。${gap}` },
  transcriptSegments: {
    mic: [
      { atMs: 2000, text: "来週の収録、何時にしましょうか。" },
      { atMs: 26000, text: "では、会議室を予約します。" },
    ],
    system: [
      { atMs: 15000, text: "午後三時でお願いします。" },
      { atMs: 21000, text: gap },
    ],
  },
};

export const LibraryMeetingTranscript: Story = {
  beforeEach() { resetRpc([conversation], "desktop"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /来週の収録/ }));
    const transcript = canvas.getByRole("list", { name: "Meeting transcript" });
    await expect(transcript).toHaveTextContent(/来週の収録.*午後三時.*会議室/);
    await expect(transcript).toHaveTextContent(gap);
    const playGap = canvas.getByRole("button", { name: "Play System from 0:21" });
    await waitFor(() => expect(playGap).toBeEnabled(), { timeout: 15000 });
    await userEvent.click(playGap);
    await expect(await canvas.findByRole("button", { name: "Pause" })).toBeEnabled();
    const tracks = canvas.getAllByRole("slider");
    await expect(tracks).toHaveLength(2);
    // The audio clock keeps advancing between user actions, even on slow runners.
    for (const track of tracks) await expect(Number(track.getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(50);

    await userEvent.click(canvas.getByRole("button", { name: "Play Mic from 0:02" }));
    await userEvent.click(canvas.getByRole("button", { name: "Pause" }));
    await expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled();
    const pausedTimes = tracks.map(track => track.getAttribute("aria-valuetext"));
    await expect(pausedTimes[0]).toBeTruthy();
    await expect(pausedTimes[1]).toBe(pausedTimes[0]);
    for (const track of tracks) {
      const progress = Number(track.getAttribute("aria-valuenow"));
      await expect(progress).toBeGreaterThan(0);
      await expect(progress).toBeLessThan(50);
    }
    // Reset both waveforms to a fixed position before the screenshot.
    tracks[0]?.focus();
    await userEvent.keyboard("{Home}");
    for (const track of tracks) await expect(track).toHaveAttribute("aria-valuenow", "0");
    await userEvent.click(canvas.getByRole("button", { name: "Export minutes" }));
    await expect(await canvas.findByText("Exported to /fixture/minutes.txt")).toBeVisible();
  },
};

export const LibraryMinutesExportFailed: Story = {
  beforeEach() { resetRpc([conversation], "desktop", "export-error"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /来週の収録/ }));
    await userEvent.click(canvas.getByRole("button", { name: "Export minutes" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Could not save the minutes");
    await expect(canvas.getByRole("button", { name: "Export minutes" })).toBeEnabled();
    await waitFor(() => expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled(), { timeout: 15000 });
  },
};

export const LibraryActions: Story = {
  beforeEach() { resetRpc([shortDictation, expiredRecording], "desktop"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /next rehearsal/ }));
    await expect(canvas.queryByRole("button", { name: /Download/ })).not.toBeInTheDocument();
    const more = canvas.getByRole("button", { name: "More actions" });
    await userEvent.click(more);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Download MP3" })).toBeEnabled(), { timeout: 15000 });
    await expect(canvas.queryByText(/WAV/i)).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Open recording folder" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Delete recording" }));
    await expect(canvas.getByRole("button", { name: "Confirm delete?" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByRole("button", { name: "Confirm delete?" })).not.toBeInTheDocument();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(more);
    await expect(canvas.getByRole("button", { name: "Delete recording" })).toBeVisible();
  },
};

export const LibraryUntranscribed: Story = {
  beforeEach() { resetRpc([{ ...recording, transcripts: undefined }], "desktop"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { expanded: false, name: /Recording/ }));
    await expect(canvas.getByRole("button", { name: "Transcribe" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Copy" })).not.toBeInTheDocument();
    await waitFor(() => expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled(), { timeout: 15000 });
  },
};

export const LibraryTranscriptionFailed: Story = {
  beforeEach() { resetRpc([shortDictation], "desktop"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /next rehearsal/ }));
    const retry = canvas.getByRole("button", { name: "Transcribe again" });
    await userEvent.click(retry);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Speech recognition is temporarily unavailable.");
    await expect(retry).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Copy" })).toBeEnabled();
    await waitFor(() => expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled(), { timeout: 15000 });
  },
};

export const CopyDictation: Story = {
  tags: ["!visual"],
  beforeEach() { resetRpc([shortDictation], "desktop"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /next rehearsal/ }));
    await userEvent.click(canvas.getByRole("button", { name: "Copy" }));
    await expect(await canvas.findByRole("button", { name: "Copied" })).toBeVisible();
  },
};

function afterPaint() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

export const LibraryLongRecording: Story = {
  beforeEach() { resetRpc([{ ...meeting, durationMs: 7_200_000 }], "desktop", "missing-system"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /Sound check/ }));
    await expect(await canvas.findByText("System audio unavailable.")).toBeVisible();
    const track = canvas.getByRole("slider");
    track.focus();
    await userEvent.keyboard("{End}{ArrowLeft}");
    await expect(track).toHaveAttribute("aria-valuetext", "1:59:55 of 2:00:00");
    await userEvent.click(canvas.getByRole("button", { name: "Play" }));
    await expect(await canvas.findByRole("button", { name: "Pause" })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Pause" }));
    await userEvent.click(canvas.getByRole("button", { name: "Jump to 0:21" }));
    await expect(track).toHaveAttribute("aria-valuetext", "0:21 of 2:00:00");
    // Paint the selected note before capture clears focus from its jump button.
    await afterPaint();
  },
};

export const LibraryAudioLoading: Story = {
  beforeEach() { resetRpc([shortDictation], "desktop", "loading"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /next rehearsal/ }));
    await expect(canvas.getByText("Loading audio…")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Play" })).toBeDisabled();
    const trigger = canvas.getByRole("button", { name: "More actions" });
    await userEvent.click(trigger);
    await expect(canvas.getByRole("button", { name: "Download MP3" })).toBeEnabled();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // A quick click can measure the trigger before the expanded row settles.
      await afterPaint();
      const menu = canvas.getByRole("group", { name: "More recording actions" });
      const panel = menu.getBoundingClientRect();
      const button = trigger.getBoundingClientRect();
      const gap = panel.top >= button.top ? panel.top - button.bottom : button.top - panel.bottom;
      await expect(gap).toBeCloseTo(0);
    }
  },
};

export const LibraryPlaybackUnavailable: Story = {
  beforeEach() { resetRpc([shortDictation], "desktop", "unavailable"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /next rehearsal/ }));
    await expect(await canvas.findByText(/Playback unavailable/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "More actions" }));
    await userEvent.click(canvas.getByRole("button", { name: "Download MP3" }));
    await expect(await canvas.findByText("Exported to /fixture/rehearsal.mp3")).toBeVisible();
  },
};

export const LibraryExporting: Story = {
  beforeEach() { resetRpc([shortDictation], "desktop", "exporting"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /next rehearsal/ }));
    const more = canvas.getByRole("button", { name: "More actions" });
    await userEvent.click(more);
    await userEvent.click(canvas.getByRole("button", { name: "Download MP3" }));
    await expect(await canvas.findByText("Exporting MP3…")).toBeVisible();
    await userEvent.click(more);
    await expect(canvas.getByRole("button", { name: "Download MP3" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Delete recording" })).toBeDisabled();
  },
};

export const LibraryExportFailed: Story = {
  beforeEach() { resetRpc([shortDictation], "desktop", "export-error"); },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /next rehearsal/ }));
    await userEvent.click(canvas.getByRole("button", { name: "More actions" }));
    await userEvent.click(canvas.getByRole("button", { name: "Download MP3" }));
    await expect(await canvas.findByText(/Export failed/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Play" })).toBeEnabled();
  },
};

export const VoiceInputs: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Recorder" }));
    const system = () => canvas.queryByRole("switch", { name: "System Audio" });
    await expect(await canvas.findByRole("combobox", { name: "Microphone device" })).toBeEnabled();
    await expect(system()).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Meeting" }));
    const toggle = await canvas.findByRole("switch", { name: "System Audio" });
    await expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    await userEvent.click(canvas.getByRole("button", { name: "Voice" }));
    await expect(system()).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Meeting" }));
    await expect(system()).toBeChecked();
    await userEvent.click(canvas.getByRole("button", { name: "Voice" }));
    await expect(canvas.getByRole("switch", { name: "Microphone" })).toBeChecked();
    await expect(system()).not.toBeInTheDocument();
  },
};
