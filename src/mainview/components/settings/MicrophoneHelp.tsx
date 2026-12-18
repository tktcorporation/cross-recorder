import { useState } from "react";
import { Button } from "../ui/button.js";
import { useRpc } from "../../hooks/useRpc.js";

export function MicrophoneHelp({ platform }: { platform: string }) {
  const { request } = useRpc();
  const [failed, setFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const mac = platform === "darwin";
  async function open() {
    setOpening(true);
    const result = await request
      .openPermissionSettings("microphone")
      .catch(() => null);
    setFailed(!result?.success);
    setOpening(false);
  }

  return (
    <section className="mx-auto w-full max-w-[41rem] px-5 py-8 sm:px-8">
      <h2 className="text-xl font-semibold tracking-tight">
        Microphone access is blocked
      </h2>
      <p className="mt-3 mb-5 text-sm leading-relaxed text-muted-foreground">
        {mac
          ? "In System Settings → Privacy & Security → Microphone, allow Cross Recorder."
          : platform === "win32"
          ? "In Privacy & security → Microphone, allow desktop apps to access your microphone."
          : "Allow microphone access for Cross Recorder and check the input device in Sound settings."}{" "}
        Return here to continue. Restart the app if your system asks.
      </p>
      {(mac || platform === "win32") && (
        <Button disabled={opening} onClick={open}>
          Open microphone settings ↗
        </Button>
      )}
      {failed && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          Couldn’t open settings. Follow the steps above.
        </p>
      )}
    </section>
  );
}
