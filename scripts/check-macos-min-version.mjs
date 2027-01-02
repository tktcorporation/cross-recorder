// Fails when any Mach-O file in a bundle requires a newer macOS than the app declares.
// A binary built without an explicit -target inherits the build machine's macOS,
// and dyld refuses to load it on anything older.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const LC_VERSION_MIN_MACOSX = 0x24;
const LC_BUILD_VERSION = 0x32;
const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;

const versionText = (value) => `${value >>> 16}.${(value >>> 8) & 0xff}`;

function sliceMinimum(slice) {
  let offset = 32;
  for (let i = 0; i < slice.readUInt32LE(16); i++) {
    const command = slice.readUInt32LE(offset);
    if (command === LC_BUILD_VERSION) return versionText(slice.readUInt32LE(offset + 12));
    if (command === LC_VERSION_MIN_MACOSX) return versionText(slice.readUInt32LE(offset + 8));
    offset += slice.readUInt32LE(offset + 4);
  }
  throw new Error("Mach-O file does not declare a minimum macOS version");
}

// One entry per architecture, or none for files that are not 64-bit Mach-O.
export function minimumVersions(data) {
  if (data.length < 32) return [];
  if (data.readUInt32LE(0) === MH_MAGIC_64) return [sliceMinimum(data)];
  if (data.readUInt32BE(0) !== FAT_MAGIC) return [];
  const count = data.readUInt32BE(4);
  // Java class files share the fat magic; their next field is a version >= 45.
  if (count >= 30) return [];
  return Array.from({ length: count }, (_, i) => {
    const offset = data.readUInt32BE(16 + i * 20);
    const size = data.readUInt32BE(20 + i * 20);
    return minimumVersions(data.subarray(offset, offset + size));
  }).flat();
}

export function isNewer(version, limit) {
  const [major, minor = 0] = version.split(".").map(Number);
  const [limitMajor, limitMinor = 0] = limit.split(".").map(Number);
  return major > limitMajor || (major === limitMajor && minor > limitMinor);
}

export function checkBundle(root, limit) {
  let checked = 0;
  const failures = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    for (const version of minimumVersions(readFileSync(path))) {
      checked++;
      if (isNewer(version, limit)) failures.push(`${path} requires macOS ${version}`);
    }
  }
  assert.ok(checked > 0, `No Mach-O files found in ${root}`);
  assert.equal(failures.length, 0, `Expected macOS ${limit} or older:\n${failures.join("\n")}`);
  return checked;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const limit = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).macosMinimumVersion;
  assert.match(limit ?? "", /^\d+\.\d+$/, "package.json macosMinimumVersion is missing");
  const checked = checkBundle(process.argv[2], limit);
  console.log(`${checked} Mach-O files run on macOS ${limit}`);
}
