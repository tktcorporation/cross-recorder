import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopControlsService } from "./DesktopControls.js";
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

  it.for(["Fn", "Fn+Space", "Alt+I"])("timestamps only an Fn hold (%s)", async (hold, { onTestFinished }) => {
    writeFileSync(helper, `#!/bin/sh
      [ "$CROSS_RECORDER_FN_TIMING" = 1 ] || exit 1
      echo ready
      for line in down up:123456 up up:0 up:01 up:+1 up:1.5 up:1:2 up:9007199254740992; do echo "$line"; done
      read -r line
    `, { mode: 0o700 });
    const send = vi.fn();
    const monitor = new GlobeShortcut(preference, helper, send);
    onTestFinished(() => monitor.dispose());
    await monitor.setEnabled(true, { holdAccelerator: hold, handsFreeAccelerator: "F9" });
    await vi.waitFor(() => expect(send.mock.calls).toEqual([
      ["down"], hold === "Fn" ? ["up", 123456] : ["up"], ...Array(7).fill(["up"]),
    ]));
  });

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

  it("restores a legacy opt-in and keeps both choices even while disabled", async ({ onTestFinished }) => {
    writeFileSync(preference, "");
    writeFileSync(helper, `#!/bin/sh
      [ "$1" = --watch-fn ] || exit 1
      echo ready
      case "$2/$3" in
        Fn/Fn+Space) echo down ;;
        Alt+I/Control+Space) echo toggle ;;
      esac
      read -r line
    `, { mode: 0o700 });
    const send = vi.fn();
    const monitor = new GlobeShortcut(preference, helper, send);
    onTestFinished(() => monitor.dispose());
    monitor.restore();
    await monitor.ready();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith("down"));
    await monitor.setEnabled(true, { holdAccelerator: "Option+I" });
    expect(monitor.bindings).toEqual({ holdAccelerator: "Alt+I", handsFreeAccelerator: "Fn+Space" });
    expect(send.mock.calls).toEqual([["down"], ["reset"]]);
    await monitor.setEnabled(false);
    await monitor.setEnabled(false, { handsFreeAccelerator: "Ctrl+Space" });
    monitor.restore();
    expect(monitor.enabled).toBe(false);
    expect(monitor.bindings).toEqual({ holdAccelerator: "Alt+I", handsFreeAccelerator: "Control+Space" });
    await monitor.setEnabled(true);
    await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith("toggle"));
  });

  it("keeps the running helper and saved keys if a replacement fails", async ({ onTestFinished }) => {
    writeFileSync(helper, '#!/bin/sh\n[ "$2" = F9 ] || exit 1\necho ready\nread -r line\n', { mode: 0o700 });
    const send = vi.fn();
    const monitor = new GlobeShortcut(preference, helper, send);
    onTestFinished(() => monitor.dispose());
    await monitor.setEnabled(true, { holdAccelerator: "F9" });
    await expect(monitor.setEnabled(true, { holdAccelerator: "F10" })).rejects.toThrow();
    expect(monitor.enabled).toBe(true);
    expect(send).not.toHaveBeenCalled();
    monitor.dispose();
    monitor.restore();
    await monitor.ready();
    expect(monitor.enabled).toBe(true);
    expect(monitor.bindings.holdAccelerator).toBe("F9");
  });

  it("keeps the current monitor if the new pair cannot be persisted", async ({ onTestFinished }) => {
    writeFileSync(helper, '#!/bin/sh\necho ready\nread -r line\n', { mode: 0o700 });
    const send = vi.fn();
    const monitor = new GlobeShortcut(preference, helper, send);
    onTestFinished(() => monitor.dispose());
    await monitor.setEnabled(true);
    mkdirSync(preference + ".key");
    await expect(monitor.setEnabled(true, { handsFreeAccelerator: "Alt+I" })).rejects.toThrow();
    expect(monitor.bindings.handsFreeAccelerator).toBe("Fn+Space");
    expect(monitor.enabled).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not activate invalid or conflicting saved keys on startup", async () => {
    writeFileSync(preference, "");
    writeFileSync(helper, "#!/bin/sh\necho ready\nexit 0\n", { mode: 0o700 });
    const monitor = new GlobeShortcut(preference, helper, vi.fn());
    for (const holdAccelerator of ["Cmd+V", "Option+I", "Fn+Space"]) {
      writeFileSync(preference + ".key", JSON.stringify({ holdAccelerator, handsFreeAccelerator: "Fn+Space" }));
      monitor.restore(["Alt+I"]);
      expect(monitor.available).toBe(false);
      expect(monitor.enabled).toBe(false);
    }
    await monitor.setEnabled(false);
    expect(existsSync(preference)).toBe(false);
  });

  it("rejects collisions with local shortcuts in either direction", async () => {
    const service = new DesktopControlsService(join(directory, "global"), undefined,
      new GlobeShortcut(preference, helper, vi.fn()));
    service.attach({ dispose: vi.fn() }, { register: vi.fn(), unregister: vi.fn() }, vi.fn(), vi.fn(), vi.fn());
    service.setShortcutKey("recording", "Alt+I");
    for (const holdAccelerator of ["Option+I", "Cmd+V", "Fn+Space", "Cmd+Alt+Shift+M", "Cmd+Alt+Shift+P"]) {
      await expect(service.setGlobeShortcut(false, { holdAccelerator })).rejects.toThrow();
    }
    const state = await service.setGlobeShortcut(false, { holdAccelerator: "F8", handsFreeAccelerator: "Option+Z" });
    expect(state).toMatchObject({ holdAccelerator: "F8", handsFreeAccelerator: "Alt+Z", globeEnabled: false });
    expect(() => service.setShortcutKey("recording", "F8")).toThrow("different");
    expect(() => service.setShortcutKey("meeting", "Alt+Z")).toThrow("different");
    expect(() => service.setShortcutKey("pasteLast", "Option+Z")).toThrow("different");
    service.dispose();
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
