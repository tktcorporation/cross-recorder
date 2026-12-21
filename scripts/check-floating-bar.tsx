import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { FloatingBar } from "../src/mainview/floating/FloatingBar.js";

const container = document.getElementById("root");
if (!container) throw new Error("Missing floating recorder container");
const root = createRoot(container);

function renderSample(seconds: number, level: number) {
  // Commit even while the panel is hidden, when animation frames can be suspended.
  flushSync(() => root.render(<FloatingBar state={{
    phase: "recording", mode: "dictation", mic: true, system: false,
    revision: seconds, elapsedMs: seconds * 1000, level,
  }} />));
}

Object.assign(window, { renderSample });
renderSample(5, 0);
