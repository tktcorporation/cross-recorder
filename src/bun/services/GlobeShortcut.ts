import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_HOLD, DEFAULT_HANDS_FREE, normalizeDictationShortcut } from "../../shared/shortcuts.js";
import type { GlobeGesture } from "../../shared/types.js";

type Bindings = { holdAccelerator: string; handsFreeAccelerator: string };
const defaults: Bindings = { holdAccelerator: DEFAULT_HOLD, handsFreeAccelerator: DEFAULT_HANDS_FREE };

function normalize(keys: Bindings, taken: (string | undefined)[]): Bindings {
  const holdAccelerator = normalizeDictationShortcut(keys.holdAccelerator, "hold");
  const handsFreeAccelerator = normalizeDictationShortcut(keys.handsFreeAccelerator, "handsFree");
  if (!holdAccelerator || !handsFreeAccelerator) {
    throw new Error("Invalid dictation shortcut. Choose a different key combination.");
  }
  if (holdAccelerator === handsFreeAccelerator || taken.includes(holdAccelerator) || taken.includes(handsFreeAccelerator)) {
    throw new Error("Shortcuts must be different.");
  }
  return { holdAccelerator, handsFreeAccelerator };
}

// Keep the opt-in marker independent of the key choices, including for old Fn users.
export class GlobeShortcut {
  private stop?: () => void;
  private starting?: Promise<void>;
  private candidate?: Bindings;
  private cancelStart?: () => void;
  private keys = defaults;
  private invalidSavedKeys = false;
  available = true;

  constructor(
    private readonly preference: string,
    private readonly helper: string | null,
    private readonly send: (event: GlobeGesture, releaseMicros?: number) => void,
  ) {}

  get enabled() { return Boolean(this.stop); }
  get bindings() { return this.keys; }

  uses(chord: string) {
    return [this.keys, this.candidate].some((keys) =>
      keys?.holdAccelerator === chord || keys?.handsFreeAccelerator === chord);
  }

  restore(taken: (string | undefined)[] = []) {
    const path = this.preference + ".key";
    this.keys = defaults;
    this.invalidSavedKeys = false;
    this.available = true;
    try {
      if (existsSync(path)) this.keys = normalize(JSON.parse(readFileSync(path, "utf8")), taken);
    } catch {
      // Do not silently activate a different shortcut if a saved pair is invalid.
      this.invalidSavedKeys = true;
      this.available = false;
      return;
    }
    if (existsSync(this.preference)) void this.setEnabled(true);
  }

  private persist(keys: Bindings, enabled: boolean) {
    const path = this.preference + ".key";
    const temporary = path + "." + crypto.randomUUID();
    const changed = (enabled && this.invalidSavedKeys) || keys.holdAccelerator !== this.keys.holdAccelerator ||
      keys.handsFreeAccelerator !== this.keys.handsFreeAccelerator;
    const newMarker = enabled && !existsSync(this.preference);
    if (changed || newMarker) mkdirSync(dirname(path), { recursive: true });
    if (newMarker) writeFileSync(this.preference, "", { flag: "wx", mode: 0o600 });
    try {
      if (changed) {
        writeFileSync(temporary, JSON.stringify(keys), { mode: 0o600, flag: "wx" });
        renameSync(temporary, path);
        this.invalidSavedKeys = false;
      }
      if (!enabled) rmSync(this.preference, { force: true });
    } catch (error) {
      if (newMarker) rmSync(this.preference, { force: true });
      if (changed) rmSync(temporary, { force: true });
      throw error;
    }
  }

  async ready() {
    await this.starting;
  }

  async setEnabled(enabled: boolean, changes: Partial<Bindings> = {}, taken: (string | undefined)[] = []) {
    if (typeof enabled !== "boolean") throw new Error("Invalid shortcut setting.");
    const keys = normalize({
      holdAccelerator: changes.holdAccelerator === undefined ? this.keys.holdAccelerator : changes.holdAccelerator,
      handsFreeAccelerator: changes.handsFreeAccelerator === undefined ? this.keys.handsFreeAccelerator : changes.handsFreeAccelerator,
    }, taken);
    if (!enabled) {
      this.persist(keys, false);
      this.dispose();
      this.keys = keys;
      this.available = true;
      return;
    }
    if (this.starting) throw new Error("Shortcut setup in progress. Please try again.");
    if (this.enabled && keys.holdAccelerator === this.keys.holdAccelerator &&
        keys.handsFreeAccelerator === this.keys.handsFreeAccelerator) return;
    const helper = this.helper;
    const replacing = this.enabled;
    if (!helper || !existsSync(helper)) {
      if (replacing) throw new Error("Could not change dictation shortcuts.");
      this.available = false;
      return;
    }
    this.candidate = keys;
    this.starting = this.launch(helper, keys);
    await this.starting;
    if (replacing && this.keys !== keys) throw new Error("Could not change dictation shortcuts.");
  }

  private launch(helper: string, keys: Bindings) {
    return new Promise<void>((resolve) => {
      const child = spawn(helper, ["--watch-fn", keys.holdAccelerator, keys.handsFreeAccelerator],
        { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, CROSS_RECORDER_FN_TIMING: "1" } });
      const lines = createInterface({ input: child.stdout });
      const finishStart = () => {
        this.cancelStart = undefined;
        this.starting = undefined;
        this.candidate = undefined;
        clearTimeout(timer);
        resolve();
      };
      const stop = () => {
        const active = this.stop === stop;
        if (!active && this.cancelStart !== stop) return;
        // close() can synchronously emit another close event.
        if (active) this.stop = undefined;
        else finishStart();
        this.available = this.enabled;
        lines.close();
        child.kill();
        if (active) this.send("reset");
      };
      this.cancelStart = stop;
      const timer = setTimeout(stop, 4000);
      child.once("error", stop);
      child.once("exit", stop);
      lines.once("close", stop);
      lines.on("line", (line) => {
        if (line === "ready" && this.cancelStart === stop) {
          try {
            this.persist(keys, true);
          } catch {
            stop();
            return;
          }
          // A rejected edit must leave the old helper and its bindings intact.
          this.stop?.();
          this.keys = keys;
          this.stop = stop;
          this.available = true;
          finishStart();
        } else if (this.stop === stop && line.startsWith("up:")) {
          // A missing or malformed timestamp must never leave the microphone running.
          const micros = Number(line.slice(3));
          if (keys.holdAccelerator === "Fn" && Number.isSafeInteger(micros) && micros > 0 && line === `up:${micros}`) {
            this.send("up", micros);
          } else this.send("up");
        } else if (this.stop === stop && (line === "down" || line === "up" || line === "toggle" ||
            line === "lock" || line === "reset")) {
          this.send(line);
        }
      });
    }).catch(() => {
      this.available = this.enabled;
      this.candidate = undefined;
      this.starting = undefined;
    });
  }

  dispose() {
    this.cancelStart?.();
    this.stop?.();
  }
}
