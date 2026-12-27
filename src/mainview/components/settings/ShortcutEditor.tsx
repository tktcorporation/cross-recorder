import { useLayoutEffect, useRef, useState } from "react";
import {
  DEFAULT_HOLD,
  DEFAULT_HANDS_FREE,
  DEFAULT_MEETING,
  DEFAULT_PASTE_LAST,
  type ShortcutTarget,
  DEFAULT_RECORDING,
  formatShortcut,
  isPasteLastShortcutAllowed,
  isReservedPasteShortcut,
  shortcutFromEvent,
} from "@shared/shortcuts.js";
import { captureShortcutEvents } from "../../hooks/useWindowEvent.js";
import type { DesktopControls } from "../../hooks/useDesktopControls.js";
import { Button } from "../ui/button.js";
import { cn } from "@/lib/utils.js";

type EditorTarget = ShortcutTarget | "hold" | "handsFree";

type Props = {
  desktop: DesktopControls;
  target: EditorTarget;
  mac: boolean;
  disabled: boolean;
};

const defaults = {
  recording: DEFAULT_RECORDING,
  meeting: DEFAULT_MEETING,
  pasteLast: DEFAULT_PASTE_LAST,
  hold: DEFAULT_HOLD,
  handsFree: DEFAULT_HANDS_FREE,
};

const actions = {
  recording: "recording",
  meeting: "meetings",
  pasteLast: "pasting the last dictation",
  hold: "hold",
  handsFree: "hands-free",
};

function duplicateMessage(target: EditorTarget) {
  const action = actions[target];
  return `Already used for ${action}. Choose a different shortcut.`;
}

export function ShortcutEditor({ desktop, target, mac, disabled }: Props) {
  const [listening, setListening] = useState(false);
  const [message, setMessage] = useState("");
  const pendingKey = useRef<{ code: string; accelerator: string } | null>(null);
  const keys = {
    recording: desktop.accelerator || DEFAULT_RECORDING,
    meeting: desktop.meetingAccelerator || DEFAULT_MEETING,
    pasteLast: desktop.pasteLastAccelerator,
    hold: desktop.holdAccelerator ?? DEFAULT_HOLD,
    handsFree: desktop.handsFreeAccelerator ?? DEFAULT_HANDS_FREE,
  };
  const dictation = target === "hold" || target === "handsFree";
  const label = target === "pasteLast" ? "paste last dictation" : target === "handsFree" ? "hands-free" : target;
  const defaultKey = defaults[target];
  const current = keys[target] || defaultKey;
  const description = `${target}-key-help`;

  function cancel() {
    pendingKey.current = null;
    setListening(false);
    setMessage("");
  }

  function apply(accelerator: string) {
    pendingKey.current = null;
    const other = (Object.keys(keys) as EditorTarget[]).find(
      (action) => action !== target && keys[action] === accelerator,
    );
    if (other) {
      setMessage(duplicateMessage(other));
      return;
    }
    cancel();
    if (accelerator === current) return;
    if (dictation) {
      desktop.setGlobeShortcut(Boolean(desktop.globeEnabled), target === "hold"
        ? { holdAccelerator: accelerator } : { handsFreeAccelerator: accelerator });
    } else desktop.setShortcutKey(target, accelerator);
  }

  useLayoutEffect(() => {
    if (!listening) return;
    if (disabled) {
      cancel();
      return;
    }
    // Registered combinations may arrive as native commands instead of DOM
    // key events. Consume them before useRecording can start the microphone.
    const release = captureShortcutEvents((event) => {
      const gesture = event instanceof CustomEvent && event.detail?.globe;
      pendingKey.current = null;
      if (gesture === "up") return;
      const command = gesture === "down" ? "hold"
        : gesture ? "handsFree"
        : event.type === "toggle-recording" ? "recording" : "meeting";
      setMessage(
        command === target
          ? "Already assigned. Press Esc to cancel."
          : duplicateMessage(command),
      );
    });
    window.addEventListener("blur", cancel);
    return () => {
      release();
      window.removeEventListener("blur", cancel);
    };
  }, [listening, disabled, target]);

  return (
    <div
      className="w-fit max-w-full @2xs:max-w-[9rem] @lg:max-w-[16rem]"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) cancel();
      }}
      onKeyDown={(event) => {
        if (listening && event.key === "Escape") cancel();
      }}
    >
      <div className="flex flex-wrap items-center justify-end gap-1">
        <button
          type="button"
          aria-label={`Change ${label} shortcut`}
          aria-pressed={listening}
          aria-describedby={listening ? description : `${target}-current-key ${description}`}
          title={`Change ${label} shortcut`}
          disabled={disabled}
          className={cn(
            "flex min-h-8 min-w-0 items-center justify-between gap-3 rounded-md border bg-surface px-2.5 py-1.5 text-xs outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
            listening
              ? "border-playback text-playback"
              : "border-border hover:border-muted-foreground hover:text-playback",
          )}
          onClick={(event) => {
            if (listening) return cancel();
            event.currentTarget.focus();
            setMessage("");
            setListening(true);
          }}
          onKeyDown={(event) => {
            if (!listening || event.key === "Tab") return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Escape") return cancel();
            if (
              event.repeat ||
              event.nativeEvent.isComposing ||
              pendingKey.current
            )
              return;
            if (["Control", "Alt", "Shift", "Meta", "Fn"].includes(event.key)) return;
            const accelerator = shortcutFromEvent(event, mac);
            if (accelerator && isReservedPasteShortcut(accelerator, mac)) {
              setMessage("Cmd+V is reserved for Paste. Choose a different shortcut.");
              return;
            }
            if (target === "pasteLast" && (!accelerator || !isPasteLastShortcutAllowed(accelerator))) {
              setMessage("Hold Cmd, Ctrl or Option with a letter, number, Space or F1–F20.");
              return;
            }
            if (!accelerator) {
              setMessage(
                mac
                  ? "Use Cmd, Ctrl or Option with a letter, number or Space, or use F1–F20."
                  : "Use Ctrl or Alt with a letter, number or Space, or use F1–F20.",
              );
              return;
            }
            // Register on release so a held key cannot trigger its new action.
            pendingKey.current = { code: event.code, accelerator };
            setMessage(formatShortcut(accelerator, mac));
          }}
          onKeyUp={(event) => {
            const key = pendingKey.current;
            if (!listening || !key) return;
            // macOS can omit the letter keyup when Command is held down.
            if (key.code === event.code || (mac && event.key === "Meta")) {
              event.preventDefault();
              event.stopPropagation();
              apply(key.accelerator);
            }
          }}
        >
          {listening ? (
            "Press a shortcut…"
          ) : (
            <kbd
              id={`${target}-current-key`}
              className="wrap-anywhere text-left font-sans font-medium"
            >
              {formatShortcut(current, mac)}
            </kbd>
          )}
        </button>
        {/* WebKit does not reliably expose the physical Globe key to the page. */}
        {listening && dictation && (target === "hold" ? [DEFAULT_HOLD, DEFAULT_HANDS_FREE] : [DEFAULT_HANDS_FREE]).map((key) => (
          <Button
            key={key}
            size="sm"
            variant="secondary"
            className="px-2 text-xs"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => apply(key)}
          >
            {key}
          </Button>
        ))}
        {!listening && current !== defaultKey && (
          <Button
            size="sm"
            variant="ghost"
            className="px-2 text-xs text-muted-foreground"
            aria-label={`Reset ${label} shortcut`}
            title={`Reset to ${formatShortcut(defaultKey, mac)}`}
            onClick={() => apply(defaultKey)}
            disabled={disabled}
          >
            Reset
          </Button>
        )}
      </div>
      <p
        id={description}
        role="status"
        className="mt-1 text-right text-xs text-muted-foreground empty:hidden"
      >
        {message || (listening ? "Press Esc to cancel." : "")}
      </p>
    </div>
  );
}
