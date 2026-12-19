import { expect, it } from "vitest";
import { parsePermissionReport } from "./PermissionStatus.js";

it("does not infer permission from a missing or malformed native check", () => {
  for (const invalid of ["", "null", "{}", "[]", "true", "permission", '{"screen":"yes","speech":false}']) {
    expect(parsePermissionReport(invalid)).toEqual({});
  }
});

it("returns only known OS access fields and values", () => {
  const input = { microphone: "prompt", screen: "not-granted", speech: "restricted", accessibility: "granted" };
  expect(parsePermissionReport(JSON.stringify({ ...input, private: "data" }))).toEqual(input);
});
