import { constants } from "node:fs";
import { mkdir, open, rename, rm, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import pkg from "../../../package.json" with { type: "json" };

const limit = 100;
type Sample = [sent: number] | [sent: number, changed: number];
type Stats = { count: number; median: number; p95?: number };
export type DictationTiming = {
  sent: Stats & { last: number };
  changed?: Stats & { last?: number };
  resetFailed?: true;
};

function valid(ms: number) {
  return Number.isFinite(ms) && ms >= 0 && ms <= 300_000;
}

function isSample(row: unknown): row is Sample {
  return Array.isArray(row) && (row.length === 1 || row.length === 2) &&
    row.every(ms => Number.isInteger(ms) && valid(ms)) &&
    (row.length === 1 || (row[1] >= row[0] && row[1] <= row[0] + 2_000));
}

function stats(values: number[]): Stats | undefined {
  values.sort((a, b) => a - b);
  const count = values.length;
  const lower = values[Math.floor((count - 1) / 2)];
  const upper = values[Math.floor(count / 2)];
  if (lower === undefined || upper === undefined) return;
  return {
    count,
    median: Math.round((lower + upper) / 2),
    ...(count >= 20 && { p95: values[Math.ceil(count * 0.95) - 1] }),
  };
}

// The cache is disposable. Never trust a file to allocate memory or add
// arbitrary fields to the next write, even if its version matches.
async function load(handle: FileHandle): Promise<Sample[]> {
  const stat = await handle.stat();
  if (!stat.isFile() || stat.size > 4096) return [];
  const bytes = Buffer.alloc(stat.size);
  if ((await handle.read(bytes)).bytesRead !== stat.size) return [];
  const data: unknown = JSON.parse(bytes.toString("utf8"));
  return Array.isArray(data) && data.length === 2 && data[0] === pkg.version &&
    Array.isArray(data[1]) && data[1].length <= limit && data[1].every(isSample)
    ? data[1] : [];
}

export class DictationLatency {
  private samples: Sample[] = [];
  private revision = 0;
  private resetFailed = false;
  private pending = Promise.resolve();

  constructor(private readonly file?: string) {
    if (!file) return;
    const input = open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    this.pending = input.then(handle => load(handle).finally(() => handle.close())).then(previous => {
      if (this.revision === 0) this.samples = previous.concat(this.samples).slice(-limit);
    }, (error: NodeJS.ErrnoException) => {
      if (error?.code !== "ENOENT") console.warn("[Dictation] Could not load local timings.");
    });
  }

  get generation() { return this.revision; }

  get flushed() { return this.pending; }

  record(sentMs: number, changedMs?: number) {
    if (!valid(sentMs)) return;
    const sent = Math.round(sentMs);
    this.samples.push(changedMs !== undefined && valid(changedMs) && changedMs >= sentMs && changedMs - sentMs <= 2_000
      ? [sent, Math.round(changedMs)] : [sent]);
    if (this.samples.length > limit) this.samples.shift();
    this.save();
  }

  summary(): DictationTiming | undefined {
    const rows = this.samples;
    const last = rows.at(-1);
    const sent = stats(rows.map(row => row[0]));
    if (!last || !sent) return;
    const changed = stats(rows.flatMap(row => row.length === 2 ? [row[1]] : []));
    return {
      sent: { ...sent, last: last[0] },
      ...(this.resetFailed && { resetFailed: true }),
      ...(changed && {
        changed: { ...changed, ...(last.length === 2 && { last: last[1] }) },
      }),
    };
  }

  clear() {
    this.revision++;
    const file = this.file;
    if (!file) {
      this.samples = [];
      return;
    }
    // Keep the reset available until the disk copy is gone. A paste that
    // arrives during deletion belongs to the next set, even at the same ms.
    const removed = new Set(this.samples);
    this.pending = this.pending.then(() => rm(file, { force: true })).then(() => {
      this.samples = this.samples.filter(row => !removed.has(row));
      this.resetFailed = false;
    }, () => {
      this.resetFailed = true;
    });
  }

  // Never wait for disk on delivery. Order writes with resets so an earlier
  // paste cannot repopulate the cache after the user clears it.
  private save() {
    const file = this.file;
    if (!file) return;
    const revision = this.revision;
    this.pending = this.pending.then(async () => {
      if (revision !== this.revision) return;
      const data = JSON.stringify([pkg.version, this.samples]);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      const temporary = file + "." + crypto.randomUUID();
      const output = await open(temporary, "wx", 0o600);
      await output.writeFile(data).finally(() => output.close())
        .then(() => rename(temporary, file))
        .finally(() => rm(temporary, { force: true }));
    }).catch(() => console.warn("[Dictation] Could not update local timings."));
  }
}

export const dictationLatency = new DictationLatency(process.platform === "darwin"
  ? join(homedir(), "Library", "Caches", "dev.crossrecorder.app", "dictation-timing.json")
  : undefined);
