import { describe, expect, it, vi } from "vitest";
import { useMeetingStore } from "../../stores/meetingStore.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { addAtCaret, enableVoiceMicForPractice, isPracticeTarget } from "./DictationTest.js";

describe("practice field", () => {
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
