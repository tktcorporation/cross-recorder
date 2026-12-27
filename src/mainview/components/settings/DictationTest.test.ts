import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { useMeetingStore } from "../../stores/meetingStore.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { DictationTest, addAtCaret, enableVoiceMicForPractice, isPracticeTarget, watchPracticeField } from "./DictationTest.js";

describe("practice field", () => {
  it("describes the shortcut and retention on desktop without prompting preview users", () => {
    const practice = (preview: boolean, hold = false) => renderToStaticMarkup(createElement(DictationTest, {
      chord: hold ? "Option+I" : "Ctrl+Shift+R",
      hold,
      platform: preview ? "browser-preview" : hold ? "darwin" : "win32",
      preview,
      promptForMic: true,
      onTested: vi.fn(),
    }));
    const desktop = practice(false);
    expect(desktop).toContain('aria-label="Practice field"');
    expect(desktop).toContain('aria-describedby="practice-instructions practice-help"');
    expect(desktop).toContain("Ctrl+Shift+R");
    expect(desktop).toContain("Allow microphone access");
    expect(desktop).toContain("Test recordings stay in Library until deleted.");
    expect(desktop).toContain("supported native text field");
    const held = practice(false, true);
    expect(held).toContain("Option+I");
    expect(held).toContain("release it");
    expect(held).not.toContain("press it again");
    const preview = practice(true);
    expect(preview).toContain("Voice input requires the desktop app.");
    expect(preview).not.toMatch(/Ctrl|Allow microphone access|Test recordings/);
  });

  it("enables only the idle Voice profile, even if the active mode changed after rendering", () => {
    const recorder = useRecordingStore.getState;
    const meeting = useMeetingStore.getState;
    try {
      recorder().setMicEnabled(false);
      meeting().selectNextRecordingMode("meeting");
      recorder().setMicEnabled(false);
      expect(enableVoiceMicForPractice()).toBe(false);
      expect(recorder().micEnabled).toBe(false);
      meeting().selectNextRecordingMode("voice");
      recorder().setSessionState({ type: "acquiring", requestedTracks: ["system"] });
      expect(enableVoiceMicForPractice()).toBe(false);
      expect(recorder().micEnabled).toBe(false);
      recorder().setSessionState({ type: "idle" });
      expect(enableVoiceMicForPractice()).toBe(true);
      expect(recorder().micEnabled).toBe(true);
      meeting().selectNextRecordingMode("meeting");
      expect(recorder().micEnabled).toBe(false);
    } finally {
      meeting().clearMeetingAndRestoreVoice();
      recorder().reset();
    }
  });

  it("requires both foreground focus and an active practice field at the shortcut", () => {
    const field = {} as Element;
    expect(isPracticeTarget(field, { activeElement: field, hasFocus: () => false })).toBe(false);
    expect(isPracticeTarget(field, { activeElement: null, hasFocus: () => true })).toBe(false);
    expect(isPracticeTarget(field, { activeElement: field, hasFocus: () => true })).toBe(true);
  });

  it("rechecks selection at activation, even if the button was enabled earlier", () => {
    const field = { selectionStart: 2, selectionEnd: 5, setRangeText: vi.fn() };
    expect(addAtCaret(field, "原稿")).toBe(false);
    expect(field.setRangeText).not.toHaveBeenCalled();
    field.selectionStart = field.selectionEnd;
    expect(addAtCaret(field, "原稿")).toBe(true);
    expect(field.setRangeText).toHaveBeenCalledExactlyOnceWith("原稿", 5, 5, "end");
  });
});

function practiceFixture() {
  const page = Object.assign(new EventTarget(), {
    visibilityState: "visible", hasFocus: (): boolean => true, defaultView: new EventTarget(),
  });
  const field = Object.assign(new EventTarget(), {
    ownerDocument: page, isConnected: true, checkVisibility: (): boolean => true,
    value: "ab", selectionStart: 1, selectionEnd: 1, setRangeText: vi.fn(),
  });
  Object.assign(page, { activeElement: field });
  return { page, field, ...watchPracticeField(field as unknown as HTMLTextAreaElement) };
}

describe("practice insertion during transcription", () => {
  it("uses the unchanged single caret, never a selection or active composition", () => {
    const { field, capture, dispose } = practiceFixture();
    field.selectionEnd = 2;
    expect(capture()).toBeUndefined();
    field.selectionEnd = 1;
    field.dispatchEvent(new Event("compositionstart"));
    expect(capture()).toBeUndefined();
    field.dispatchEvent(new Event("compositionend"));
    expect(capture()?.("原稿")).toBe(true);
    expect(field.setRangeText).toHaveBeenCalledExactlyOnceWith("原稿", 1, 1, "end");
    dispose();
  });

  it.each(["blur", "input", "compositionstart", "selectionchange", "visibilitychange", "window blur"])(
    "revokes after %s even if the field appears unchanged at delivery", (name) => {
      const { field, page, capture, dispose } = practiceFixture();
      const insert = capture();
      if (name === "window blur") page.defaultView.dispatchEvent(new Event("blur"));
      else if (name === "visibilitychange") page.dispatchEvent(new Event(name));
      else {
        if (name === "selectionchange") field.selectionStart = 0;
        field.dispatchEvent(new Event(name));
        field.selectionStart = 1;
        if (name === "compositionstart") field.dispatchEvent(new Event("compositionend"));
      }
      expect(insert?.("text")).toBe(false);
      expect(field.setRangeText).not.toHaveBeenCalled();
      dispose();
    },
  );

  it.each(["value", "caret", "selection", "unfocused", "hidden", "disconnected", "disposed"])(
    "rechecks the field on delivery (%s)", (change) => {
      const { field, page, capture, dispose } = practiceFixture();
      const insert = capture();
      if (change === "value") field.value = "cd";
      if (change === "caret") field.selectionStart = field.selectionEnd = 0;
      if (change === "selection") field.selectionEnd = 2;
      if (change === "unfocused") page.hasFocus = () => false;
      if (change === "hidden") field.checkVisibility = () => false;
      if (change === "disconnected") field.isConnected = false;
      if (change === "disposed") dispose();
      expect(insert?.("text")).toBe(false);
      expect(field.setRangeText).not.toHaveBeenCalled();
      dispose();
    },
  );
});
