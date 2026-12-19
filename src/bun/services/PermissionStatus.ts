import { execFile } from "node:child_process";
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

// Resolve only an already-built helper relative to our own code. In particular
// the older --check commands may prompt for access, so never fall back to them.
export function getPermissionStatus(): Promise<PermissionReport> {
  if (process.platform !== "darwin") return Promise.resolve({});
  const dir = import.meta.dir ?? import.meta.dirname;
  const helper = path.resolve(dir,
    path.basename(dir) === "services" ? "../../../build/native" : "../native",
    "transcribe-audio");
  return new Promise((resolve) => {
    execFile(helper, ["--permission-status"], { timeout: 2500, maxBuffer: 4096 }, (error, stdout) => {
      resolve(error ? {} : parsePermissionReport(stdout));
    });
  });
}
