import { expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withPlatform } from "./testHelpers/platformMock.js";
import { getPermissionStatus, parsePermissionReport, requestAccessibilityAccess, requestDictationAccess } from "./PermissionStatus.js";

it("does not infer permission from a missing or malformed native check", () => {
  for (const invalid of ["", "null", "{}", "[]", "true", "permission", '{"screen":"yes","speech":false}']) {
    expect(parsePermissionReport(invalid)).toEqual({});
  }
});

it("returns only known OS access fields and values", () => {
  const input = { microphone: "prompt", screen: "not-granted", speech: "restricted", accessibility: "granted" };
  expect(parsePermissionReport(JSON.stringify({ ...input, private: "data" }))).toEqual(input);
});

function helpers() {
  const dir = mkdtempSync(join(tmpdir(), "permission-check-"));
  function write(name: string, script: string) {
    writeFileSync(join(dir, name), `#!/bin/sh
set -eu
${script}
`, { mode: 0o755 });
  }
  return {
    dir, write,
    read: () => withPlatform("darwin", () => getPermissionStatus(dir)),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

it("asks the helper performing each operation and ignores unrelated fields", async (context) => {
  const { read, write, remove } = helpers();
  context.onTestFinished(remove);
  write("dictation-target", `test "$*" = "--permission-status"
echo '{"accessibility":"granted","screen":"not-granted"}'`);
  write("capture-system-audio", `test "$*" = "--mic --check --permission-status"
echo '{"microphone":"prompt","screen":"granted","speech":"restricted"}'`);
  write("transcribe-audio", `test "$*" = "--permission-status"
echo '{"microphone":"denied","accessibility":"not-granted","screen":"not-granted","speech":"granted"}'`);

  expect(await read()).toEqual({
    microphone: "prompt", speech: "granted", accessibility: "granted", screen: "granted",
  });

  write("dictation-target", `# --permission-status
echo '{"accessibility":"not-granted"}'`);
  write("capture-system-audio", `# --permission-status
echo '{"microphone":"restricted","screen":"not-granted"}'`);
  write("transcribe-audio", `# --permission-status
echo '{"accessibility":"granted","screen":"granted","microphone":"granted"}'`);
  expect(await read()).toEqual({
    microphone: "restricted", screen: "not-granted", accessibility: "not-granted",
  });
});

it("does not launch legacy helpers that would read focus or start capture", async (context) => {
  const { read, write, remove, dir } = helpers();
  context.onTestFinished(remove);
  const unsafe = join(dir, "unsafe");
  for (const name of ["dictation-target", "capture-system-audio"]) {
    write(name, `touch "${unsafe}"`);
  }
  write("transcribe-audio", `# --permission-status
echo '{"accessibility":"granted","screen":"granted","speech":"denied"}'`);
  expect(await read()).toEqual({ speech: "denied" });
  expect(existsSync(unsafe)).toBe(false);
});

it("isolates failed, missing and malformed probes without manufacturing a denial", async (context) => {
  const { read, write, remove } = helpers();
  context.onTestFinished(remove);
  write("dictation-target", `# --permission-status
echo '{"accessibility":"granted"}'
exit 1`);
  write("transcribe-audio", `# --permission-status
echo malformed`);
  expect(await read()).toEqual({});
  write("capture-system-audio", `# --permission-status
echo '{"screen":"granted"}'`);
  expect(await read()).toEqual({ screen: "granted" });
});

it("never launches macOS probes on other platforms", async (context) => {
  const { dir, write, remove } = helpers();
  context.onTestFinished(remove);
  const unexpected = join(dir, "unexpected");
  write("dictation-target", `# --permission-status
touch "${unexpected}"`);
  expect(await withPlatform("linux", () => getPermissionStatus(dir))).toEqual({});
  expect(existsSync(unexpected)).toBe(false);
});

it("requests Accessibility only on demand and distinguishes invocation from grant", async (context) => {
  const { read, write, remove, dir } = helpers();
  context.onTestFinished(remove);
  const asked = join(dir, "asked");
  write("dictation-target", `case "$*" in
  --permission-status) echo '{"accessibility":"not-granted"}' ;;
  --request-accessibility) touch "${asked}"; echo requested ;;
  *) exit 1 ;;
esac`);
  const request = () => withPlatform("darwin", () => requestAccessibilityAccess(dir));
  expect(await read()).toEqual({ accessibility: "not-granted" });
  expect(await withPlatform("linux", () => requestAccessibilityAccess(dir))).toBe(false);
  expect(existsSync(asked)).toBe(false);
  expect(await request()).toBe(true);
  expect(existsSync(asked)).toBe(true);
  expect(await read()).toEqual({ accessibility: "not-granted" });
});

it("does not run old targets or report failed Accessibility requests as successful", async (context) => {
  const { write, remove, dir } = helpers();
  context.onTestFinished(remove);
  const request = () => withPlatform("darwin", () => requestAccessibilityAccess(dir));
  const unsafe = join(dir, "unsafe");
  write("dictation-target", `# --permission-status
touch "${unsafe}"`);
  expect(await request()).toBe(false);
  expect(existsSync(unsafe)).toBe(false);
  write("dictation-target", `# --request-accessibility
echo requested
exit 1`);
  expect(await request()).toBe(false);
  write("dictation-target", `# --request-accessibility
echo unexpected`);
  expect(await request()).toBe(false);
});

it.for([
  ["microphone", "capture-system-audio", "--mic --check --request-microphone", "--mic --check --permission-status"],
  ["speech", "transcribe-audio", "--request-speech-access", "--permission-status"],
] as const)("requests %s only through its dedicated selector and rechecks separately", async ([kind, name, request, status], context) => {
  const { dir, write, read, remove } = helpers();
  context.onTestFinished(remove);
  const asked = join(dir, "asked");
  write(name, `case "$*" in
  "${status}") echo '{"${kind}":"prompt"}' ;;
  "${request}") touch "${asked}"; echo requested ;;
  *) exit 1 ;;
esac`);
  expect(await withPlatform("linux", () => requestDictationAccess(kind, dir))).toBe(false);
  expect(await read()).toEqual({ [kind]: "prompt" });
  expect(existsSync(asked)).toBe(false);
  expect(await withPlatform("darwin", () => requestDictationAccess(kind, dir))).toBe(true);
  expect(existsSync(asked)).toBe(true);
  expect(await read()).toEqual({ [kind]: "prompt" });
});

it("does not run older helpers or accept errors and unexpected request output", async (context) => {
  const { dir, write, remove } = helpers();
  context.onTestFinished(remove);
  const unsafe = join(dir, "unsafe");
  const request = (kind: "microphone" | "speech") => withPlatform("darwin", () => requestDictationAccess(kind, dir));
  expect(await request("microphone")).toBe(false);
  for (const name of ["capture-system-audio", "transcribe-audio"]) {
    write(name, `# --permission-status --check
touch "${unsafe}"`);
  }
  expect(await request("microphone")).toBe(false);
  expect(await request("speech")).toBe(false);
  expect(existsSync(unsafe)).toBe(false);
  write("capture-system-audio", `# --request-microphone
echo requested
exit 1`);
  write("transcribe-audio", `# --request-speech-access
echo granted`);
  expect(await request("microphone")).toBe(false);
  expect(await request("speech")).toBe(false);
});
