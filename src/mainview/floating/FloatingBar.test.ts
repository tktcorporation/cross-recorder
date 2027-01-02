import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { FloatingState } from "@shared/floating.js";
import { paintLiveBar } from "./paintLiveBar.js";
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

it.each([
  ["saving", undefined, "Saving…"],
  ["transcribing", undefined, "Transcribing…"],
  ["copy", "pending", "Copying…"],
] as const)("shows only a ring and announces %s during dictation", (phase, copyStatus, label) => {
  const html = render({ phase, copyStatus });
  expect(html).toContain(`role="status" class="fb-sr">${label}</span>`);
  expect(html).toContain('class="fb-progress"');
  expect(html).not.toMatch(/canvas|timer|title=|button|tabindex/i);
});

it.each(["recorder", "meeting"] as const)("hides during %s processing", (mode) => {
  expect(render({ mode, phase: "saving" })).toBe("");
  expect(render({ mode, phase: "transcribing" })).toBe("");
});

it.each(["idle", "inserted", "paste-sent", "local-saved", "saved"] as const)(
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
  expect(html).toContain('<canvas aria-hidden="true"');
  expect(html).toContain("Dictating · Microphone");
});

it("keeps the full clock and source detail without extra meeting labels", () => {
  const html = render({
    phase: "recording", mode: "meeting", mic: false, system: true,
    elapsedMs: 360_000_000,
  });
  expect(html).toContain('role="timer">100:00:00');
  expect(html).toContain('<canvas aria-hidden="true"');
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

it("遅れて保存した結果をエラーや貼り付け成功と区別して表示する", () => {
  const html = render({ phase: "library-saved" });
  expect(html).toContain('role="status"');
  expect(html).toContain("Saved in Library. Nothing was pasted.");
  expect(html).not.toMatch(/alert|error|fb-progress|Copied|Paste sent|button|tabindex/i);
});

const colors = {
  surface: "surface", surfaceEnd: "surface-end", rim: ["rim", "rim-middle", "rim-end"] as const, shadow: "shadow",
  text: "text", recording: "recording", meeting: "meeting",
};

function drawingContext() {
  return {
    canvas: { width: 0, height: 0 },
    setTransform: vi.fn(), clearRect: vi.fn(), roundRect: vi.fn(),
    save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(),
    fill: vi.fn(), stroke: vi.fn(), arc: vi.fn(),
    moveTo: vi.fn(), lineTo: vi.fn(), fillText: vi.fn(),
    createLinearGradient: vi.fn(() => {
      const stops: string[] = [];
      return { stops, addColorStop: (_offset: number, color: string) => { stops.push(color); } };
    }),
  };
}

it.each([1, 2])("redraws the complete live surface on consecutive samples at %ix", (dpr) => {
  const ctx = drawingContext();
  const context = ctx as unknown as CanvasRenderingContext2D;
  paintLiveBar(context, dpr, "dictation", "00:16", [0], false, colors);
  paintLiveBar(context, dpr, "dictation", "00:16", [1], false, colors);

  expect(ctx.canvas).toEqual({ width: 176 * dpr, height: 54 * dpr });
  expect(ctx.setTransform).toHaveBeenLastCalledWith(dpr, 0, 0, dpr, 0, 0);
  expect(ctx.clearRect.mock.calls).toEqual([[0, 0, 176, 54], [0, 0, 176, 54]]);
  expect(ctx.roundRect).toHaveBeenCalledTimes(2);
  expect(ctx.roundRect).toHaveBeenLastCalledWith(10.5, 10.5, 155, 33, 16.5);
  expect(ctx.fill).toHaveBeenCalledTimes(4);
  expect(ctx.stroke).toHaveBeenCalledTimes(4);
  expect(ctx.arc).toHaveBeenCalledTimes(2);
  expect(ctx.moveTo).toHaveBeenCalledTimes(26);
  expect(ctx.moveTo.mock.calls[6]?.[1]).toBe(27);
  expect(ctx.moveTo.mock.calls[19]?.[1]).toBe(17);
  expect(ctx.fillText.mock.calls.map(([clock]) => clock)).toEqual(["00:16", "00:16"]);
});

it.each([["meeting", ["recording", "meeting"]], ["dictation", ["recording"]]] as const)("marks the %s bar with its own shape and colors", (mode, strokes) => {
  const ctx = drawingContext();
  const painted: unknown[] = [];
  ctx.stroke.mockImplementation(() => painted.push((ctx as unknown as { strokeStyle: unknown }).strokeStyle));
  paintLiveBar(ctx as unknown as CanvasRenderingContext2D, 1, mode, "00:16", [1], false, colors);
  // A meeting adds a ring stroke before the waveform; dictation fills its dot instead.
  expect(painted).toEqual([expect.objectContaining({ stops: [...colors.rim] }), ...strokes.map((name) => colors[name])]);
});

it.each(["meeting", "dictation"] as const)("keeps the dot and clock when reduced motion hides the compact %s waveform", (mode) => {
  const ctx = drawingContext();
  const context = ctx as unknown as CanvasRenderingContext2D;
  paintLiveBar(context, 2, mode, "100:00:00", [1], false, colors);
  expect(ctx.moveTo).toHaveBeenCalledTimes(7);
  paintLiveBar(context, 2, mode, "100:00:01", [1], true, colors);
  expect(ctx.moveTo).toHaveBeenCalledTimes(7);
  expect(ctx.arc).toHaveBeenCalledTimes(2);
  expect(ctx.fillText.mock.calls.at(-1)?.[0]).toBe("100:00:01");
});
