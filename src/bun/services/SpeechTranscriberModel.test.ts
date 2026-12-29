import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { speechTranscriberHelper } from "./NativeTranscription.js";
import { speechTranscriberModel as model } from "./SpeechTranscriberModel.js";
import { pinPlatform, restorePlatform } from "./testHelpers/platformMock.js";

vi.mock("./NativeTranscription.js", () => ({ speechTranscriberHelper: vi.fn() }));
const helper = vi.mocked(speechTranscriberHelper);

describe("SpeechTranscriber language models", () => {
  let platform: PropertyDescriptor;
  let dir: string;

  beforeEach(() => {
    platform = pinPlatform("darwin");
    dir = mkdtempSync(join(tmpdir(), "dictation-model-"));
    helper.mockReset();
  });

  afterEach(() => {
    restorePlatform(platform);
    rmSync(dir, { force: true, recursive: true });
  });

  function stub(script: string) {
    const path = join(dir, "transcribe-audio");
    writeFileSync(path, `#!/bin/sh
set -eu
cd "$(dirname "$0")"
echo "$*" >> calls
${script}
`, { mode: 0o700 });
    helper.mockResolvedValue(path);
    return path;
  }

  const calls = () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n");

  it("never requests downloads when checking the selected language", async () => {
    stub("echo download");
    expect(await model.status("ja")).toBe("download");
    expect(await model.status("en_GB")).toBe("download");
    expect(calls()).toEqual(["--check-speech-transcriber --language ja-JP", "--check-speech-transcriber --language en-GB"]);
  });

  it("skips invalid languages and handles a missing or stale binary", async () => {
    expect(await model.status(null)).toBe("unsupported");
    expect(await model.install("--en")).toBe("unsupported");
    expect(await model.status("de-DE-1996")).toBe("unsupported");
    expect(await model.install("ja-JP-hepburn")).toBe("unsupported");
    expect(helper).not.toHaveBeenCalled();
    expect(await model.status("ja")).toBe("unsupported");
    stub("echo ready; exit 1");
    expect(await model.status("ja")).toBe("error");
    stub("echo unknown");
    expect(await model.status("ja")).toBe("error");
  });

  it("starts one download outside the RPC and rechecks availability after it exits", async () => {
    const binary = stub('if [ "$1" = "--install-speech-transcriber" ]; then touch installed; fi\ntest -f installed && echo ready');
    const pending = Promise.withResolvers<string>();
    helper.mockReturnValueOnce(pending.promise);
    expect(await model.install("ja")).toBe("downloading");
    expect(await model.install("ja-JP")).toBe("downloading");
    expect(await model.status("ja")).toBe("downloading");
    expect(await model.install("en")).toBe("error");
    expect(helper).toHaveBeenCalledTimes(1);
    pending.resolve(binary);
    await vi.waitFor(async () => expect(await model.status("ja")).toBe("ready"));
    expect(calls()).toEqual(["--install-speech-transcriber --language ja-JP", "--check-speech-transcriber --language ja-JP"]);
  });

  it("reports a failed install and lets Retry check without starting another download", async () => {
    stub('if [ "$1" = "--install-speech-transcriber" ]; then exit 1; fi\necho download');
    expect(await model.install("ja")).toBe("downloading");
    await vi.waitFor(async () => expect(await model.status("ja")).toBe("error"));
    expect(await model.status("ja")).toBe("download");
    expect(calls()).toEqual(["--install-speech-transcriber --language ja-JP", "--check-speech-transcriber --language ja-JP"]);
  });
});
