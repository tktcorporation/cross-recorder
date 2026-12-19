import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertUpdateMetadata, updateFile, verifyUpdateTar } from "./macos-update-integrity.mjs";

const version = "0.17.1";
const bytes = "sample update bytes";
const manifest = {
  schemaVersion: 1, identifier: "dev.crossrecorder.app", version,
  channel: "stable", platform: "macos", arch: "arm64", hash: "123abc",
  artifact: { file: updateFile },
};
const checksum = {
  hash: manifest.hash, tarSize: Buffer.byteLength(bytes),
  tarSha256: createHash("sha256").update(bytes).digest("hex"),
};

test("accepts matching metadata, rejects drift and unexpected paths", () => {
  assertUpdateMetadata(manifest, checksum, version);
  assert.throws(() => assertUpdateMetadata({ ...manifest, artifact: { file: "../unsigned.tar.zst" } }, checksum, version));
  assert.throws(() => assertUpdateMetadata({ ...manifest, identifier: "other.app" }, checksum, version));
  assert.throws(() => assertUpdateMetadata(manifest, { ...checksum, hash: "different" }, version));
  assert.throws(() => assertUpdateMetadata(manifest, checksum, "9.9.9"));
});

test("accepts the exact tar and rejects size and same-length byte changes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cross-update-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tar = join(dir, "update.tar");
  writeFileSync(tar, bytes);
  await verifyUpdateTar(tar, checksum);
  await assert.rejects(verifyUpdateTar(tar, { ...checksum, tarSize: 1 }), /size differs/);
  writeFileSync(tar, bytes.replace("sample", "tamper"));
  await assert.rejects(verifyUpdateTar(tar, checksum), /digest differs/);
});
