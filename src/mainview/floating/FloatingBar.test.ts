import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { FloatingState } from "@shared/floating.js";
import { FloatingBar } from "./FloatingBar.js";

function render(state: Partial<FloatingState>) {
  return renderToStaticMarkup(createElement(FloatingBar, {
    state: {
      phase: "copy", mode: "dictation", revision: 1,
      elapsedMs: 0, level: 0, mic: true, system: false, ...state,
    },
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

it("warns about possible duplicate insertion without suggesting paste", () => {
  const html = render({ copyStatus: "copied", checkField: true });
  expect(html).toContain('role="status">Copied · Check field');
  expect(html).not.toMatch(/paste/i);
});

it.each([
  [undefined, "Copy from Library"],
  ["pending", "Copying…"],
  ["failed", "Copy failed · Library"],
] as const)("withholds paste advice while copy status is %s", (copyStatus, text) => {
  const html = render({ copyStatus });
  expect(html).toContain(text);
  expect(html).not.toMatch(/copied|paste/i);
});

it.each(["idle", "saving", "transcribing", "inserted", "paste-sent", "local-saved", "saved"] as const)(
  "renders nothing during %s", (phase) => {
    expect(render({ phase })).toBe("");
  },
);

it.each(["starting", "recording", "error", "copy", "retry"] as const)(
  "keeps %s draggable without controls", (phase) => {
    const html = render({ phase });
    expect(html).toContain("electrobun-webkit-app-region-drag");
    expect(html).not.toMatch(/button|data-action|data-icon|tabindex/i);
  },
);

it("shows a waveform and short clock while dictating", () => {
  const html = render({ phase: "recording", elapsedMs: 65_000 });
  expect(html).toContain('role="timer">01:05');
  expect(html).toContain('viewBox="0 0 52 26"');
  expect(html).toContain('class="fb-dot"');
  expect(html).toContain("Dictating · Microphone");
});

it("keeps the full clock and source detail without extra meeting labels", () => {
  const html = render({
    phase: "recording", mode: "meeting", mic: false, system: true,
    elapsedMs: 360_000_000,
  });
  expect(html).toContain('role="timer">100:00:00');
  expect(html).toContain('viewBox="0 0 28 26"');
  expect(html).toContain('title="Recording · System audio · 100:00:00"');
  expect(html).not.toMatch(/>Meeting|mark|data-icon/i);
});

it.each(["mic-gap", "mic-resumed"] as const)("warns about partial dictation after %s", (audioIssue) => {
  const html = render({ phase: "recording", audioIssue });
  expect(html).toContain('role="alert"');
  expect(html).toContain("Partial audio · No paste");
  expect(html).toContain("No automatic insertion.");
});

it("retains saved audio warnings", () => {
  const html = render({ phase: "saved", mode: "meeting", audioIssue: "system-limit" });
  expect(html).toContain("System size limit");
  expect(html).toContain("Open recorder for details");
  expect(html).not.toContain("button");
});

it("guides recovery without controls", () => {
  expect(render({ phase: "error" })).toContain("Check Library");
  expect(render({ phase: "retry" })).toContain("Press shortcut again");
  expect(render({ phase: "error", audioIssue: "mic-disabled" })).toContain("Turn on mic");
});
