import { useLayoutEffect, useRef, useState } from "react";
import {
  DEFAULT_MEETING,
  DEFAULT_RECORDING,
  formatShortcut,
  shortcutFromEvent,
} from "@shared/shortcuts.js";
import type { DesktopControls } from "../../hooks/useDesktopControls.js";
import { Button } from "../ui/button.js";
import { cn } from "@/lib/utils.js";

type Props = {
  desktop: DesktopControls;
  target: "recording" | "meeting";
  mac: boolean;
  disabled: boolean;
};

export function ShortcutEditor({ desktop, target, mac, disabled }: Props) {
  const [listening, setListening] = useState(false);
  const [message, setMessage] = useState("");
  const pendingKey = useRef<{ code: string; accelerator: string } | null>(null);
  const recording = desktop.accelerator || DEFAULT_RECORDING;
  const meeting = desktop.meetingAccelerator || DEFAULT_MEETING;
  const current = target === "recording" ? recording : meeting;
  const other = target === "recording" ? meeting : recording;
  const defaultKey =
    target === "recording" ? DEFAULT_RECORDING : DEFAULT_MEETING;
  const description = `${target}-key-help`;
  const duplicateMessage = `Already used for ${
    target === "recording" ? "meetings" : "recording"
  }. Choose a different shortcut.`;

  function cancel() {
    pendingKey.current = null;
    setListening(false);
    setMessage("");
  }

  function apply(accelerator: string) {
    pendingKey.current = null;
    if (accelerator === other) {
      setMessage(duplicateMessage);
      return;
    }
    cancel();
    if (accelerator !== current) desktop.setShortcutKey(target, accelerator);
  }

  useLayoutEffect(() => {
    if (!listening) return;
    if (disabled) {
      cancel();
      return;
    }
    // Registered combinations may arrive as native commands instead of DOM
    // key events. Consume them before useRecording can start the microphone.
    const intercept = (event: Event) => {
      event.stopImmediatePropagation();
      pendingKey.current = null;
      const command =
        event.type === "toggle-recording" ? "recording" : "meeting";
      setMessage(
        command === target
          ? "Already assigned. Press Esc to cancel."
          : duplicateMessage,
      );
    };
    window.addEventListener("toggle-recording", intercept, true);
    window.addEventListener("promote-meeting", intercept, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("toggle-recording", intercept, true);
      window.removeEventListener("promote-meeting", intercept, true);
      window.removeEventListener("blur", cancel);
    };
  }, [listening, disabled, target, duplicateMessage]);

  return (
    <div className="w-fit max-w-full @2xs:max-w-[9rem] @lg:max-w-[16rem]">
      <div className="flex flex-wrap items-center justify-end gap-1">
        <button
          type="button"
          aria-label={`Change ${target} shortcut`}
          aria-pressed={listening}
          aria-describedby={listening ? description : `${target}-current-key ${description}`}
          title={`Change ${target} shortcut`}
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
          onBlur={cancel}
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
            if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return;
            const accelerator = shortcutFromEvent(event, mac);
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
        {current !== defaultKey && (
          <Button
            size="sm"
            variant="ghost"
            className="px-2 text-xs text-muted-foreground"
            aria-label={`Reset ${target} shortcut`}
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
