import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkBundle, isNewer, minimumVersions } from "./check-macos-min-version.mjs";

// A 64-bit Mach-O header with a single version load command.
function macho(major, minor, command = 0x32) {
  const data = Buffer.alloc(32 + 24);
  data.writeUInt32LE(0xfeedfacf, 0);
  data.writeUInt32LE(1, 16);
  data.writeUInt32LE(command, 32);
  data.writeUInt32LE(24, 36);
  data.writeUInt32LE((major << 16) | (minor << 8), command === 0x32 ? 44 : 40);
  return data;
}

function fat(...slices) {
  const header = Buffer.alloc(8 + slices.length * 20);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(slices.length, 4);
  let offset = header.length;
  slices.forEach((slice, i) => {
    header.writeUInt32BE(offset, 16 + i * 20);
    header.writeUInt32BE(slice.length, 20 + i * 20);
    offset += slice.length;
  });
  return Buffer.concat([header, ...slices]);
}

function bundle(t, files) {
  const root = mkdtempSync(join(tmpdir(), "cross-minos-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "Contents", "MacOS"), { recursive: true });
  for (const [name, data] of Object.entries(files)) writeFileSync(join(root, "Contents", "MacOS", name), data);
  return root;
}

test("reads both version load commands and every fat slice", () => {
  assert.deepEqual(minimumVersions(macho(14, 0)), ["14.0"]);
  assert.deepEqual(minimumVersions(macho(10, 15, 0x24)), ["10.15"]);
  assert.deepEqual(minimumVersions(fat(macho(11, 0), macho(26, 0))), ["11.0", "26.0"]);
  assert.deepEqual(minimumVersions(Buffer.from("plain text, long enough to have a header")), []);
});

test("compares versions numerically", () => {
  assert.equal(isNewer("14.0", "14.0"), false);
  assert.equal(isNewer("13.3", "14.0"), false);
  assert.equal(isNewer("14.4", "14.0"), true);
  assert.equal(isNewer("26.0", "14.0"), true);
});

test("accepts a bundle whose binaries all run on the declared version", (t) => {
  const root = bundle(t, { launcher: macho(14, 0), bun: macho(13, 0), "notes.txt": Buffer.from("x") });
  assert.equal(checkBundle(root, "14.0"), 2);
});

test("names the binary that requires a newer macOS", (t) => {
  const root = bundle(t, { launcher: macho(14, 0), helper: macho(26, 0) });
  assert.throws(() => checkBundle(root, "14.0"), /helper requires macOS 26\.0/);
});

test("rejects a directory without any Mach-O file", (t) => {
  const root = bundle(t, { "notes.txt": Buffer.from("x") });
  assert.throws(() => checkBundle(root, "14.0"), /No Mach-O files/);
});
