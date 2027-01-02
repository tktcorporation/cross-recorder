import assert from "node:assert/strict";
import test from "node:test";
import { hasIconResource } from "./check-windows-icon.mjs";

// The smallest PE32+ layout the check reads: one section holding a resource directory.
function executable(...types) {
  const data = Buffer.alloc(0x400);
  data.write("MZ", 0, "latin1");
  data.writeUInt32LE(0x40, 0x3c);
  const pe = 0x40;
  const optional = pe + 24;
  data.writeUInt16LE(1, pe + 6);
  data.writeUInt16LE(240, pe + 20);
  data.writeUInt16LE(0x20b, optional);
  data.writeUInt32LE(types.length ? 0x1000 : 0, optional + 112 + 2 * 8);
  const section = optional + 240;
  data.writeUInt32LE(0x1000, section + 12);
  data.writeUInt32LE(0x200, section + 16);
  data.writeUInt32LE(0x200, section + 20);
  data.writeUInt16LE(types.length, 0x200 + 14);
  types.forEach((type, i) => data.writeUInt32LE(type, 0x200 + 16 + i * 8));
  return data;
}

test("finds the icon group among the resource types", () => {
  assert.equal(hasIconResource(executable(3, 14, 24)), true);
});

test("reports executables without an icon group", () => {
  assert.equal(hasIconResource(executable(16, 24)), false);
  assert.equal(hasIconResource(executable()), false);
});
