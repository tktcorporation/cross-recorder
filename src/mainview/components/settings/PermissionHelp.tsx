import { useEffect, useRef, useState } from "react";
import type { PermissionKind, PermissionReport } from "@shared/permissions.js";
import type { DesktopControls } from "../../hooks/useDesktopControls.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { useDictationStore } from "../../stores/dictationStore.js";
import { useRpc } from "../../hooks/useRpc.js";
import { Button } from "../ui/button.js";
import { ChevronDownIcon } from "../ui/icons.js";
import { permissionRows } from "./permissionRows.js";

export function PermissionHelp({
  platform, desktop, conflict, microphone, appleSpeech,
}: {
  platform: string;
  desktop: DesktopControls;
  conflict: boolean;
  microphone: PermissionState | null;
  appleSpeech?: boolean;
}) {
  const { request } = useRpc();
  const blocked = useRecordingStore((s) => /permission|denied|notallowed|not allowed/i.test(s.recordingError ?? ""));
  const insertionBlocked = useDictationStore((s) => s.result?.reason === "permission");
  const panel = useRef<HTMLDetailsElement>(null);
  const [failed, setFailed] = useState<PermissionKind | null>(null);
  const [opening, setOpening] = useState<PermissionKind | null>(null);
  const [permissions, setPermissions] = useState<PermissionReport>();
  const [revision, refresh] = useState(0);

  useEffect(() => {
    if (platform !== "darwin") return;
    let generation = 0;
    const check = () => {
      const id = ++generation;
      void request.getPermissionStatus().catch(() => ({})).then((report) => {
        if (generation === id) setPermissions(report);
      });
    };
    check();
    window.addEventListener("focus", check);
    return () => {
      generation++;
      window.removeEventListener("focus", check);
    };
  }, [platform, request, revision, blocked, insertionBlocked]);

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

  if (!platform) return null;
  const rows = permissionRows({ platform, desktop, microphone, permissions, appleSpeech });
  const warnings = rows.filter((row) => row.tone === "warning").length;
  const unknown = rows.some((row) => row.status === "Unknown");
  return (
    <details ref={panel} className="group border-t border-border">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        Permissions &amp; shortcut help
        <span aria-live="polite" className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">
          {warnings ? <span className="text-amber-400">{warnings} to review</span> : unknown ? "Check access" : null}
        </span>
        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
      </summary>
      <div className="space-y-4 pb-5 text-[13px] leading-5 text-muted-foreground">
        {rows.map(({ label, status, hint, settings, tone }) => (
          <div key={label} className="flex flex-wrap items-center gap-x-5 gap-y-1">
            <div className="min-w-0 flex-[1_1_16rem]">
              <h3 className="flex flex-wrap items-baseline gap-x-3 font-medium text-foreground">
                {label}
                <span className={`text-xs ${tone === "ready" ? "text-playback" : tone === "warning" ? "text-amber-400" : "text-muted-foreground"}`}>{status}</span>
              </h3>
              {hint && <p>{hint}</p>}
              {settings && failed === settings && (
                <p role="alert" className="text-destructive">
                  Couldn’t open settings. Follow the steps above.
                </p>
              )}
            </div>
            {settings && (
              <Button
                variant="link"
                size="sm"
                className="px-0"
                disabled={opening !== null}
                aria-label={`Open settings for ${label}`}
                onClick={() => openSettings(settings)}
              >
                {opening === settings ? "Opening…" : "Open settings ↗"}
              </Button>
            )}
          </div>
        ))}
        {platform === "darwin" && (
          <div className="flex flex-wrap items-center justify-between gap-x-4">
            <span>System Settings → Privacy &amp; Security</span>
            <Button variant="link" size="sm" className="px-0" onClick={() => {
              setPermissions(undefined);
              refresh((value) => value + 1);
            }}>Check again</Button>
          </div>
        )}
      </div>
    </details>
  );
}
