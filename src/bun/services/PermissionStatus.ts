import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import type { Access, PermissionReport } from "../../shared/permissions.js";

function isAccess(value: unknown): value is Access {
  return value === "granted" || value === "denied" || value === "prompt" ||
    value === "not-granted" || value === "restricted" || value === "unknown";
}

export function parsePermissionReport(text: string): PermissionReport {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object") return {};
    const report: PermissionReport = {};
    for (const key of ["microphone", "speech", "accessibility", "screen"] as const) {
      const status: unknown = Reflect.get(value, key);
      if (isAccess(status)) report[key] = status;
    }
    return report;
  } catch {
    return {};
  }
}

// Bound to the app's helpers, never the launch directory or PATH. No
// on-demand build, permission request, or fallback to a recording command.
const dir = import.meta.dir ?? import.meta.dirname;
const nativeDir = path.resolve(dir,
  path.basename(dir) === "services" ? "../../../build/native" : "../native");
const statusFlag = "--permission-status";

async function runHelper(helper: string, flag: string, prefix: string[] = []): Promise<string> {
  // Older helpers ignore unknown arguments and would inspect the focused
  // field or start capture. Check the individual executable, not a version
  // file that can be stale when an update replaces only some of the helpers.
  // build-native.sh verifies this exact selector survives Swift optimization.
  const compatible = await readFile(helper).then((data) => data.includes(flag), () => false);
  if (!compatible) return "";
  return new Promise((resolve) => {
    execFile(helper, [...prefix, flag], { timeout: 2500, maxBuffer: 4096 }, (error, stdout) => {
      resolve(error ? "" : stdout.trim());
    });
  });
}

// AXIsProcessTrustedWithOptions may show its dialog later. A successful
// invocation does not mean the application has acquired Accessibility access.
export async function requestAccessibilityAccess(directory = nativeDir): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  const status = await runHelper(path.join(directory, "dictation-target"), "--request-accessibility");
  return status === "requested";
}

export async function getPermissionStatus(directory = nativeDir): Promise<PermissionReport> {
  if (process.platform !== "darwin") return {};
  const probe = (name: string, prefix?: string[]) =>
    runHelper(path.join(directory, name), statusFlag, prefix).then(parsePermissionReport);
  const [target, capture, recognizer] = await Promise.all([
    probe("dictation-target"),
    // A pre-status mic helper rejects this combination before requesting access.
    probe("capture-system-audio", ["--mic", "--check"]),
    probe("transcribe-audio"),
  ]);
  // A previous speech helper reports all four keys from its own process.
  // Only accept each permission from the executable that uses it.
  const result: PermissionReport = {};
  if (target.accessibility) result.accessibility = target.accessibility;
  if (capture.screen) result.screen = capture.screen;
  if (capture.microphone) result.microphone = capture.microphone;
  if (recognizer.speech) result.speech = recognizer.speech;
  return result;
}
