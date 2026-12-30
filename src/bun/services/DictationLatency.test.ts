import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pkg from "../../../package.json" with { type: "json" };
import { DictationLatency } from "./DictationLatency.js";

const directories: string[] = [];
function cache() {
  const dir = mkdtempSync(join(tmpdir(), "dictation-timing-"));
  directories.push(dir);
  return join(dir, "timing.json");
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("local dictation timing", () => {
  it("reports the first dispatch, never projecting a previous field change onto a later paste", () => {
    const log = new DictationLatency();
    expect(log.summary()).toBeUndefined();
    log.record(320.4, 333.9);
    expect(log.summary()).toEqual({
      sent: { count: 1, last: 320, median: 320 },
      changed: { count: 1, last: 334, median: 334 },
    });
    log.record(131);
    expect(log.summary()).toEqual({
      sent: { count: 2, last: 131, median: 226 },
      changed: { count: 1, median: 334 },
    });
  });

  it("uses the nearest rank separately at 20 sends and 20 observations", () => {
    const log = new DictationLatency();
    log.record(999);
    for (let i = 19; i > 0; --i) log.record(i, i + 2);
    expect(log.summary()).toEqual({
      sent: { count: 20, last: 1, median: 11, p95: 19 },
      changed: { count: 19, last: 3, median: 12 },
    });
    log.record(20, 22);
    expect(log.summary()?.changed).toEqual({ count: 20, last: 22, median: 13, p95: 21 });
    for (let i = 0; i < 100; ++i) log.record(i);
    expect(log.summary()).toEqual({ sent: { count: 100, last: 99, median: 50, p95: 94 } });
  });

  it("discards implausible times without losing trustworthy sends", () => {
    const log = new DictationLatency();
    for (const value of [-1, 300_001, NaN, Infinity]) log.record(value);
    expect(log.summary()).toBeUndefined();
    for (const value of [99, 2101, Infinity, NaN]) log.record(100, value);
    expect(log.summary()).toEqual({ sent: { count: 4, last: 100, median: 100 } });
  });

  it("restores only bounded durations for this version, even if a new result arrives during load", async () => {
    const file = cache();
    const first = new DictationLatency(file);
    first.record(200.6, 215);
    first.record(225);
    await first.flushed;
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([pkg.version, [[201, 215], [225]]]);
    const second = new DictationLatency(file);
    second.record(300);
    await second.flushed;
    expect(second.summary()?.sent).toEqual({ last: 300, count: 3, median: 225 });
    expect(second.summary()?.changed).toEqual({ count: 1, median: 215 });
    const final = new DictationLatency(file);
    await final.flushed;
    expect(final.summary()).toEqual(second.summary());
  });

  it("clears delayed loads and pending writes without clearing subsequent samples", async () => {
    const file = cache();
    writeFileSync(file, JSON.stringify([pkg.version, [[50]]]));
    const log = new DictationLatency(file);
    log.record(40, 45);
    const generation = log.generation;
    log.clear();
    expect(log.generation).not.toBe(generation);
    await log.flushed;
    expect(log.summary()).toBeUndefined();
    expect(existsSync(file)).toBe(false);
    log.record(15);
    log.clear();
    log.record(15);
    await log.flushed;
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([pkg.version, [[15]]]);
    expect(readdirSync(dirname(file))).toEqual(["timing.json"]);
  });

  it("keeps a failed reset visible and retryable until the disk copy is gone", async () => {
    const file = cache();
    const log = new DictationLatency(file);
    log.record(42);
    await log.flushed;
    // Blocking the file path works even when tests run as root.
    renameSync(file, file + ".saved");
    mkdirSync(file);
    log.clear();
    await log.flushed;
    expect(log.summary()).toEqual({ sent: { last: 42, median: 42, count: 1 }, resetFailed: true });
    rmSync(file, { recursive: true });
    renameSync(file + ".saved", file);
    log.clear();
    await log.flushed;
    expect(log.summary()).toBeUndefined();
    expect(existsSync(file)).toBe(false);
    log.record(1);
    await log.flushed;
    expect(log.summary()).not.toHaveProperty("resetFailed");
  });

  it.each([
    ["old", [[91]]],
    [pkg.version, [[190, 100]]],
    [pkg.version, [[100, 200, "discard"]]],
    [pkg.version, Array.from({ length: 101 }, () => [42])],
    [pkg.version, [["x".repeat(5000)]]],
  ])("ignores incompatible or invalid cache %#", async (version, rows) => {
    const file = cache();
    writeFileSync(file, JSON.stringify([version, rows]));
    const log = new DictationLatency(file);
    await log.flushed;
    expect(log.summary()).toBeUndefined();
  });

  it("keeps in-memory results and never prints arbitrary file contents on cache failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const file = cache();
    writeFileSync(file, "sensitive cache contents");
    const log = new DictationLatency(file);
    await log.flushed;
    expect(log.summary()).toBeUndefined();
    const blocked = new DictationLatency(join(file, "not-a-directory"));
    blocked.record(110);
    await blocked.flushed;
    expect(blocked.summary()?.sent.last).toBe(110);
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("sensitive");
    expect(JSON.stringify(warn.mock.calls)).not.toContain(file);
  });
});
