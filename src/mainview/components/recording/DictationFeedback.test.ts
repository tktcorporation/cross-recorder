import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DictationResult } from "@shared/types.js";
import { useDictationStore } from "../../stores/dictationStore.js";
import { DictationFeedback } from "./DictationFeedback.js";

// Server rendering reads Zustand’s initial snapshot. Select the live store as the client does.
vi.mock("../../stores/dictationStore.js", async (original) => {
  const module = await original<typeof import("../../stores/dictationStore.js")>();
  const store = module.useDictationStore;
  return {
    ...module,
    useDictationStore: Object.assign(
      (select: (state: ReturnType<typeof store.getState>) => unknown) => select(store.getState()),
      store,
    ),
  };
});
vi.mock("../../rpc.js", () => ({ rpc: { request: {} } }));

function render(status: DictationResult["status"], reason?: string, library = true, copiedToClipboard?: boolean) {
  useDictationStore.setState({ manualCopy: null, result: {
    recordingId: "clip", token: "private-target", status, reason, copiedToClipboard,
    text: status === "error" ? "" : "明日の予定を確認。", raw: "あしたの予定を確認",
  } });
  return renderCurrent(library);
}

function renderCurrent(library: boolean) {
  return renderToStaticMarkup(createElement(DictationFeedback, {
    library, onOpenRecording: vi.fn(), onSettings: vi.fn(),
  }));
}

describe("Library dictation recovery", () => {
  it("keeps successful insertions in the recorder without duplicating history", () => {
    expect(render("inserted")).toBe("");
    const output = render("inserted", undefined, false);
    expect(output).toContain('title="Text inserted"');
    expect(output).toContain('class="sr-only" role="status">Text inserted</span>');
    expect(output).toContain('aria-label="Copy text"');
    expect(output).not.toContain(">Copy text</button>");
    expect(output).toContain("明日の予定を確認。");
  });

  it("reports a sent paste without claiming insertion or requesting a second paste", () => {
    const output = render("paste-sent", undefined, false);
    expect(output).toContain('role="status">Paste sent</span>');
    expect(output).not.toMatch(/inserted|check field|paste again|role="alert"/i);
    expect(render("paste-sent")).toBe("");
  });

  it.each(["pasteboard-changed", "pasteboard-unavailable"])("offers an explicit copy on %s", (reason) => {
    const output = render("copy", reason);
    expect(output).toContain("Not inserted");
    expect(output).toContain("clipboard");
    expect(output).toContain("Copy all");
    expect(output).not.toMatch(/Copied|Copy failed|Paste sent/);
  });

  it.each(["timeout", "failed"])("warns about possible duplication after %s", (reason) => {
    const output = render("copy", reason);
    expect(output).toContain("Check field");
    expect(output).not.toContain("Not inserted");
    expect(output).toContain("before pasting");
    expect(output).toContain("Copy all");
    expect(output).toContain("明日の予定を確認。");
    expect(output).not.toContain("あしたの予定を確認");
    expect(output).not.toContain("private-target");
    expect(output).not.toContain("autofocus");
  });

  it.each([
    ["focus-busy", "The active app didn’t respond in time."],
    ["focus-window-busy", "Timed out identifying the active window."],
    ["focus-app-busy", "The app didn’t report the active field in time."],
    ["focus-unavailable", "macOS couldn’t identify the active app or field."],
    ["focus-access", "Couldn’t enable accessibility in the active app."],
    ["unsupported-focus", "macOS didn’t report an active input field."],
    ["unsupported-protected", "Text is not inserted into protected fields."],
    ["protection-unknown", "Couldn’t verify whether this field is protected."],
    ["bind-timeout", "Timed out checking the active text field."],
    ["bind-failed", "Couldn’t verify the active text field."],
  ])("reports %s before insertion without a duplicate warning", (reason, message) => {
    const output = render("copy", reason, true, true);
    expect(output).toContain('role="status">Copied<');
    expect(output).not.toContain("Permissions");
    expect(output).not.toContain("Not inserted");
    expect(output).toContain(message);
    expect(output).toContain("Copy all");
    expect(output).not.toContain("Check field");
    expect(output).not.toContain("before pasting");
  });

  it.each([[true, "Copy all"], [false, "Copy text"]] as const)(
    "shows one copy confirmation and compact, named actions (library=%s)",
    (library, label) => {
      const output = render("copy", "focus-busy", library, true);
      expect(output.match(/Copied/g)).toHaveLength(1);
      expect(output).not.toContain("your clipboard");
      for (const action of [label, "Dismiss"]) {
        expect(output).toContain(`aria-label="${action}"`);
        expect(output).toContain(`title="${action}"`);
        expect(output).not.toContain(`>${action}<`);
      }
    },
  );

  it.each([
    ["timeout", "Check before pasting."],
    ["failed", "Check before pasting."],
    ["unsafe-text", "Review the text before pasting."],
    ["permission", "Permissions"],
  ])("keeps %s guidance after copying", (reason, warning) => {
    const output = render("copy", reason, true, true);
    expect(output).toContain("Copied");
    expect(output).toContain(warning);
  });

  it("shares the latest manual copy outcome between Library and Recorder", async () => {
    expect(render("copy", "timeout", true, false)).toContain("Copy failed");
    const { result, copyResult } = useDictationStore.getState();
    if (result?.status !== "copy") throw new Error("Missing copy feedback");
    const request = { copyDictationText: vi.fn(async () => ({ success: true })) };
    await copyResult(result, request);
    expect(useDictationStore.getState().result).toBe(result);
    for (const library of [false, true]) {
      const output = renderCurrent(library);
      expect(output).toContain("Copied");
      expect(output).not.toContain("Copy failed");
      expect(output).toContain("Check before pasting.");
    }
    request.copyDictationText.mockRejectedValueOnce(new Error("Refused"));
    await copyResult(result, request);
    expect(renderCurrent(true)).toContain("Copy failed");
    expect(renderCurrent(false)).not.toContain("Copied");
  });

  it("ignores a late success after the result is dismissed and replaced", async () => {
    render("copy", "timeout", true, false);
    const { result, copyResult, dismiss } = useDictationStore.getState();
    if (result?.status !== "copy") throw new Error("Missing copy feedback");
    const request = { copyDictationText: vi.fn(async () => ({ success: true })) };
    const pending = copyResult(result, request);
    void copyResult(result, request);
    expect(request.copyDictationText).toHaveBeenCalledOnce();
    expect(renderCurrent(false)).toContain("Copying…");
    dismiss();
    useDictationStore.setState({ result: { ...result, text: "New result" } });
    await pending;
    expect(renderCurrent(false)).toContain("Copy failed");
    expect(renderCurrent(true)).not.toContain("Copied");
  });

  it("keeps the text available when automatic copy also fails", () => {
    const output = render("copy", "focus-access", true, false);
    expect(output).toContain("Copy failed");
    expect(output).not.toContain("Copied");
    expect(output).toContain(">Copy all</button>");
    expect(output).toContain("明日の予定を確認。");
  });

  it.each([undefined, "expired", "unsupported-caret"])(
    "avoids paste instructions after clipboard failure (%s)",
    (reason) => {
      const output = render("copy", reason, true, false);
      expect(output).toContain("Copy failed");
      expect(output).not.toMatch(/paste/i);
    },
  );

  it("offers permission help only when needed", () => {
    expect(render("copy", "permission")).toContain("Permissions");
    const output = render("copy", "focus-changed");
    expect(output).toContain("Not inserted");
    expect(output).toContain("The field or cursor changed.");
    expect(output).not.toContain("Permissions");
  });

  it("offers the saved recording for recognition failure, distinct from an insertion timeout", () => {
    const output = render("error", "timeout");
    expect(output).toContain("Transcription timed out");
    expect(output).toContain("Open recording");
    expect(output).not.toContain("Copy all");
    expect(output).not.toContain("Check field");
  });

  it.each([false, true])("points to the partial recording without suggesting paste or setup (library=%s)", (library) => {
    const output = render("error", "incomplete", library);
    expect(output).toContain('role="status">Partial transcript saved in Library. Nothing was pasted.');
    expect(output).toContain("Open recording");
    expect(output).not.toMatch(/Dictation failed|incomplete|Check settings|Paste sent|Text inserted|Copy|Original transcript/);
  });

  it.each([false, true])("遅れて保存された録音はコピーや貼り付けを促さず開ける（Library=%s）", library => {
    useDictationStore.setState({ manualCopy: null, result: {
      recordingId: "clip", token: "private-target", status: "library-saved", text: "",
    } });
    const output = renderCurrent(library);
    expect(output).toContain('role="status">Saved in Library. Nothing was pasted.');
    expect(output).toContain("Open recording");
    expect(output).toContain("Dismiss");
    expect(output).not.toMatch(/failed|timed out|Check settings|Paste sent|Text inserted|Copy|private-target|role="alert"/);
  });
});
