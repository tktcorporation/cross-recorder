#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createPrivateKey } from "node:crypto";

const hostname = "github.com";
const repo = "tktcorporation/cross-recorder";
const environment = "macos-release";
const secretNames = [
  "APPLE_CERTIFICATE_P12_BASE64",
  "APPLE_CERTIFICATE_PASSWORD",
  "APPLE_API_KEY_ID",
  "APPLE_API_ISSUER_ID",
  "APPLE_API_PRIVATE_KEY",
];
const path = `repos/${repo}/environments/${environment}`;
const writesRequested = process.argv.length === 3 && process.argv[2] === "--apply";
if (process.argv.length !== 2 && !writesRequested) {
  console.error("Usage: node scripts/sync-macos-release-secrets.mjs [--apply] < credentials.json");
  process.exit(2);
}

function parseCredentials() {
  let data;
  try {
    data = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    throw new Error("Expected a credentials JSON object on stdin.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected a credentials JSON object.");
  if (Object.keys(data).some((name) => !secretNames.includes(name))) throw new Error("Unexpected field in credentials JSON.");
  for (const name of secretNames) {
    if (typeof data[name] !== "string" || !data[name].trim() ||
        Buffer.byteLength(data[name], "utf8") > 48 * 1024 || data[name].includes("\u0000")) {
      throw new Error(`Required value missing or invalid: ${name}`);
    }
  }
  const p12 = data.APPLE_CERTIFICATE_P12_BASE64;
  if (Buffer.from(p12, "base64").toString("base64") !== p12 || Buffer.from(p12, "base64")[0] !== 0x30) {
    throw new Error("Expected canonical single-line Base64 for the PKCS#12 file.");
  }
  if (!/^[A-Z0-9]{10}$/.test(data.APPLE_API_KEY_ID) ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(data.APPLE_API_ISSUER_ID)) {
    throw new Error("Invalid App Store Connect Key ID or Issuer ID format.");
  }
  try {
    const pem = data.APPLE_API_PRIVATE_KEY;
    if (!pem.startsWith("-----BEGIN PRIVATE KEY-----") ||
        createPrivateKey(pem).asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error();
  } catch {
    throw new Error("Expected an unencrypted App Store Connect P-256 private key (.p8).");
  }
  return data;
}

function gh(args, input) {
  const result = spawnSync("gh", args, { input, encoding: "utf8" });
  if (result.error || result.status !== 0) throw new Error("GitHub CLI request failed.");
  return result.stdout;
}

try {
  const credentials = parseCredentials();
  if (!writesRequested) {
    console.log("Credential formats validated; nothing written.");
  } else {
    const env = JSON.parse(gh(["api", path, "--hostname", hostname]));
    const branch = env.deployment_branch_policy;
    const policy = JSON.parse(gh(["api", `${path}/deployment-branch-policies?per_page=100`, "--hostname", hostname]));
    if (env.can_admins_bypass !== false || !branch?.custom_branch_policies || branch.protected_branches !== false ||
        policy.total_count !== 1 || policy.branch_policies?.[0]?.name !== "main" || policy.branch_policies[0].type !== "branch") {
      throw new Error("Refusing to write: expected the main-only signing environment with admin bypass disabled.");
    }
    for (const name of secretNames) {
      try {
        gh(["secret", "set", name, "--env", environment, "--repo", `${hostname}/${repo}`, "--app", "actions"], credentials[name]);
      } catch {
        throw new Error(`Stopped at ${name}; earlier writes may have succeeded. Rerun with the same complete bundle after correcting access.`);
      }
      console.log(`Registered: ${name}`);
    }
  }
} catch (error) {
  console.error(error instanceof SyntaxError ? "GitHub returned invalid JSON." : error.message);
  process.exitCode = 1;
}
