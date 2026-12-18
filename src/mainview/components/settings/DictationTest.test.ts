import { describe, expect, it, vi } from "vitest";
import { addAtCaret, isPracticeTarget } from "./DictationTest.js";

describe("practice field", () => {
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
