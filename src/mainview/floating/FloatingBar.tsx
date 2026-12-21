import { useLayoutEffect, useRef } from "react";
import { shouldShowFloatingBar, type FloatingState } from "@shared/floating.js";
import { formatClock } from "../lib/format.js";
import "./FloatingBar.css";

const issueLabels = {
  "no-input": "Choose input",
  "mic-disabled": "Turn on mic",
  "share-required": "Open app to share",
  "mic-stopped": "Mic stopped",
  "system-stopped": "System stopped",
  "mic-limit": "Mic size limit",
  "system-limit": "System size limit",
  "both-limit": "File size limits",
  "interrupted": "Check recording",
  "mic-gap": "No mic audio",
  "mic-resumed": "Mic resumed",
  "system-gap": "No system signal",
} satisfies Record<NonNullable<FloatingState["audioIssue"]>, string>;

function Meter({ state, compact }: { state: FloatingState; compact: boolean }) {
  const path = useRef<SVGPathElement>(null);
  const history = useRef(Array<number>(7).fill(0));

  // Each snapshot is a sample, even if the level is steady or the clock is throttled.
  // Update a single path before paint, without scheduling a second React render.
  useLayoutEffect(() => {
    if (!path.current) return;
    const { level } = state;
    const samples = history.current;
    samples.pop();
    samples.unshift(Number.isFinite(level) ? Math.sqrt(Math.min(1, Math.max(0, level))) : 0);
    let d = "";
    const center = compact ? 3 : 6;
    for (let index = 0; index <= center * 2; index++) {
      // Show attacks at the center and taper recent levels toward both edges.
      const age = Math.abs(index - center);
      const amplitude = (samples[age] ?? 0) * (10 - 6 * age / center);
      d += `M${index * 4 + 2} ${13 - amplitude}v${amplitude * 2 + 0.1}`;
    }
    path.current.setAttribute("d", d);
  }, [state, compact]);

  return (
    <svg className="fb-wave" width={compact ? 28 : 52} viewBox={compact ? "0 0 28 26" : "0 0 52 26"} preserveAspectRatio="none" aria-hidden="true">
      <path vectorEffect="non-scaling-stroke" ref={path} />
    </svg>
  );
}

function copyNotice({ copyStatus, checkField }: FloatingState) {
  if (copyStatus === "pending") return "Copying…";
  if (copyStatus === "failed") return "Copy failed · Library";
  if (copyStatus !== "copied") return checkField ? "Check field first" : "Copy from Library";
  if (checkField) return "Copied · Check field";
  const mac = navigator.platform.startsWith("Mac");
  return (
    <>
      Copied
      <span aria-hidden="true"> · Paste {mac ? "⌘V" : "Ctrl+V"}</span>
      <span className="fb-sr">. Press {mac ? "Command" : "Control"} and V to paste.</span>
    </>
  );
}

export function FloatingBar({ state }: { state: FloatingState }) {
  const { phase, mode, elapsedMs, audioIssue } = state;
  const live = phase === "recording";
  if (!shouldShowFloatingBar(state)) return null;

  const clock = formatClock(elapsedMs);
  const longClock = !clock.startsWith("00:");
  const input = [state.mic && "Microphone", state.system && "System audio"].filter(Boolean).join(" + ");
  const issue = audioIssue && issueLabels[audioIssue];
  const partial = live && mode === "dictation" && (audioIssue === "mic-gap" || audioIssue === "mic-resumed");
  const warning = issue || phase === "error" || state.copyStatus === "failed";
  const status = partial ? "Partial audio · No paste"
    : issue ? issue
    : phase === "error" ? "Error · Check Library"
    : phase === "retry" ? "Press shortcut again"
    : phase === "copy" ? copyNotice(state)
    : phase === "starting" ? "Connecting…"
    : mode === "dictation" ? "Dictating" : "Recording";
  const summary = partial ? `${issue}. Partial audio only. No automatic insertion.`
    : typeof status === "string" ? status : "Copied to clipboard";
  const detail = [
    summary,
    live && input, (live || phase === "saved") && clock,
    issue && "Open recorder for details.",
  ].filter(Boolean).join(" · ");

  return (
    <div className="fb-frame">
      <div className="fb-pill electrobun-webkit-app-region-drag" role="group"
        aria-label="Floating recorder" data-phase={phase} data-mode={mode}
        title={detail}>
        <span role={warning ? "alert" : "status"}
          className={live && !issue ? "fb-sr" : warning ? "fb-warning" : undefined}>
          {status}
          {live && input && <span className="fb-sr"> · {input}</span>}
        </span>
        {live && !issue && (
          <>
            <span className="fb-dot" aria-hidden="true" />
            <Meter state={state} compact={longClock} />
          </>
        )}
        {live && (
          <span className={issue ? "fb-sr" : "fb-clock"} role="timer">
            {longClock ? clock : clock.slice(3)}
          </span>
        )}
      </div>
    </div>
  );
}
