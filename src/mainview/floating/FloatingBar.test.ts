import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { FloatingState } from "@shared/floating.js";
import { FloatingBar } from "./FloatingBar.js";

function render(copyStatus: FloatingState["copyStatus"], checkField = false, phase: FloatingState["phase"] = "copy") {
  return renderToStaticMarkup(createElement(FloatingBar, {
    state: {
      phase, mode: "dictation", copyStatus, checkField, revision: 1,
      elapsedMs: 0, level: 0, noteCount: 0, canStart: false, mic: true, system: false,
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
  const html = render("copied");
  expect(html).toContain('role="status">Copied');
  expect(html).toContain(`aria-hidden="true"> · Paste ${keys}`);
  expect(html).toContain(`Press ${modifier} and V to paste`);
  expect(html).not.toContain("Copy text");
});

it("shows a sent paste without prompting for another paste", () => {
  const html = render(undefined, false, "paste-sent");
  expect(html).toContain('role="status">Paste sent</span>');
  expect(html).not.toMatch(/inserted|copy text|⌘V|check field|role="alert"/i);
});

it("warns about possible duplicate insertion without suggesting paste", () => {
  const html = render("copied", true);
  expect(html).toContain('role="status">Copied · check field');
  expect(html).not.toMatch(/paste/i);
});

it.each([undefined, "pending", "failed"] as const)("withholds paste advice while copy status is %s", (status) => {
  const html = render(status);
  expect(html).toContain("Copy text");
  expect(html).not.toMatch(/copied|paste/i);
});
