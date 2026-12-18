import { useEffect, useRef, useState } from "react";
import type { PermissionKind } from "@shared/permissions.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { useDictationStore } from "../../stores/dictationStore.js";
import { useRpc } from "../../hooks/useRpc.js";
import { Button } from "../ui/button.js";
import { ChevronDownIcon } from "../ui/icons.js";

type HelpStep = { label: string; instruction: string; kind?: PermissionKind };

const macSteps: HelpStep[] = [
  {
    label: "Shortcuts",
    instruction:
      "Choose an unused key combination. Global shortcuts work without Input Monitoring or Accessibility.",
  },
  {
    label: "Microphone",
    instruction:
      "Start a recording and allow microphone access. If blocked, enable Cross Recorder under Microphone.",
    kind: "microphone",
  },
  {
    label: "Text insertion",
    instruction:
      "Enable Cross Recorder under Accessibility. Keep the original text field focused until insertion finishes.",
    kind: "accessibility",
  },
  {
    label: "Apple speech recognition",
    instruction:
      "Allow Speech Recognition when you first transcribe with Apple. Skip this for API transcription.",
    kind: "speech",
  },
  {
    label: "System audio",
    instruction:
      "For computer sound, allow Cross Recorder under Screen & System Audio Recording. Reopen the app if prompted.",
    kind: "screen",
  },
];

const windowsSteps: HelpStep[] = [
  {
    label: "Shortcuts",
    instruction: "Use a combination that Windows and other apps don’t reserve.",
  },
  {
    label: "Microphone",
    instruction:
      "Turn on Microphone access and Let desktop apps access your microphone.",
    kind: "microphone",
  },
  {
    label: "Text insertion",
    instruction:
      "Keep a standard Edit or RichEdit field focused. Use Copy for unsupported fields.",
  },
  {
    label: "System audio",
    instruction:
      "Choose a screen or tab that offers audio and turn on audio sharing.",
  },
];

const linuxSteps: HelpStep[] = [
  {
    label: "Shortcuts",
    instruction:
      "Choose an unused combination. Shortcuts use X11 and may not work across Wayland apps.",
  },
  {
    label: "Microphone",
    instruction:
      "Select an unmuted input in Sound settings and allow access when prompted.",
  },
  {
    label: "Text insertion",
    instruction:
      "Enable AT-SPI accessibility. On Debian or Ubuntu, install python3-gi and gir1.2-atspi-2.0.",
  },
  {
    label: "System audio",
    instruction:
      "Use PipeWire or PulseAudio with a monitor source for your playback device.",
  },
];

export function PermissionHelp({
  platform,
  conflict,
}: {
  platform: string;
  conflict: boolean;
}) {
  const { request } = useRpc();
  const blocked = useRecordingStore((s) => /permission|denied|notallowed|not allowed/i.test(s.recordingError ?? ""));
  const insertionBlocked = useDictationStore((s) => s.result?.reason === "permission");
  const panel = useRef<HTMLDetailsElement>(null);
  const [failed, setFailed] = useState<PermissionKind | null>(null);
  const [opening, setOpening] = useState<PermissionKind | null>(null);
  const preview = platform === "browser-preview";
  const steps =
    platform === "darwin"
      ? macSteps
      : platform === "win32"
      ? windowsSteps
      : platform === "linux"
      ? linuxSteps
      : [];

  useEffect(() => {
    if (!panel.current || !(conflict || blocked || insertionBlocked)) return;
    panel.current.open = true;
    if (!conflict) panel.current.scrollIntoView({ block: "start" });
  }, [conflict, blocked, insertionBlocked]);

  async function openSettings(kind: PermissionKind) {
    setFailed(null);
    setOpening(kind);
    try {
      const { success } = await request.openPermissionSettings(kind);
      if (!success) setFailed(kind);
    } catch {
      setFailed(kind);
    } finally {
      setOpening(null);
    }
  }

  return (
    <details ref={panel} className="group border-t border-border">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        Permissions & shortcut help
        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
      </summary>
      <div className="space-y-4 pb-5 text-[13px] leading-5 text-muted-foreground">
        {conflict && (
          <p role="status" className="text-destructive">
            This shortcut is unavailable. Select the key combination above,
            press a different one, then turn the shortcut on.
          </p>
        )}
        {preview ? (
          <p>
            Allow microphone access in your browser’s site settings. To capture
            system audio, select a source with audio sharing enabled.
          </p>
        ) : (
          <>
            {platform === "darwin" && (
              <p>
                On your Mac, open System Settings → Privacy &amp; Security.
                Allow only the features you use.
              </p>
            )}
            {platform === "win32" && (
              <p>
                Open Windows Settings → Privacy &amp; security → Microphone.
              </p>
            )}
            {steps.map(({ label, instruction, kind }) => (
              <div
                key={label}
                className="flex flex-wrap items-center gap-x-5 gap-y-1"
              >
                <div className="min-w-0 flex-[1_1_16rem]">
                  <h3 className="font-medium text-foreground">{label}</h3>
                  <p>{instruction}</p>
                  {kind && failed === kind && (
                    <p role="alert" className="text-destructive">
                      Couldn’t open settings. Follow the steps above.
                    </p>
                  )}
                </div>
                {kind && (
                  <Button
                    variant="link"
                    size="sm"
                    className="px-0"
                    disabled={opening !== null}
                    aria-label={`Open settings for ${label}`}
                    onClick={() => openSettings(kind)}
                  >
                    {opening === kind ? "Opening…" : "Open settings ↗"}
                  </Button>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </details>
  );
}
