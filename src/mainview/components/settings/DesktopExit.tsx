import { useEffect, useState } from "react";
import { useRpc } from "../../hooks/useRpc.js";
import { useDictationStore } from "../../stores/dictationStore.js";
import { useRecordingStore } from "../../stores/recordingStore.js";
import { Button } from "../ui/button.js";

export function DesktopExit({ saving }: { saving: boolean }) {
  const { request } = useRpc();
  const [state, setState] = useState<"idle" | "closing" | "failed">("idle");
  const capturing = useRecordingStore(
    ({ sessionState }) =>
      sessionState.type !== "idle" && sessionState.type !== "error",
  );
  const transcribing = useRecordingStore(({ recordings }) =>
    recordings.some((item) => item.transcription?.status === "transcribing"),
  );
  const dictating = useDictationStore((s) => s.phase !== "idle");
  const busy = capturing || transcribing || dictating || saving;

  useEffect(() => {
    if (state !== "closing") return;
    // The native quit message has no acknowledgement. Allow retry if still open.
    const timer = setTimeout(() => setState("failed"), 4000);
    return () => clearTimeout(timer);
  }, [state]);

  async function quit() {
    if (busy || state === "closing") return;
    setState("closing");
    const result = await request.quitApp().catch(() => null);
    if (!result?.success) setState("failed");
  }

  return (
    <section className="mt-4 flex flex-wrap items-center gap-4 border-t border-border py-5">
      <div className="min-w-0 flex-[1_1_16rem]">
        <h3 className="text-sm font-medium">Background activity</h3>
        <p
          id="quit-help"
          className="mt-1 text-[13px] leading-5 text-muted-foreground"
        >
          Closing the window keeps Cross Recorder running. Enabled shortcuts
          still work.
          {busy && " Finish recording, saving or transcribing before quitting."}
        </p>
        {state === "failed" && (
          <p role="alert" className="mt-1 text-xs text-destructive">
            Couldn’t quit. Try again.
          </p>
        )}
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={quit}
        aria-describedby="quit-help"
        disabled={busy || state === "closing"}
      >
        {state === "closing" ? "Quitting…" : "Quit Cross Recorder"}
      </Button>
    </section>
  );
}
