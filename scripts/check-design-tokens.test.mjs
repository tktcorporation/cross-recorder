import assert from "node:assert/strict";
import { test } from "node:test";
import { findHardcodedColors } from "./check-design-tokens.mjs";

const values = (source, isCss = false) => findHardcodedColors(source, isCss).map(({ value }) => value);

test("reports literal colors and palette classes", () => {
  assert.deepEqual(values('const a = "#ff705b"; // note\nctx.fillStyle = "rgb(0 0 0 / 20%)";'), ["#ff705b", "rgb(0"]);
  assert.deepEqual(values('<p className="text-amber-300 hover:bg-white border-red-500/40" />'),
    ["text-amber-300", "bg-white", "border-red-500"]);
  assert.deepEqual(values("a { color: #fff; box-shadow: 0 0 2px #0002; background: hsl(220 5% 12%); }", true),
    ["#fff", "#0002", "hsl(2"]);
});

test("reports side utilities, named colors, primitives and code after a string holding a comment opener", () => {
  assert.deepEqual(values('<p className="border-t-red-500 drop-shadow-black" /><path fill="white" />'),
    ['fill="white', "border-t-red-500", "drop-shadow-black"]);
  assert.deepEqual(values("a { color: white; background: color(display-p3 1 0 0); }", true), ["color(d", "color: white"]);
  assert.deepEqual(values('<p className="bg-[var(--primitive-white)]" />'), ["--primitive-white"]);
  assert.deepEqual(values('<input accept="audio/*" /><p className="text-red-500">{/* x */}</p>'), ["text-red-500"]);
});

test("accepts tokens, masks, comments and anchors", () => {
  assert.deepEqual(values('<a href="#add">&#160;</a><rect fill="url(#fade)" stroke="currentColor" />'), []);
  assert.deepEqual(values('<p className="text-warning bg-switch-thumb" aria-controls="recorder" />'), []);
  assert.deepEqual(values("const a = `hsl(${played})`; // was #fff"), []);
  assert.deepEqual(values("a { color: hsl(var(--foreground) / 0.5); /* #fff */ }", true), []);
  assert.deepEqual(values("a { mask-image: linear-gradient(black, rgb(0 0 0 / 0.66), transparent); }", true), []);
});

test("keeps line numbers after blanked blocks", () => {
  const [found] = findHardcodedColors("/* a\nb */\na { color: #000; }", true);
  assert.equal(found.line, 3);
});
