import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { SAVED_DICTATION_MESSAGE, shouldShowFloatingBar, usesCaptureMeter, type FloatingState } from "@shared/floating.js";
import { formatClock } from "../lib/format.js";
import { paintLiveBar, readFloatingColors } from "./paintLiveBar.js";
import { CaptureWave } from "./captureWave.js";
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

function LiveBar({ state, clock }: { state: FloatingState; clock: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const history = useRef(Array<number>(7).fill(0));
  const motion = useRef<MediaQueryList | null>(null);
  const wave = useRef(new CaptureWave());
  const frame = useRef<number | null>(null);
  const repaint = useEffectEvent(() => {
    const reducedMotion = Boolean(motion.current?.matches);
    if (usesCaptureMeter(state.mode)) {
      const active = wave.current.advance(performance.now(), history.current);
      if (document.hidden || reducedMotion || !active) {
        if (frame.current !== null) cancelAnimationFrame(frame.current);
        frame.current = null;
      } else if (frame.current === null) {
        frame.current = requestAnimationFrame(() => {
          frame.current = null;
          repaint();
        });
      }
      if (document.hidden) return;
    }
    const ctx = canvas.current?.getContext("2d");
    if (ctx) {
      paintLiveBar(ctx, window.devicePixelRatio, state.mode, clock, history.current, reducedMotion,
        readFloatingColors(ctx.canvas));
    }
  });

  useLayoutEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    motion.current = query;
    query.addEventListener("change", repaint);
    window.addEventListener("resize", repaint);
    document.addEventListener("visibilitychange", repaint);
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      query.removeEventListener("change", repaint);
      window.removeEventListener("resize", repaint);
      document.removeEventListener("visibilitychange", repaint);
    };
  }, []);

  // Animation frames interpolate between incoming level samples.
  useLayoutEffect(() => {
    const { level } = state;
    const amplitude = Number.isFinite(level) ? Math.sqrt(Math.min(1, Math.max(0, level))) : 0;
    if (usesCaptureMeter(state.mode)) {
      wave.current.push(performance.now(), amplitude);
    } else {
      history.current.pop();
      history.current.unshift(amplitude);
    }
    repaint();
  }, [state]);

  return <canvas ref={canvas} aria-hidden="true" />;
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
  const timer = clock.startsWith("00:") ? clock.slice(3) : clock;
  const input = [state.mic && "Microphone", state.system && "System audio"].filter(Boolean).join(" + ");
  const issue = audioIssue && issueLabels[audioIssue];
  const partial = live && mode === "dictation" && (audioIssue === "mic-gap" || audioIssue === "mic-resumed");
  const warning = issue || phase === "error" || state.copyStatus === "failed";
  const processing = !warning && mode === "dictation" && (
    phase === "saving" || phase === "transcribing" || (phase === "copy" && state.copyStatus === "pending")
  );
  const status = partial ? "Partial audio · No paste"
    : issue ? issue
    : phase === "error" ? "Error · Check Library"
    : phase === "retry" ? (state.retryKey === "Fn" ? "Hold longer" : "Press shortcut again")
    : phase === "saving" ? "Saving…"
    : phase === "transcribing" ? "Transcribing…"
    : phase === "library-saved" ? SAVED_DICTATION_MESSAGE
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
        aria-label="Floating recorder" data-live={live && !issue || undefined}
        title={processing ? undefined : detail}>
        <span role={warning ? "alert" : "status"}
          className={warning ? "fb-warning" : live || processing ? "fb-sr" : phase === "library-saved" ? "fb-saved" : undefined}>
          {status}
          {live && input && <span className="fb-sr"> · {input}</span>}
        </span>
        {processing && (
          <svg className="fb-progress" viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="10" r="8" opacity="0.22" />
            <circle cx="10" cy="10" r="8" strokeDasharray="19 32" strokeLinecap="round" />
          </svg>
        )}
        {live && !issue && <LiveBar key={usesCaptureMeter(mode) ? "capture" : "recorder"} state={state} clock={timer} />}
        {live && <span className="fb-sr" role="timer">{timer}</span>}
      </div>
    </div>
  );
}
