import type { Fragment } from "./search.js";

export function Highlights({ parts }: { parts: Fragment[] }) {
  return (
    <>
      {parts.map(({ text, hit }, i) =>
        hit ? (
          <mark key={i} className="rounded-sm bg-playback text-playback-foreground selection:bg-background selection:text-foreground">
            {text}
          </mark>
        ) : (
          text
        ),
      )}
    </>
  );
}
