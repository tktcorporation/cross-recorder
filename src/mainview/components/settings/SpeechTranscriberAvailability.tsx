import { useEffect, useState } from "react";
import type { SpeechTranscriberStatus } from "@shared/types.js";
import { useRpc } from "../../hooks/useRpc.js";
import { Button } from "../ui/button.js";

type Status = SpeechTranscriberStatus | "checking" | "starting";
const messages: Record<Status, string> = {
  checking: "Checking SpeechTranscriber…",
  ready: "SpeechTranscriber is ready.",
  download: "Dictation uses Standard until you download this language from Apple.",
  starting: "Starting download… Dictation uses Standard for now.",
  downloading: "Downloading from Apple… Dictation uses Standard for now.",
  unsupported: "SpeechTranscriber doesn’t support this Mac or language. Dictation uses Standard.",
  error: "Couldn’t load SpeechTranscriber. Dictation uses Standard.",
};

// Each language gets its own instance so late replies cannot update a new selection.
export function SpeechTranscriberAvailability({ language, onAction }: {
  language: string;
  onAction: () => void;
}) {
  const { request } = useRpc();
  const [status, setStatus] = useState<Status>("checking");

  useEffect(() => {
    if (status !== "checking" && status !== "downloading") return;
    let active = true;
    // Debounce custom language codes and never overlap status requests.
    let timer = window.setTimeout(check, status === "checking" ? 250 : 2500);
    async function check() {
      const next = await request.getSpeechTranscriberStatus({ language }).catch(() => "error" as const);
      if (!active) return;
      if (next === "downloading" && status === "downloading") {
        timer = window.setTimeout(check, 2500);
      } else {
        setStatus(next);
      }
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [language, request, status]);

  async function download() {
    setStatus("starting");
    const next = await request.installSpeechTranscriber({ language }).catch(() => "error" as const);
    setStatus(next);
  }

  return (
    <div className={status === "ready" ? "sr-only" : "flex flex-wrap items-center gap-x-4 gap-y-2 sm:col-span-2"}>
      <p id="dictation-model-status" role="status" className="min-w-0 flex-[1_1_15rem] wrap-anywhere text-[13px] leading-5 text-muted-foreground">
        {messages[status]}
      </p>
      {(status === "download" || status === "error") && (
        <Button
          size="sm"
          variant="secondary"
          aria-describedby="dictation-model-status"
          onClick={() => {
            onAction();
            if (status === "error") setStatus("checking");
            else void download();
          }}
        >
          {status === "error" ? "Retry" : "Download"}
        </Button>
      )}
    </div>
  );
}
