import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { GlobeGesture } from "../../shared/types.js";

// Keep a single opt-in monitor alive independently of the recorder window.
// A helper that cannot install the tap must not appear enabled in Settings.
export class GlobeShortcut {
  private stop?: () => void;
  private starting?: Promise<void>;
  enabled = false;
  available = true;

  constructor(
    private readonly preference: string,
    private readonly helper: string | null,
    private readonly send: (event: GlobeGesture) => void,
  ) {}

  restore() {
    if (existsSync(this.preference)) void this.setEnabled(true);
  }

  async ready() {
    await this.starting;
  }

  async setEnabled(enabled: boolean) {
    if (!enabled) {
      this.dispose();
      rmSync(this.preference, { force: true });
      this.available = true;
      return;
    }
    if (this.enabled || this.starting) return this.starting;
    const helper = this.helper;
    if (!helper || !existsSync(helper)) {
      this.available = false;
      return;
    }
    this.starting = new Promise<void>((resolve) => {
      const child = spawn(helper, ["--watch-fn"], { stdio: ["pipe", "pipe", "ignore"] });
      const lines = createInterface({ input: child.stdout });
      const stop = () => {
        if (this.stop !== stop) return;
        this.stop = undefined;
        this.starting = undefined;
        clearTimeout(timer);
        lines.close();
        child.kill();
        const reset = this.enabled;
        this.enabled = false;
        this.available = false;
        resolve();
        if (reset) this.send("reset");
      };
      this.stop = stop;
      const timer = setTimeout(stop, 4000);
      child.once("error", stop);
      child.once("exit", stop);
      lines.once("close", stop);
      lines.on("line", (line) => {
        if (this.stop !== stop) return;
        if (line === "ready" && !this.enabled) {
          try {
            if (!existsSync(this.preference)) {
              mkdirSync(dirname(this.preference), { recursive: true });
              writeFileSync(this.preference, "", { flag: "wx", mode: 0o600 });
            }
          } catch {
            stop();
            return;
          }
          clearTimeout(timer);
          this.enabled = true;
          this.available = true;
          resolve();
        } else if (this.enabled && (line === "down" || line === "up" || line === "lock" || line === "reset")) {
          this.send(line);
        }
      });
    }).catch(() => {
      this.available = false;
      this.starting = undefined;
    });
    return this.starting;
  }

  dispose() {
    this.stop?.();
  }
}
