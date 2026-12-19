import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const updateFile = "stable-macos-arm64-CrossRecorder.app.tar.zst";

export function assertUpdateMetadata(manifest, checksum, version) {
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.identifier, "dev.crossrecorder.app");
  assert.equal(manifest.version, version);
  assert.equal(manifest.channel, "stable");
  assert.equal(manifest.platform, "macos");
  assert.equal(manifest.arch, "arm64");
  assert.equal(manifest.artifact.file, updateFile);
  assert.match(manifest.hash, /^[a-z0-9]{1,13}$/);
  assert.equal(checksum.hash, manifest.hash);
  assert.match(checksum.tarSha256, /^[a-f0-9]{64}$/);
  assert.ok(Number.isSafeInteger(checksum.tarSize) && checksum.tarSize > 0, "Invalid update tar size");
}

export async function verifyUpdateTar(tar, checksum) {
  assert.equal(statSync(tar).size, checksum.tarSize, "Update tar size differs from published metadata");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(tar)) hash.update(chunk);
  assert.equal(hash.digest("hex"), checksum.tarSha256, "Update tar digest differs from published metadata");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tarPath] = process.argv.slice(2);
  const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
  const manifest = readJson("artifacts/stable-macos-arm64-update.json");
  const checksum = readJson("artifacts/stable-macos-arm64-checksum.json");
  assertUpdateMetadata(manifest, checksum, readJson("package.json").version);
  if (tarPath) await verifyUpdateTar(tarPath, checksum);
}
