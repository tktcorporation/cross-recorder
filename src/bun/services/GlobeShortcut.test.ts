import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GlobeShortcut } from "./GlobeShortcut.js";

describe.skipIf(process.platform === "win32")("Globe monitor", () => {
  let directory: string;
  let preference: string;
  let helper: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "globe-test-"));
    preference = join(directory, "enabled");
    helper = join(directory, "helper");
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it("persists only after handshake and resets on shutdown", async ({ onTestFinished }) => {
    writeFileSync(helper, '#!/bin/sh\necho down\necho ready\necho down\necho other\necho lock\necho up\nread -r line\n', { mode: 0o700 });
    const send = vi.fn();
    const monitor = new GlobeShortcut(preference, helper, send);
    onTestFinished(() => monitor.dispose());
    monitor.restore();
    expect(monitor.enabled).toBe(false);
    await monitor.setEnabled(true);
    expect(existsSync(preference)).toBe(true);
    await vi.waitFor(() => expect(send.mock.calls).toEqual([["down"], ["lock"], ["up"]]));
    monitor.dispose();
    expect(send).toHaveBeenLastCalledWith("reset");
    monitor.restore();
    await monitor.ready();
    expect(monitor.enabled).toBe(true);
    await monitor.setEnabled(false);
    expect(existsSync(preference)).toBe(false);
    expect(monitor.enabled).toBe(false);
  });

  it("reports unavailable on denied restore and allows removal", async () => {
    writeFileSync(helper, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    writeFileSync(preference, "");
    const monitor = new GlobeShortcut(preference, helper, vi.fn());
    monitor.restore();
    await monitor.ready();
    expect(monitor.enabled).toBe(false);
    expect(monitor.available).toBe(false);
    await monitor.setEnabled(false);
    expect(existsSync(preference)).toBe(false);
  });
});
