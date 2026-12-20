import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DictationResult } from "@shared/types.js";
import { DictationFeedback } from "./DictationFeedback.js";

const state = vi.hoisted(() => ({ result: null as DictationResult | null, dismiss: vi.fn() }));
vi.mock("../../stores/dictationStore.js", () => ({
  useDictationStore: (select: (value: typeof state) => unknown) => select(state),
}));
vi.mock("../../rpc.js", () => ({ rpc: { request: {} } }));

function render(status: DictationResult["status"], reason?: string, library = true, copiedToClipboard?: boolean) {
  state.result = {
    recordingId: "clip", token: "private-target", status, reason, copiedToClipboard,
    text: status === "error" ? "" : "明日の予定を確認。", raw: "あしたの予定を確認",
  };
  return renderToStaticMarkup(createElement(DictationFeedback, {
    library, onOpenRecording: vi.fn(), onSettings: vi.fn(),
  }));
}

describe("Library dictation recovery", () => {
  it("keeps successful insertions in the recorder without duplicating history", () => {
    expect(render("inserted")).toBe("");
    expect(render("inserted", undefined, false)).toContain("Text inserted");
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
    ["focus-unavailable", "macOS couldn’t identify the active app or field."],
    ["focus-access", "Couldn’t enable accessibility in the active app."],
    ["unsupported-focus", "macOS didn’t report an active input field."],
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
});
