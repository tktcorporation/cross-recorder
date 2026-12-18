import { useEffect, useState } from "react";
import { Button } from "../ui/button.js";

export function CopyText({ label, text }: { label: string; text: string }) {
  const [feedback, setFeedback] = useState<{ text: string; status: "copied" | "failed" } | null>(null);
  const copyStatus = feedback?.text === text ? feedback.status : "idle";

  useEffect(() => {
    if (feedback?.status !== "copied") return;
    const timeout = setTimeout(() => setFeedback(null), 3000);
    return () => clearTimeout(timeout);
  }, [feedback]);

  const copy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ text, status: "copied" });
    } catch {
      setFeedback({ text, status: "failed" });
    }
  };

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-playback"
        onClick={copy}
      >
        <span aria-live="polite">{copyStatus === "copied" ? "Copied" : label}</span>
      </Button>
      {copyStatus === "failed" && (
        <label className="w-full text-xs text-muted-foreground">
          Clipboard unavailable. Select and copy the text below.
          <textarea
            readOnly
            value={text}
            onFocus={(event) => event.currentTarget.select()}
            className="mt-1 block w-full rounded border border-border bg-background p-2 text-foreground"
          />
        </label>
      )}
    </>
  );
}
