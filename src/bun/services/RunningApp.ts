import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { posix } from "node:path";
import { Effect } from "effect";

const bunDirectory = "/Contents/Resources/app/bun";

// Electrobun puts the running entry point here. A bundle ID lookup could
// reveal a different installation when Spotlight found multiple copies.
export function runningAppBundle(directory: string | undefined): string | null {
  if (!directory?.startsWith("/") || !directory.endsWith(bunDirectory)) return null;
  if (directory.includes("\0") || posix.normalize(directory) !== directory) return null;
  const bundle = directory.slice(0, -bunDirectory.length);
  return posix.extname(bundle) === ".app" ? bundle : null;
}

// Only the packaged helper can verify the launcher and observe its exit.
export function createAppRestart(quitWhenIdle: () => boolean, directory = import.meta.dir ?? import.meta.dirname) {
  if (process.platform !== "darwin") return;
  const bundle = runningAppBundle(directory);
  if (!bundle) return;
  const helper = posix.resolve(directory, "../native/status-item");
  if (!existsSync(helper)) return;

  let disposed = false;
  let cancel: (() => void) | undefined;
  const restart = () => {
    if (disposed || cancel) return;
    const launch = Effect.runSyncExit(Effect.sync(() => spawn(helper, ["--restart", String(process.pid), bundle], {
      detached: true, stdio: ["pipe", "pipe", "ignore"],
    })));
    if (launch._tag === "Failure") return;
    const child = launch.value;
    const stop = () => {
      if (cancel !== stop) return;
      cancel = undefined;
      clearTimeout(timeout);
      child.kill("SIGKILL");
    };
    cancel = stop;
    const timeout = setTimeout(stop, 4000);
    child.once("exit", stop);
    child.on("error", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.stdout.once("end", stop);
    let expected = "ready\n";
    let reply = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (cancel !== stop) return;
      reply += chunk;
      if (!expected.startsWith(reply)) return stop();
      if (reply !== expected) return;
      if (expected === "ready\n") {
        expected = "armed\n";
        reply = "";
        child.stdin.end("restart\n");
        return;
      }
      // Native quit can terminate this process before returning to JS.
      // Detach only after acknowledgement and cancel if shutdown is refused.
      clearTimeout(timeout);
      cancel = undefined;
      child.unref();
      const quit = Effect.runSyncExit(Effect.sync(quitWhenIdle));
      if (quit._tag === "Failure" || !quit.value) child.kill("SIGKILL");
      else disposed = true;
    });
  };

  return {
    get available() { return !disposed && !cancel; },
    restart,
    dispose() {
      disposed = true;
      cancel?.();
    },
  };
}

export async function revealRunningApp(): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  const bundle = runningAppBundle(import.meta.dir ?? import.meta.dirname);
  if (!bundle) return false;
  return new Promise((resolve) => {
    execFile("/usr/bin/open", ["-R", bundle], { timeout: 5000 }, (error) => resolve(!error));
  });
}
