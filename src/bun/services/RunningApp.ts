import { execFile } from "node:child_process";

const bunDirectory = "/Contents/Resources/app/bun";

// Electrobun puts the running entry point here. A bundle ID lookup could
// reveal a different installation when Spotlight found multiple copies.
export function runningAppBundle(directory: string | undefined): string | null {
  if (!directory?.startsWith("/") || !directory.endsWith(bunDirectory)) return null;
  const bundle = directory.slice(0, -bunDirectory.length);
  return bundle.endsWith(".app") ? bundle : null;
}

export async function revealRunningApp(): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  const bundle = runningAppBundle(import.meta.dir ?? import.meta.dirname);
  if (!bundle) return false;
  return new Promise((resolve) => {
    execFile("/usr/bin/open", ["-R", bundle], { timeout: 5000 }, (error) => resolve(!error));
  });
}
