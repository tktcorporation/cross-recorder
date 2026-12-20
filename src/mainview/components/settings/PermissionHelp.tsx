import { useEffect, useRef, useState } from "react";
import type { PermissionKind, PermissionReport } from "@shared/permissions.js";
import type { DesktopControls } from "../../hooks/useDesktopControls.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { useDictationStore } from "../../stores/dictationStore.js";
import { useRpc } from "../../hooks/useRpc.js";
import { Button } from "../ui/button.js";
import { ChevronDownIcon, SettingsIcon } from "../ui/icons.js";
import { permissionRows, type Verification } from "./permissionRows.js";

type Action = "verify" | "request" | "reveal";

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
  const recorderIdle = useRecordingStore((s) => s.sessionState.type === "idle" || s.sessionState.type === "error");
  const dictationIdle = useDictationStore((s) => s.phase === "idle");
  const [action, setAction] = useState<Action>();
  const [requestHint, setRequestHint] = useState<string>();
  const [finderFailed, setFinderFailed] = useState(false);
  const [verification, setVerification] = useState<Verification>();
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
        if (generation !== id) return;
        setPermissions(report);
        // A focus event from the system prompt can return after verification.
        // Keep the explicit result when passive screen access is inconclusive.
        if ("accessibility" in report && report.accessibility === "granted") setRequestHint(undefined);
        if ("screen" in report && report.screen && report.screen !== "unknown" && report.screen !== "not-granted") {
          setVerification(undefined);
        }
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

  const busy = !recorderIdle || !dictationIdle || Boolean(action);
  async function runAction(next: Action) {
    if (busy) return;
    setAction(next);
    setRequestHint(undefined);
    setFinderFailed(false);
    setFailed(null);
    try {
      if (next === "verify") {
        const result = await request.checkSystemAudioPermission({}).catch(() => ({ ok: false }));
        setVerification(result.ok ? "passed" : "failed");
      } else if (next === "request") {
        const result = await request.requestAccessibilityAccess().catch(() => ({ success: false }));
        setRequestHint(result.success
          ? "Allow Cross Recorder under Accessibility, then check again."
          : "Couldn’t request access. Open Accessibility settings manually.");
        refresh((value) => value + 1);
      } else {
        const result = await request.revealRunningApp().catch(() => ({ success: false }));
        setFinderFailed(!result.success);
      }
    } finally {
      setAction(undefined);
    }
  }

  if (!platform) return null;
  const rows = permissionRows({ platform, desktop, microphone, permissions, appleSpeech, verification });
  const reviewInsertion = rows.some((row) => row.settings === "accessibility");
  const reviewAudio = rows.some((row) => row.action === "verify");
  const warnings = rows.filter((row) => row.tone === "warning").length;
  const unknown = reviewAudio || rows.some((row) => row.status === "Unknown");
  return (
    <details ref={panel} className="group border-t border-border wrap-anywhere">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        Permissions &amp; shortcut help
        <span aria-live="polite" className="ml-auto text-right text-xs font-normal text-muted-foreground">
          {warnings ? <span className="text-amber-400">{warnings} to review</span> : unknown ? "Check access" : null}
        </span>
        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
      </summary>
      <div className="space-y-4 pb-5 text-[13px] leading-5 text-muted-foreground">
        {rows.map(({ label, status, hint, settings, tone, action: rowAction }) => (
          <div key={label} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <div className="min-w-0 flex-[1_1_12rem]">
              <h3 className="flex flex-wrap items-baseline gap-x-3 font-medium text-foreground">
                {label}
                <span aria-live="polite" className={`text-xs ${tone === "ready" ? "text-playback" : tone === "warning" ? "text-amber-400" : "text-muted-foreground"}`}>{settings && opening === settings ? "Opening…" : rowAction && action === rowAction ? "Checking…" : status}</span>
              </h3>
              {rowAction === "request" && requestHint
                ? <p role="status">{requestHint}</p>
                : hint && <p>{hint}</p>}
              {settings && failed === settings && (
                <p role="alert" className="text-destructive">
                  Couldn’t open settings. Check this permission manually.
                </p>
              )}
            </div>
            {settings && (
              <div className="ml-auto flex flex-wrap items-center justify-end gap-x-2">
                {rowAction && (
                  <Button variant="link" size="sm" className="h-auto min-h-8 px-0 whitespace-normal" disabled={busy} onClick={() => runAction(rowAction)}>
                    {rowAction === "request" ? "Request access" : "Verify system audio"}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={opening !== null}
                  aria-busy={opening === settings}
                  title={`Open settings for ${label}`}
                  aria-label={`Open settings for ${label}`}
                  onClick={() => openSettings(settings)}
                >
                  <SettingsIcon className="size-4" />
                </Button>
              </div>
            )}
          </div>
        ))}
        {(reviewInsertion || reviewAudio) && (
          <details>
            <summary className="cursor-pointer rounded-sm py-1 text-foreground focus-visible:outline-2 focus-visible:outline-ring">
              Already enabled?
            </summary>
            <p className="mt-1">
              Check which copy is running. Quit Cross Recorder, reopen it from Applications and check again.
            </p>
            {reviewInsertion && (
              <p className="mt-1">
                If insertion still fails, replace the old Accessibility entry with this copy.
              </p>
            )}
            <Button variant="link" size="sm" className="px-0" disabled={busy} onClick={() => runAction("reveal")}>
              Show in Finder
            </Button>
            {finderFailed && <p role="alert">Couldn’t locate the running app. Check its location from the Dock.</p>}
          </details>
        )}
        {platform === "darwin" && (
          <div className="flex flex-wrap items-center justify-between gap-x-4">
            <span>System Settings → Privacy &amp; Security</span>
            <Button variant="link" size="sm" className="px-0" disabled={Boolean(action)} onClick={() => {
              setVerification(undefined);
              setRequestHint(undefined);
              setFinderFailed(false);
              setFailed(null);
              setPermissions(undefined);
              refresh((value) => value + 1);
            }}>Check again</Button>
          </div>
        )}
      </div>
    </details>
  );
}
