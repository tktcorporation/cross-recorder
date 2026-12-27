import { useState } from "react";
import { useRpc } from "../../hooks/useRpc.js";
import { Button } from "../ui/button.js";
import { canRequestPermission, nextPermission, type SetupPermission } from "./setupStatus.js";
import { usePermissionReport } from "./useSetupStatus.js";

const prompts = {
  microphone: {
    name: "Microphone",
    label: "Allow microphone",
    purpose: "Dictation uses your microphone to record your voice.",
  },
  speech: {
    name: "Speech Recognition",
    label: "Allow speech recognition",
    purpose: "Apple Speech Recognition turns your voice into text.",
  },
  accessibility: {
    name: "Accessibility",
    label: "Allow Accessibility",
    purpose: "Accessibility lets you insert text in other apps. Copy still works.",
  },
};

type Options = { hold: true } | { hold?: false; nativeMic: boolean; appleSpeech: boolean };

export function DictationAccess(options: Options) {
  const { permissions, idle, checking, refresh } = usePermissionReport(true);
  if (!permissions) return idle ? (
    <p role="status" className="mb-4 text-sm text-muted-foreground">Checking access…</p>
  ) : null;
  const next = nextPermission(permissions, options.hold ? { nativeMic: false, appleSpeech: false } : options);
  if (!next) return null;
  return (
    <AccessPrompt
      key={next.kind + next.access}
      permission={next}
      hold={options.hold}
      disabled={!idle}
      checking={checking}
      refresh={refresh}
    />
  );
}

type Attempt = "requesting" | "requested" | "request-failed" | "opening" | "opened" | "open-failed";

function AccessPrompt({
  permission: { kind, access }, hold, disabled, checking, refresh,
}: {
  permission: SetupPermission;
  hold?: boolean;
  disabled: boolean;
  checking: boolean;
  refresh: () => void;
}) {
  const { request } = useRpc();
  const [attempt, setAttempt] = useState<Attempt>();
  const { name, label, purpose } = prompts[kind];
  const busy = checking || attempt === "requesting" || attempt === "opening";
  const recheck = access === "unknown" || access === "restricted" ||
    attempt === "opened" || attempt === "open-failed";
  const ask = canRequestPermission({ kind, access }, Boolean(attempt));

  async function act() {
    if (busy || disabled || document.hidden) return;
    if (recheck) {
      setAttempt("requested");
      refresh();
    } else if (ask) {
      setAttempt("requesting");
      const result = await (kind === "accessibility"
        ? request.requestAccessibilityAccess()
        : request.requestDictationAccess(kind)).catch(() => null);
      setAttempt(result?.success ? "requested" : "request-failed");
      // A successful request alone says nothing about the user's decision.
      refresh();
    } else {
      setAttempt("opening");
      const result = await request.openPermissionSettings(kind).catch(() => null);
      setAttempt(result?.success ? "opened" : "open-failed");
    }
  }

  const hint = access === "restricted"
    ? `${name} access is restricted. Contact your device administrator.`
    : access === "unknown"
    ? `Couldn’t check access to ${name}. You can still try the shortcut.`
    : attempt === "open-failed"
    ? `Couldn’t open settings. Enable Cross Recorder in System Settings → Privacy & Security → ${name}.`
    : attempt === "opened"
    ? `Enable Cross Recorder under ${name}, then check again.`
    : attempt === "request-failed" && ask
    ? `Couldn’t request access to ${name}. Try again.`
    : attempt === "request-failed"
    ? `Couldn’t request access. Enable Cross Recorder under ${name}.`
    : hold ? "Hold needs Accessibility to detect when you release the shortcut."
    : purpose;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
      <p id="dictation-access" role="status" className="min-w-0 flex-[1_1_15rem] text-sm leading-5">
        {hint}
      </p>
      <Button
        variant={hold || recheck || kind === "accessibility" ? "secondary" : "default"}
        size="sm"
        className="h-auto min-h-8 whitespace-normal"
        aria-describedby="dictation-access"
        aria-busy={busy}
        disabled={disabled || busy}
        onMouseDown={(event) => { if (!hold) event.preventDefault(); }}
        onClick={act}
      >
        {checking ? "Checking…" : attempt === "requesting" ? "Requesting…" : attempt === "opening" ? "Opening…"
          : recheck ? "Check again" : ask ? label : "Open settings"}
      </Button>
    </div>
  );
}
