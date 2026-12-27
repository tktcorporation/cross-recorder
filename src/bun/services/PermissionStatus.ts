import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import type { Access, DictationAccessKind, PermissionReport } from "../../shared/permissions.js";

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

// Bound to the app's helpers, never the launch directory or PATH.
// No on-demand build or fallback to a recording command.
const dir = import.meta.dir ?? import.meta.dirname;
const nativeDir = path.resolve(dir,
  path.basename(dir) === "services" ? "../../../build/native" : "../native");
const statusFlag = "--permission-status";
// Leave room for the reply before the renderer's 30 s RPC timeout.
const promptTimeout = 24_000;

async function runHelper(helper: string, flag: string, prefix: string[] = [], timeout = 2500): Promise<string> {
  // Older helpers ignore unknown arguments and would inspect the focused
  // field or start capture. Check the individual executable, not a version
  // file that can be stale when an update replaces only some of the helpers.
  // build-native.sh verifies this exact selector survives Swift optimization.
  const compatible = await readFile(helper).then((data) => data.includes(flag), () => false);
  if (!compatible) return "";
  return new Promise((resolve) => {
    execFile(helper, [...prefix, flag], { timeout, killSignal: "SIGKILL", maxBuffer: 4096 }, (error, stdout) => {
      resolve(error ? "" : stdout.trim());
    });
  });
}

// A completed request can include a denial. Only a fresh status check
// describes the decision made by macOS.
export async function requestDictationAccess(kind: DictationAccessKind, directory = nativeDir): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  if (kind === "microphone") {
    const status = await runHelper(path.join(directory, "capture-system-audio"),
      "--request-microphone", ["--mic", "--check"], promptTimeout);
    return status === "requested";
  }
  if (kind === "speech") {
    const status = await runHelper(path.join(directory, "transcribe-audio"),
      "--request-speech-access", [], promptTimeout);
    return status === "requested";
  }
  return false;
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
