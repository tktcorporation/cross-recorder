import { describe, it, expect } from "vitest";
import { Effect, Data } from "effect";
import { runRpcEffect } from "./rpc-result.js";

class TestError extends Data.TaggedError("TestError")<{
  readonly reason: string;
}> {}

describe("runRpcEffect", () => {
  it("propagates defects without converting them to typed RPC failures", async () => {
    const defect = new Error("unexpected");
    await expect(runRpcEffect(Effect.die(defect))).rejects.toBe(defect);
  });

  it("returns success result on success", async () => {
    const effect = Effect.succeed({ value: 42 });
    const result = await runRpcEffect(effect);
    expect(result).toEqual({ success: true, data: { value: 42 } });
  });

  it("returns error result on failure", async () => {
    const effect = Effect.fail(new TestError({ reason: "boom" }));
    const result = await runRpcEffect(effect);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error._tag).toBe("TestError");
      expect(JSON.parse(result.error.message)).toEqual({ _tag: "TestError", reason: "boom" });
    }
  });
});
