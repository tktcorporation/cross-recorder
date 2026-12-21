import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { FloatingState } from "@shared/floating.js";
import { FloatingBar } from "./FloatingBar.js";

function render(state: Partial<FloatingState>) {
  return renderToStaticMarkup(createElement(FloatingBar, {
    state: {
      phase: "copy", mode: "dictation", revision: 1,
      elapsedMs: 0, level: 0, noteCount: 0, canStart: false, mic: true, system: false, ...state,
    },
    onAction: vi.fn(),
  }));
}

afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  ["MacIntel", "⌘V", "Command"],
  ["Win32", "Ctrl+V", "Control"],
  ["Linux x86_64", "Ctrl+V", "Control"],
])("shows and announces the paste shortcut after a confirmed copy on %s", (platform, keys, modifier) => {
  vi.stubGlobal("navigator", { platform });
  const html = render({ copyStatus: "copied" });
  expect(html).toContain('role="status">Copied');
  expect(html).toContain(`aria-hidden="true"> · Paste ${keys}`);
  expect(html).toContain(`Press ${modifier} and V to paste`);
  expect(html).not.toContain("Copy text");
});

it("shows a sent paste without prompting for another paste", () => {
  const html = render({ phase: "paste-sent" });
  expect(html).toContain('role="status" class="fb-sr">Paste sent</span>');
  expect(html).not.toMatch(/inserted|copy text|⌘V|check field|role="alert"/i);
});

it("warns about possible duplicate insertion without suggesting paste", () => {
  const html = render({ copyStatus: "copied", checkField: true });
  expect(html).toContain('role="status">Copied · check field');
  expect(html).not.toMatch(/paste/i);
});

it.each([undefined, "pending", "failed"] as const)("withholds paste advice while copy status is %s", (status) => {
  const html = render({ copyStatus: status });
  expect(html).toContain("Copy text");
  expect(html).not.toMatch(/copied|paste/i);
});

it.each([
  ["starting", "Connecting…"],
  ["saving", "Saving…"],
  ["transcribing", "Transcribing…"],
  ["inserted", "Inserted"],
  ["paste-sent", "Paste sent"],
  ["saved", "Saved"],
  ["local-saved", "Audio saved"],
] as const)("shows a distinct icon with a tooltip and announces %s", (phase, label) => {
  const html = render({ phase });
  expect(html).toContain(`data-icon="${phase}"`);
  expect(html).toContain(`title="${label}"`);
  expect(html).toContain(`role="status" class="fb-sr">${label}</span>`);
});

it("keeps the full clock, source and exact accessible note count in a long meeting", () => {
  const html = render({
    phase: "recording", mode: "meeting", noteCount: 124, mic: false, system: true,
    elapsedMs: 360_000_000,
  });
  expect(html).toContain('role="timer">100:00:00');
  expect(html).toContain('data-icon="meeting"');
  expect(html).toContain('data-icon="system"');
  expect(html).toContain('Meeting · System only');
  expect(html).toContain('aria-hidden="true">99+');
  expect(html).toContain("124 meeting notes");
  expect(html).toContain('data-action="mark"');
});

it("keeps the mark button without a visible zero", () => {
  const html = render({ phase: "recording", mode: "meeting", system: true });
  expect(html).toContain('data-action="mark"');
  expect(html).not.toContain('aria-hidden="true">0<');
});

it.each(["mic-gap", "mic-resumed"] as const)("warns about partial dictation after %s", (audioIssue) => {
  const html = render({ phase: "recording", audioIssue });
  expect(html).toContain('role="alert"');
  expect(html).toContain("No paste");
  expect(html).toContain("No automatic insertion.");
  expect(html).toContain("Stop and save partial audio");
  expect(html).not.toContain("Stop and transcribe");
});

it("keeps the recording warning alongside the minutes action", () => {
  const html = render({ phase: "saved", mode: "meeting", audioIssue: "system-limit" });
  expect(html).toContain("System size limit");
  expect(html).toContain('data-action="minutes"');
  expect(html).toContain('data-action="expand"');
});
