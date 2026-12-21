import { useLayoutEffect, useRef } from "react";
import type { FloatingAction, FloatingState } from "@shared/floating.js";
import { formatClock } from "../lib/format.js";
import "./FloatingBar.css";

const symbols = {
  dictation: <><rect x="8.5" y="2" width="7" height="13" rx="3.5" /><path d="M5 11a7 7 0 0 0 14 0M12 18v4" /></>,
  meeting: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 19.5v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1M16 5a3.3 3.3 0 0 1 0 6.4m2 2.4a5 5 0 0 1 3.5 4.7v1" /></>,
  mark: <path d="M6 20V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v15l-6-4-6 4ZM9.5 9H14.5M12 6.5v5" />,
  expand: <path d="M14 4h6v6m0-6-6.5 6.5M10 20H4v-6m0 6 6.5-6.5" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  minutes: <><rect x="7" y="6" width="13" height="15" rx="2.5" /><path d="M15 3H6a2.5 2.5 0 0 0-2.5 2.5V16m7.5-5h5m-5 4h4" /></>,
  "paste-sent": <path d="M22 2 15 22 11 13 2 9zM11 13 22 2" />,
  saved: <path d="m4 12 5 5L20 6" />,
  copy: <path d="M9 5H6.5A1.5 1.5 0 0 0 5 6.5v13A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-13A1.5 1.5 0 0 0 17.5 5H15M9 3h6v4H9zm0 9h6m-6 4h4" />,
  error: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5m0 4v-.1" /></>,
  retry: <path d="M4 4v6h6M4 10a8.3 8.3 0 1 1 1 7" />,
  system: <path d="M3 4h18v13H3zM12 17v4m-4 0h8" />,
  starting: <path d="M12 3a9 9 0 1 1-9 9" />,
  saving: <path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5" />,
  inserted: <path d="M4 3h6M7 3v18m-3 0h6m1-9 3 3 7-7" />,
  "local-saved": <path d="M3 10v4m4-9v14m4-12v10m4-7v3m-1 5 2 2 5-6" />,
  transcribing: <path d="M8 5h12M4 10h16M4 15h11M4 20h7" />,
};

function icon(name: keyof typeof symbols) {
  return (
    <svg data-icon={name} width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"
      fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {symbols[name]}
    </svg>
  );
}

const issueLabels = {
  "no-input": "Choose input",
  "mic-disabled": "Turn on mic",
  "share-required": "Open recorder to share",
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

function CopiedStatus() {
  const mac = navigator.platform.startsWith("Mac");
  return (
    <>
      Copied
      <span aria-hidden="true"> · Paste {mac ? "⌘V" : "Ctrl+V"}</span>
      <span className="fb-sr">. Press {mac ? "Command" : "Control"} and V to paste.</span>
    </>
  );
}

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
    <svg className="fb-wave" viewBox={compact ? "0 0 28 26" : "0 0 52 26"} preserveAspectRatio="none" aria-hidden="true">
      <path vectorEffect="non-scaling-stroke" ref={path} />
    </svg>
  );
}

type Props = {
  state: FloatingState;
  onAction: (action: FloatingAction) => void;
};

export function FloatingBar({ state, onAction }: Props) {
  const { phase, mode, elapsedMs, noteCount } = state;
  const idle = phase === "idle";
  const live = phase === "recording";
  const meeting = mode === "meeting";
  const startMeetingLabel = live && mode === "dictation" ? "Save voice recording and start meeting" : "Meeting mode";
  const finished = phase === "local-saved" || phase === "retry" ||
    phase === "inserted" || phase === "paste-sent" ||
    phase === "saved" || phase === "error" || phase === "copy";
  const startLabel = state.needsPicker ? "Open recorder to share system audio" : "Start recording";
  const clock = formatClock(elapsedMs);
  const longClock = !clock.startsWith("00:");
  const copied = state.copyStatus === "copied";
  const issue = state.audioIssue && issueLabels[state.audioIssue];
  const singleSource = state.mic === state.system ? null : state.mic ? "Mic only" : "System only";
  const meetingLabel = singleSource ? `Meeting · ${singleSource}` : "Meeting";
  const partialDictation = mode === "dictation" &&
    (state.audioIssue === "mic-gap" || state.audioIssue === "mic-resumed");
  const stopLabel = phase === "starting" ? "Cancel connection"
    : partialDictation ? "Stop and save partial audio"
    : mode === "dictation" ? "Stop and transcribe" : "Stop recording";
  const labels = {
    idle: state.canStart ? "Ready" : "Check audio sources in the recorder",
    starting: "Connecting…",
    recording: partialDictation ? "Partial audio only. No automatic insertion."
      : meeting ? meetingLabel : mode === "dictation" ? "Dictating" : "Recording",
    saving: "Saving…",
    transcribing: "Transcribing…",
    error: "Check recorder",
    inserted: "Inserted",
    "paste-sent": "Paste sent",
    retry: "Press again",
    copy: copied ? state.checkField ? "Copied · check field" : <CopiedStatus />
      : state.copyStatus === "pending" ? "Copying…"
      : state.copyStatus === "failed" ? "Copy failed" : state.checkField ? "Check field" : "Not inserted",
    saved: "Saved",
    "local-saved": "Audio saved",
  };
  const input = [state.mic && "Microphone", state.system && "System audio"].filter(Boolean).join(" + ");

  function button(action: FloatingAction, label: string, content: React.ReactNode, title = label) {
    return (
      <button
        type="button"
        data-action={action}
        className="electrobun-webkit-app-region-no-drag"
        title={title}
        aria-label={label}
        aria-pressed={idle && action === "meeting" ? meeting : undefined}
        disabled={(action === "start" && !state.canStart) || (action === "copy" && state.copyStatus === "pending")}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.repeat) event.preventDefault();
        }}
        onClick={() => onAction(action)}
      >
        {content}
      </button>
    );
  }

  const status = labels[phase];
  const title = [typeof status === "string" && status, (idle || live) && input, issue && clock]
    .filter(Boolean).join(" · ");
  const showClock = idle || live || (elapsedMs > 0 && (phase === "saved" || phase === "saving"));
  const guidance = phase === "copy" || phase === "retry" || phase === "error";

  return (
    <div className="fb-frame">
      <div className="fb-pill electrobun-webkit-app-region-drag" role="group"
        aria-label="Floating recorder" data-phase={phase} data-mode={mode} data-issue={state.audioIssue}>
        {idle || live || phase === "starting" ? (
          button(idle ? "start" : "stop", idle ? startLabel : stopLabel,
            <span className="fb-record" />, idle ? (state.canStart ? `${startLabel} · ${input}` : labels.idle) : stopLabel)
        ) : phase === "copy" && !copied ? (
          button("copy", "Copy text", <>{icon("copy")}Copy</>)
        ) : null}
        <div className="fb-readout" data-long-clock={longClock || undefined}
          data-icon-only={!idle && !live && !issue && !guidance && !showClock || undefined} title={title}>
          {!idle && !live && !(phase === "copy" && !copied) && (
            <span className="fb-indicator">
              {icon(issue ? "error" : phase === "copy" ? "saved" : phase)}
            </span>
          )}
          <span role="status" className={guidance && !issue ? undefined : "fb-sr"}>{status}</span>
          {issue ? (
            <span className="fb-warning" data-partial={partialDictation || undefined} role="alert" title={`${title} · ${issue}. Open recorder for details.`}>
              {live && meeting && singleSource && icon(state.mic ? "dictation" : "system")}
              {state.audioIssue === "share-required" ? "Open to share" : issue}
              {partialDictation && <span aria-hidden="true">No paste</span>}
            </span>
          ) : (idle || live) && (
            <>
              {live && mode !== "recorder" && (
                <span className="fb-mode">
                  {icon(mode)}
                  {meeting && singleSource && icon(state.mic ? "dictation" : "system")}
                </span>
              )}
              <Meter key={phase} state={state} compact={longClock || (meeting && Boolean(singleSource))} />
            </>
          )}
          {showClock && (
            <span className={issue ? "fb-sr" : "fb-clock"} role="timer">{longClock ? clock : clock.slice(3)}</span>
          )}
        </div>
        {live && meeting ? (
          button("mark", "Mark timestamp", <>
            {icon("mark")}
            <span className="fb-count" aria-live="polite" aria-atomic="true">
              {noteCount > 0 && <span aria-hidden="true">{noteCount > 99 ? "99+" : noteCount}</span>}
              <span className="fb-sr">{noteCount} meeting notes</span>
            </span>
          </>, `Mark timestamp · ${noteCount} marked`)
        ) : (idle || live) && button("meeting", startMeetingLabel, icon("meeting"),
          live && mode === "dictation" ? startMeetingLabel
            : live ? (singleSource ? `Switch to meeting mode · ${singleSource}` : "Switch to meeting mode")
            : meeting ? "Turn off meeting mode" : "Turn on meeting mode")}
        {phase === "saved" && meeting && button("minutes", "Open minutes", icon("minutes"))}
        {phase === "transcribing" && button("cancel", "Cancel insertion", icon("close"))}
        {finished && button("dismiss", "Dismiss", icon("close"))}
        {button("expand", "Open recorder", icon("expand"), issue ? "Open recorder for details" : "Open recorder")}
      </div>
    </div>
  );
}
