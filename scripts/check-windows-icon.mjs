// Fails when a Windows executable has no icon resource, which Explorer shows as a blank app.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const RT_GROUP_ICON = 14;

export function hasIconResource(data) {
  assert.equal(data.subarray(0, 2).toString("latin1"), "MZ", "Not a Windows executable");
  const pe = data.readUInt32LE(0x3c);
  const sectionCount = data.readUInt16LE(pe + 6);
  const optional = pe + 24;
  const directories = optional + (data.readUInt16LE(optional) === 0x20b ? 112 : 96);
  const resourceAddress = data.readUInt32LE(directories + 2 * 8);
  if (!resourceAddress) return false;
  let section = optional + data.readUInt16LE(pe + 20);
  for (let i = 0; i < sectionCount; i++, section += 40) {
    const address = data.readUInt32LE(section + 12);
    const size = data.readUInt32LE(section + 16);
    if (resourceAddress < address || resourceAddress >= address + size) continue;
    const root = data.readUInt32LE(section + 20) + resourceAddress - address;
    const named = data.readUInt16LE(root + 12);
    const ids = data.readUInt16LE(root + 14);
    return Array.from({ length: ids }, (_, entry) => data.readUInt32LE(root + 16 + (named + entry) * 8))
      .includes(RT_GROUP_ICON);
  }
  return false;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2);
  assert.ok(paths.length > 0, "Pass the executables to check");
  const missing = paths.filter((path) => !hasIconResource(readFileSync(path)));
  assert.equal(missing.length, 0, `No icon in: ${missing.join(", ")}`);
  console.log(`${paths.length} executables have an icon`);
}
