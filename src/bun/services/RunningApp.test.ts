import { expect, it } from "vitest";
import { withPlatform } from "./testHelpers/platformMock.js";
import { revealRunningApp, runningAppBundle } from "./RunningApp.js";

it.each([
  "/Applications/Cross Recorder.app",
  "/Users/me/Downloads/Cross Recorder (2).app",
  "/Volumes/Installer.app/Renamed.app",
])("locates the actual running copy at %s", (app) => {
  expect(runningAppBundle(app + "/Contents/Resources/app/bun")).toBe(app);
});

it.each([
  undefined,
  "/Users/me/cross-recorder/src/bun/services",
  "Cross Recorder.app/Contents/Resources/app/bun",
  "/Applications/Other/Contents/Resources/app/bun",
  "/Applications/Cross Recorder.app/Contents/Resources/app/native",
])("rejects an unrecognized runtime location %s", (directory) => {
  expect(runningAppBundle(directory)).toBeNull();
});

it("returns unavailable when run from the source tree", async () => {
  expect(await withPlatform("darwin", () => revealRunningApp())).toBe(false);
  expect(await withPlatform("linux", () => revealRunningApp())).toBe(false);
});
