import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

const script = fileURLToPath(new URL("./sync-macos-release-secrets.mjs", import.meta.url));
const fixture = {
  APPLE_CERTIFICATE_P12_BASE64: "MAA=",
  APPLE_CERTIFICATE_PASSWORD: "fixture-password-not-for-output",
  APPLE_API_KEY_ID: "ABCDEFGHIJ",
  APPLE_API_ISSUER_ID: "00000000-0000-0000-0000-000000000000",
  APPLE_API_PRIVATE_KEY: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({
    format: "pem",
    type: "pkcs8",
  }),
};

function run(t, args, input = fixture, unsafe = false, failSecret = "") {
  const dir = mkdtempSync(join(tmpdir(), "cross-secret-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "requests");
  writeFileSync(log, "");
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.MOCK_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "api") {
  if (args[1].includes("deployment-branch-policies")) {
    console.log(JSON.stringify({total_count: 1, branch_policies: [{name: "main", type: "branch"}]}));
  } else {
    console.log(JSON.stringify({can_admins_bypass: process.env.MOCK_UNSAFE === "true", deployment_branch_policy: {protected_branches: false, custom_branch_policies: true}}));
  }
} else {
  const stdin = fs.readFileSync(0, "utf8");
  if (!stdin || args[2] === process.env.MOCK_FAIL_SECRET) {
    console.error(stdin);
    process.exit(1);
  }
}
`, { mode: 0o700 });
  const result = spawnSync(process.execPath, [script, ...args], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, PATH: dir + ":" + process.env.PATH, MOCK_LOG: log, MOCK_UNSAFE: String(unsafe), MOCK_FAIL_SECRET: failSecret },
  });
  const actions = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  return { ...result, actions };
}

test("validation never calls GitHub and does not print credentials", (t) => {
  const r = run(t, []);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.actions.length, 0);
  assert.ok(!r.stdout.includes(fixture.APPLE_CERTIFICATE_PASSWORD));
});

test("invalid bundles and unsafe environments stop before writing", (t) => {
  const invalid = run(t, ["--apply"], { ...fixture, wrongField: "unexpected" });
  assert.notEqual(invalid.status, 0);
  assert.equal(invalid.actions.length, 0);
  const unsafe = run(t, ["--apply"], fixture, true);
  assert.notEqual(unsafe.status, 0);
  assert.deepEqual(unsafe.actions.map((a) => a[0]), ["api", "api"]);
});

test("apply targets only the expected environment and never puts values in arguments", (t) => {
  const r = run(t, ["--apply"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.actions.slice(0, 2).map((a) => a.slice(-2)), [["--hostname", "github.com"], ["--hostname", "github.com"]]);
  assert.deepEqual(r.actions.slice(2), Object.keys(fixture).map(
    (name) => ["secret", "set", name, "--env", "macos-release", "--repo", "github.com/tktcorporation/cross-recorder", "--app", "actions"],
  ));
});

test("a write failure stops later writes and suppresses sensitive subprocess output", (t) => {
  const r = run(t, ["--apply"], fixture, false, "APPLE_CERTIFICATE_PASSWORD");
  assert.notEqual(r.status, 0);
  assert.equal(r.actions.length, 4);
  assert.match(r.stderr, /earlier writes may have succeeded/);
  assert.ok(!r.stderr.includes(fixture.APPLE_CERTIFICATE_PASSWORD));
});
