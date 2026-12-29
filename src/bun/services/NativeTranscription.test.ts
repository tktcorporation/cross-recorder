// src/bun/services/NativeTranscription.test.ts
//
// NativeTranscription も NativeSystemAudioCapture と同じ理由（実サブプロセスの
// stdout/stderr を JSON 行プロトコルで解釈するロジックはモックでは検証できない）
// から、実行可能なスタブスクリプトを devPath（build/native/transcribe-audio）
// に配置し、実サブプロセスとして起動して確認する。
//
// findBinaryPath() は process.cwd() を基準にバイナリを探す非 export の
// モジュール内関数なので、直接は呼べない。各テストは process.chdir() で
// 隔離した一時ディレクトリに cwd を切り替え、isAvailable()/checkPermission()/
// transcribe() という export 済みの関数経由で間接的に検証する。
//
// toBcp47() も非 export のため直接テストできない。transcribe() に渡す
// language 引数がスタブスクリプトへどう届くかを確認することで間接的に
// カバーする。

import { createHash } from "node:crypto";
import { ok } from "node:assert/strict";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createWavHeader } from "../../mainview/audio/WavEncoder.js";
import * as NativeTranscription from "./NativeTranscription.js";
import { cutAtPause, NoSpeechError, SpeechSectionError } from "./SpeechChunks.js";
import { pinPlatform, restorePlatform, withPlatform } from "./testHelpers/platformMock.js";

const BINARY_NAME = "transcribe-audio";

let tempDir: string;
let originalCwd: string;

// Keep the app's own binaries separate from any helpers in the launch directory.
vi.mock("node:path", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:path")>();
  return { ...actual, resolve(...parts: string[]) {
    if (parts[0] === (import.meta.dir ?? import.meta.dirname) && parts[1] === "../../../build/native") {
      return actual.join(tempDir, "app", ...parts.slice(2));
    }
    return actual.resolve(...parts);
  } };
});

beforeEach(() => {
  originalCwd = process.cwd();
  tempDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "native-transcription-test-"),
  );
  process.chdir(tempDir);
});

afterEach(() => {
  process.chdir(originalCwd);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

/** build/native/transcribe-audio としてスタブスクリプトを配置する。 */
function writeStub(script: string, name = BINARY_NAME, binDir = path.join(tempDir, "build", "native")): void {
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, name), script, { mode: 0o755 });
}

function appStub(name: string, script: string): void {
  writeStub(`#!/bin/sh\nset -eu\n${script}\n`, name, path.join(tempDir, "app"));
}

describe("captureWindowTerms", () => {
  const probe = (signal = new AbortController().signal) =>
    withPlatform("darwin", () => NativeTranscription.captureWindowTerms(signal));

  it("uses only a compatible app helper on macOS and skips aborted requests", async () => {
    writeStub("#!/bin/sh\n# --window-terms\ntouch unsafe\n", "dictation-target");
    expect(await probe()).toEqual([]);
    appStub("dictation-target", "touch unsafe");
    expect(await probe()).toEqual([]);
    appStub("dictation-target", `test "$*" = "--window-terms"
touch launched
printf '%s' '["pnpm","TypeScript","Node.js"]'`);
    expect(await probe(AbortSignal.abort())).toEqual([]);
    expect(await withPlatform("linux", () => NativeTranscription.captureWindowTerms(new AbortController().signal))).toEqual([]);
    expect(fs.existsSync("launched")).toBe(false);
    expect(await probe()).toEqual(["pnpm", "TypeScript", "Node.js"]);
    expect(fs.existsSync("unsafe")).toBe(false);
  });

  it.each([
    "echo invalid", "echo '[\"SQL\"]'; exit 1", "echo '[\"full window title\"]'",
    "echo '[\"SQL\",\"sql\"]'", "echo '[\"AA\",\"BB\",\"CC\",\"DD\"]'",
    "echo '[\"PrivateIdentifierThatIsTooLong\"]'", "printf '%256s' '[\"SQL\"]'",
    "echo '[\"C++\",\"C++\"]'", "echo '[\"C#\",\"AccessToken\"]'", "echo '[\"APIKey\"]'",
    "echo '[\"k8s\",\"SessionID\"]'", "echo '[\"pnpm-lock.yaml\"]'", "echo '[\"project\"]'",
    "echo '[\"C+++\",\"OAuth2\"]'", "echo '[\"A#\"]'", "echo '[\"C++17\"]'",
    "echo '[\"IDname\"]'", "echo '[\"IDvalue\"]'", "echo '[\"IDnumber\"]'", "echo '[\"IDabc3\"]'",
    "echo '[\"IDcode7\"]'", "echo '[\"i018n\"]'", "echo '[\"OAuth20\"]'",
    "echo '[\"ABcde7\"]'", "echo '[\"q9z\"]'", "echo '[\"f17q\"]'",
    "echo '[\"ClientID\"]'", "echo '[\"AccountId\"]'", "echo '[\"AccessCode\"]'",
    "echo '[\"SSHKey\"]'", "echo '[\"keyValue\"]'", "echo '[\"UserKey\"]'", "echo '[\"PrivateKeyValue\"]'",
    "echo '[\"SpeechRecognizers\"]'", "echo '[\"x1z\"]'",
  ])("discards malformed or failed probe output (%s)", async (script) => {
    appStub("dictation-target", `# --window-terms\n${script}`);
    expect(await probe()).toEqual([]);
  });

  it.each([true, false])("kills a stalled probe and drains its output (cancel=%s)", async (cancel) => {
    appStub("dictation-target", `# --window-terms
echo $$ > pid
echo '["SQL"]'
exec sleep 5`);
    const controller = new AbortController();
    const pending = probe(controller.signal);
    await vi.waitFor(() => expect(fs.existsSync("pid")).toBe(true), { interval: 5 });
    if (cancel) controller.abort();
    expect(await pending).toEqual([]);
    expect(() => process.kill(Number(fs.readFileSync("pid", "utf8")), 0)).toThrow();
  }, 2500);
});

describe("NativeTranscription.isAvailable", () => {
  it("is always false on non-darwin platforms, even with a binary present", () => {
    // isAvailable() は `process.platform === "darwin" && findBinaryPath() !== null`
    // という短絡評価なので、darwin 以外ではバイナリの有無を問わず false になる。
    // ホストの process.platform に頼らず明示的に linux へ固定し、macOS 開発機
    // での `pnpm test` でも同じ結果になるようにする。
    writeStub("#!/usr/bin/env bash\nexit 0\n");
    withPlatform("linux", () => {
      expect(NativeTranscription.isAvailable()).toBe(false);
    });
  });

  it("is true on darwin when the binary exists under build/native", () => {
    writeStub("#!/usr/bin/env bash\nexit 0\n");
    withPlatform("darwin", () => {
      expect(NativeTranscription.isAvailable()).toBe(true);
    });
  });

  it("is false on darwin when no binary or Swift source exists", () => {
    // 隔離した一時ディレクトリを cwd にしているため、
    // tryBuildFromSource() の srcPath (src/native/macos/transcribe-audio.swift)
    // も見つからず、swiftc は実行されない。
    withPlatform("darwin", () => {
      expect(NativeTranscription.isAvailable()).toBe(false);
    });
  });
});

describe("NativeTranscription.checkPermission", () => {
  it("resolves ok:true when the stub reports {check:ok}", async () => {
    writeStub('#!/usr/bin/env bash\necho \'{"check":"ok"}\' >&2\nexit 0\n');
    const result = await NativeTranscription.checkPermission();
    expect(result).toEqual({ ok: true });
  });

  it("resolves ok:false with reason and the stub's own hint on {check:error}", async () => {
    writeStub(
      '#!/usr/bin/env bash\necho \'{"check":"error","reason":"not authorized","hint":"Enable in Settings"}\' >&2\nexit 1\n',
    );
    const result = await NativeTranscription.checkPermission();
    expect(result).toEqual({
      ok: false,
      reason: "not authorized",
      hint: "Enable in Settings",
    });
  });

  it("falls back to the default hint when {check:error} omits hint", async () => {
    writeStub(
      '#!/usr/bin/env bash\necho \'{"check":"error","reason":"not authorized"}\' >&2\nexit 1\n',
    );
    const result = await NativeTranscription.checkPermission();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("not authorized");
    expect(result.hint).toContain("Speech Recognition");
  });
});

describe("on-device dictation", () => {
  const model = { speechTranscriber: true as const };
  const timing = { firstWord: 0.1, lastWordEnd: 1.8, words: [[0, 0.1, 0.5], [2, 0.5, 1.8]] };
  const completed = { status: "completed", engine: "speech-transcriber", ...timing };
  const success = `echo '今日です。'
echo '${JSON.stringify(completed)}' >&2`;
  const fallback = `echo legacy >> calls
echo '従来の認識'
echo '{"status":"completed"}' >&2`;
  const dictation = (getTerms?: NativeTranscription.WindowTerms) =>
    NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, undefined, { ...model, getTerms });
  function audio(seconds: number) {
    const dataSize = seconds * 16_000 * 2;
    const header = createWavHeader({ sampleRate: 16_000, channels: 1, bitDepth: 16, dataSize });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.alloc(dataSize, 6)]));
  }
  beforeEach(context => {
    const platform = pinPlatform("darwin");
    context.onTestFinished(() => restorePlatform(platform));
    audio(2);
    writeStub("#!/bin/sh\n# --speech-transcriber --window-terms-stdin\ntouch unsafe\nexit 5\n");
  });

  it("never uses a launch-directory helper and runs an older app helper only once locally", async () => {
    expect(NativeTranscription.isAvailable(true)).toBe(false);
    expect(await NativeTranscription.speechTranscriberHelper()).toBeUndefined();
    appStub(BINARY_NAME, `test "$*" = "--local-only=audio.wav --language ja-JP --strict-file-locale"
# --window-terms-stdin
test -z "$(cat)"
${fallback}`);
    expect(await NativeTranscription.speechTranscriberHelper()).toBeUndefined();
    const hints = vi.fn(() => ["PrivateHint"]);
    await expect(dictation(hints)).resolves.toEqual({ text: "従来の認識", incomplete: false });
    expect(hints).not.toHaveBeenCalled();
    expect(fs.readFileSync("calls", "utf8")).toBe("legacy\n");
    expect(fs.existsSync("unsafe")).toBe(false);
  });

  it.each(["", "--speech-transcriber"])("rejects an older local helper without language verification (%s)", async flag => {
    appStub(BINARY_NAME, `# --local-only --window-terms-stdin ${flag}
touch wrong-language
${fallback}`);
    await expect(dictation()).rejects.toThrow("On-device dictation unavailable");
    expect(fs.existsSync("wrong-language")).toBe(false);
  });

  function modelStub(script: string) {
    appStub(BINARY_NAME, `# --speech-transcriber --strict-file-locale
${script}`);
  }

  it("uses the same verified app helper for a timed preview and a final request with stdin-only hints", async () => {
    modelStub(`test "$*" = "--local-only=audio.wav --language ja-JP --speech-transcriber --window-terms-stdin"
if env | grep -q PrivateHint; then exit 7; fi
test "$(cat)" = '["PrivateHint"]'
echo '{"status":"started"}' >&2
${success}`);
    expect(await NativeTranscription.speechTranscriberHelper()).toBe(path.join(tempDir, "app", BINARY_NAME));
    expect(await NativeTranscription.speechTranscriberHelper(AbortSignal.abort())).toBeUndefined();
    expect(await withPlatform("linux", () => NativeTranscription.speechTranscriberHelper())).toBeUndefined();
    const getTerms = () => ["PrivateHint"];
    await expect(NativeTranscription.pretranscribeMeetingPart("audio.wav", "ja", undefined, { ...model, getTerms }))
      .resolves.toEqual({ text: "今日です。", ...timing });
    await expect(dictation(getTerms)).resolves.toEqual({ text: "今日です。", incomplete: false });
    expect(fs.existsSync("unsafe")).toBe(false);
  });

  it("normalizes the selected model locale and omits invalid hints", async () => {
    modelStub(`test "$*" = "--local-only=audio.wav --language hi-IN --speech-transcriber"
# --window-terms-stdin
test -z "$(cat)"
${success}`);
    const context = { ...model, getTerms: () => ["PrivateHint", "APIKey"] };
    await expect(NativeTranscription.transcribeDictation("audio.wav", "hi", undefined, undefined, context))
      .resolves.toEqual({ text: "今日です。", incomplete: false });
  });

  it.each([
    ["not installed", 'echo \'{"error":"model","reason":"unavailable"}\' >&2; exit 1'],
    ["no speech", 'echo \'{"error":"empty","reason":"no-speech","onDevice":true}\' >&2; exit 1'],
    ["crash", `${success}\nexit 3`],
    ["prefix", "echo partial"],
    ["empty text", `echo '${JSON.stringify(completed)}' >&2`],
    ["wrong engine", `echo partial; echo '${JSON.stringify({ ...completed, engine: "legacy" })}' >&2`],
    ["off-device result", `echo partial; echo '${JSON.stringify({ ...completed, onDevice: false })}' >&2`],
    ["conflicting reason", `echo partial; echo '${JSON.stringify({ ...completed, reason: "no-speech" })}' >&2`],
    ["missing words", `echo partial; echo '${JSON.stringify({ ...completed, words: [] })}' >&2`],
    ["only punctuation", `echo 。; echo '${JSON.stringify({ ...completed, firstWord: 0, lastWordEnd: 1, words: [[0, 0, 1]] })}' >&2`],
    ["truncated text", `echo x; echo '${JSON.stringify(completed)}' >&2`],
    ["out-of-range timing", `echo partial; echo '${JSON.stringify({ ...completed, words: [[0, 0.1, 9]], lastWordEnd: 9 })}' >&2`],
    ["contradictory status", `${success}\necho '{"error":"failed"}' >&2`],
    ["duplicate completion", `${success}\n${success}`],
  ])("retries the same WAV locally once after %s with strict language matching and no private hints", async (_, failure) => {
    modelStub(`test "$1 $2 $3" = "--local-only=audio.wav --language ja-JP"
if [ "\${4:-}" = "--speech-transcriber" ]; then
  test "$5" = "--window-terms-stdin"
  test "$(cat)" = '["PrivateHint"]'
  echo new >> calls
  ${failure}
  exit 0
fi
test "$4" = "--strict-file-locale"
test "$#" = 4
test -z "$(cat)"
${fallback}`);
    const terms = vi.fn<NativeTranscription.WindowTerms>().mockReturnValue(["PrivateHint"]);
    await expect(dictation(terms)).resolves.toEqual({ text: "従来の認識", incomplete: false });
    expect(terms).toHaveBeenCalledOnce();
    expect(fs.readFileSync("calls", "utf8")).toBe("new\nlegacy\n");
  });

  it("reports permission denial without retrying or exposing private diagnostics", async () => {
    modelStub(`# --speech-transcriber --window-terms-stdin
echo launch >> calls
echo '{"error":"PrivateHint","reason":"speech-permission"}' >&2
exit 1`);
    await expect(dictation(() => ["PrivateHint"])).rejects.toHaveProperty("message",
      "Speech recognition permission is required. Check System Settings > Privacy & Security > Speech Recognition.");
    expect(fs.readFileSync("calls", "utf8")).toBe("launch\n");
  });

  it("skips both helpers when reading an expiring hint revokes the preview", async () => {
    modelStub(`# --speech-transcriber --window-terms-stdin
touch launched
${success}`);
    const cancel = new AbortController();
    const getTerms = () => { cancel.abort(); return undefined; };
    const pending = NativeTranscription.pretranscribeMeetingPart("audio.wav", "ja", cancel.signal, { ...model, getTerms });
    await expect(pending).rejects.toBeInstanceOf(DOMException);
    expect(fs.existsSync("launched")).toBe(false);
  });

  it("rejects unconfirmed text from both helpers", async () => {
    modelStub(`# --speech-transcriber
echo launch >> calls
echo partial`);
    await expect(dictation()).rejects.toThrow("Incomplete on-device speech response");
    expect(fs.readFileSync("calls", "utf8")).toBe("launch\nlaunch\n");
  });

  it.for(["cancel", "timeout"])("kills a stalled preview and discards even its completed output on %s", async (reason, context) => {
    modelStub(`if [ "\${4:-}" = "--speech-transcriber" ]; then
  ${success}
  echo $$ > pid
  exec sleep 8
fi
${fallback}`);
    const cancel = new AbortController();
    const timeout = new AbortController();
    const deadline = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timeout.signal);
    context.onTestFinished(() => deadline.mockRestore());
    const pending = NativeTranscription.pretranscribeMeetingPart("audio.wav", "ja", cancel.signal, model);
    await vi.waitFor(() => expect(fs.existsSync("pid")).toBe(true), { interval: 5 });
    expect(deadline).toHaveBeenCalledWith(10_000);
    if (reason === "cancel") {
      cancel.abort();
      await expect(pending).rejects.toBe(cancel.signal.reason);
      expect(fs.existsSync("calls")).toBe(false);
    } else {
      timeout.abort();
      await expect(pending).resolves.toBe("従来の認識");
      expect(fs.readFileSync("calls", "utf8")).toBe("legacy\n");
    }
    expect(() => process.kill(Number(fs.readFileSync("pid", "utf8")), 0)).toThrow();
  });

  it("keeps SpeechChunks local no-speech retries and selects the new recognizer for each split", async () => {
    audio(20);
    modelStub(`case "$1" in
  --local-only=audio.wav)
    echo "\${4:-legacy}" >> calls
    echo '{"error":"silent","reason":"no-speech","onDevice":true}' >&2
    exit 1 ;;
  --local-only=*)
    test "$4" = "--speech-transcriber"
    echo split >> calls
    if [ ! -f first ]; then touch first; echo 前; else echo 後; fi
    echo '{"status":"completed","engine":"speech-transcriber","firstWord":0,"lastWordEnd":9,"words":[[0,0,9]]}' >&2 ;;
  *) exit 9 ;;
esac`);
    await expect(dictation()).resolves.toEqual({ text: "前後", incomplete: false });
    expect(fs.readFileSync("calls", "utf8")).toBe("--speech-transcriber\n--strict-file-locale\nsplit\nsplit\n");
  });

  it.each(["missing", "stale"])("checks full dictation retries when gap positions are %s", async positions => {
    const retry = positions === "missing" ? "partial" as const : {
      text: "前", segments: [{ atMs: 0, text: "前" }],
      plan: { rate: 16000, channels: 1, frames: 1, gaps: [] },
    };
    const attempt = (speechTranscriber: boolean) =>
      NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, retry, { speechTranscriber });
    const punctuation = `echo 。
echo '{"status":"completed","engine":"speech-transcriber","firstWord":0,"lastWordEnd":1,"words":[[0,0,1]]}' >&2`;
    modelStub(`if [ "$4" = "--speech-transcriber" ]; then
  ${punctuation}
  exit 0
fi
test "$4" = "--strict-file-locale"
echo 。
echo '{"status":"completed"}' >&2`);
    await expect(attempt(false)).rejects.toThrow("No speech");
    await expect(attempt(true)).rejects.toThrow("No speech");
    modelStub(`if [ "$4" = "--speech-transcriber" ]; then
  ${punctuation}
  exit 0
fi
test "$4" = "--strict-file-locale"
${fallback}`);
    await expect(attempt(true)).resolves.toEqual({ text: "従来の認識", incomplete: false });
    expect(fs.readFileSync("calls", "utf8")).toBe("legacy\n");
  });

  it("checks even a complete replacement without changing the Standard recognition path", async () => {
    const attempt = (speechTranscriber: boolean) =>
      NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, "complete", { speechTranscriber });
    writeStub(`#!/bin/sh
set -eu
test "$*" = "audio.wav --language ja-JP"
echo 。
echo '{"status":"completed"}' >&2`);
    await expect(attempt(false)).rejects.toThrow("No speech");
    modelStub(`if [ "$4" = "--speech-transcriber" ]; then
  echo 。
  echo '{"status":"completed","engine":"speech-transcriber","firstWord":0,"lastWordEnd":1,"words":[[0,0,1]]}' >&2
  exit 0
fi
test "$4" = "--strict-file-locale"
${fallback}`);
    await expect(attempt(true)).resolves.toEqual({ text: "従来の認識", incomplete: false });
    expect(fs.readFileSync("calls", "utf8")).toBe("legacy\n");
  });

  it("keeps overlapping words on first recognition but checks a Library gap with Standard", async () => {
    const overlap = { ...completed, firstWord: 0, lastWordEnd: 2, words: [[0, 0, 1.1], [1, 1, 2]] };
    modelStub(`test "$1" = "--local-only=audio.wav"
if [ "$4" = "--speech-transcriber" ]; then
  echo 甲乙
  echo '${JSON.stringify(overlap)}' >&2
  exit 0
fi
test "$4" = "--strict-file-locale"
${fallback}`);
    await expect(dictation()).resolves.toEqual({ text: "甲乙", incomplete: false });
    expect(fs.existsSync("calls")).toBe(false);
    const retry = {
      text: "[00:00–00:02 未認識]", segments: [{ atMs: 0, text: "[00:00–00:02 未認識]" }],
      plan: { rate: 16000, channels: 1, frames: 32000,
        gaps: [{ startFrame: 0, endFrame: 32000, textOffset: 0, segmentIndex: 0 }] },
    };
    await expect(NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, retry, model))
      .resolves.toMatchObject({ text: "従来の認識", incomplete: false, repaired: true });
    expect(fs.readFileSync("calls", "utf8")).toBe("legacy\n");
  });

  it("checks overlapping times on each automatic split with Standard", async () => {
    audio(40);
    modelStub(`if [ "$1" = "--local-only=audio.wav" ]; then
  echo '{"error":"silent","reason":"no-speech","onDevice":true}' >&2
  exit 1
fi
if [ "$4" = "--speech-transcriber" ]; then
  echo 甲乙丙
  echo '{"status":"completed","engine":"speech-transcriber","firstWord":0,"lastWordEnd":20,"words":[[0,0,1],[1,18,19.1],[2,19,20]]}' >&2
  exit 0
fi
test "$4" = "--strict-file-locale"
if [ ! -f first ]; then touch first; echo 前; else echo 後; fi
echo '{"status":"completed"}' >&2`);
    await expect(dictation()).resolves.toEqual({ text: "前後", incomplete: false });
  });

  it.each(["failure", "punctuation"])("leaves a gap when the local fallback has only punctuation after %s", async response => {
    audio(120);
    modelStub(`if [ "$4" = "--strict-file-locale" ]; then
  echo legacy >> calls
  echo …。
  echo '{"status":"completed"}' >&2
  exit 0
fi
test "$4" = "--speech-transcriber"
if [ ! -f first ]; then touch first; echo 前。
elif [ ! -f middle ]; then touch middle; ${response === "failure" ? "exit 1" : "echo 。"}
else echo 後！; fi
echo '{"status":"completed","engine":"speech-transcriber","firstWord":0,"lastWordEnd":38,"words":[[0,0,38]]}' >&2`);
    const result = await dictation();
    expect(result.text).toMatch(/^前。\[00:38–01:\d\d 未認識\]後！$/);
    expect(result.incomplete).toBe(true);
    expect(result.plan?.gaps).toHaveLength(1);
    expect(fs.readFileSync("calls", "utf8")).toBe("legacy\n");
  });

  it("does not cache a punctuation-only preview after both recognizers return no words", async () => {
    modelStub(`if [ "$4" = "--speech-transcriber" ]; then
  echo 。
  echo '{"status":"completed","engine":"speech-transcriber","firstWord":0,"lastWordEnd":1,"words":[[0,0,1]]}' >&2
  exit 0
fi
test "$4" = "--strict-file-locale"
echo ー
echo '{"status":"completed"}' >&2`);
    await expect(NativeTranscription.pretranscribeMeetingPart("audio.wav", "ja", undefined, model))
      .rejects.toThrow("No speech");
  });

  it.each(["language", "unavailable"])("keeps both sides when Standard cannot retry a section (%s)", async reason => {
    audio(120);
    modelStub(`test "$3" = "ja-JP"
if [ "$4" = "--strict-file-locale" ]; then
  echo '{"error":"Cannot retry","reason":"${reason}"}' >&2
  exit 1
fi
test "$4" = "--speech-transcriber"
if [ ! -f first ]; then touch first; echo 前
elif [ ! -f middle ]; then touch middle; exit 1
else echo 後; fi
echo '{"status":"completed","engine":"speech-transcriber","firstWord":0,"lastWordEnd":38,"words":[[0,0,38]]}' >&2`);
    const result = await dictation();
    expect(result.text).toMatch(/^前\[00:38–01:\d\d 未認識\]後$/);
    expect(result.incomplete).toBe(true);
    expect(result.plan?.gaps).toHaveLength(1);
    expect(fs.existsSync("unsafe")).toBe(false);
  });

  it.each(["language", "unavailable"])("keeps the initial words if Standard cannot check a suspected omission (%s)", async reason => {
    audio(40);
    modelStub(`if [ "$1" = "--local-only=audio.wav" ]; then
  test "$4" = "--speech-transcriber"
  echo 前。
  echo '{"status":"completed","engine":"speech-transcriber","firstWord":0,"lastWordEnd":30,"words":[[0,0,30]]}' >&2
  exit 0
fi
if [ "$4" = "--strict-file-locale" ]; then
  touch retried
  echo '{"error":"Cannot retry","reason":"${reason}"}' >&2
fi
exit 1`);
    await expect(dictation()).resolves.toMatchObject({ text: "前。[00:30–00:40 未認識]", incomplete: true });
    expect(fs.existsSync("retried")).toBe(true);
  });

  it.each([true, false])("repairs an interrupted fallback locally without live hints (SpeechTranscriber %s)", async (speechTranscriber) => {
    audio(80);
    const confirmed = `test "$4" = "--speech-transcriber"
echo '{"status":"completed","engine":"speech-transcriber","firstWord":0,"lastWordEnd":38,"words":[[0,0,38]]}' >&2`;
    modelStub(`if [ ! -f first ]; then
  touch first
  ${confirmed}
  echo 前
elif [ "$4" = "--speech-transcriber" ]; then
  exit 1
else
  test "$4" = "--strict-file-locale"
  echo partial
  kill -KILL $$
fi`);
    const partial = await dictation();
    // The gap includes the audio after the last timed word, before the cut.
    expect(partial).toMatchObject({ text: "前[00:38–01:20 未認識]", incomplete: true });
    ok(partial.plan && partial.segments);
    const retry = { text: partial.text, segments: partial.segments, plan: partial.plan };
    modelStub(`# --window-terms-stdin --speech-transcriber
case "$1" in --local-only=audio.wav) exit 2 ;; --local-only=*) ;; *) exit 3 ;; esac
test "$2 $3" = "--language ja-JP"
test "$#" = 4
${speechTranscriber ? confirmed : `test "$4" = "--strict-file-locale"
echo '{"status":"completed"}' >&2`}
echo 後`);
    const getTerms = vi.fn(() => ["PrivateHint"]);
    const repaired = await NativeTranscription.transcribeDictation("audio.wav", "ja", undefined,
      retry, { speechTranscriber, getTerms });
    expect(repaired).toEqual({ text: "前後", incomplete: false, repaired: true });
    expect(getTerms).not.toHaveBeenCalled();
    expect(fs.existsSync("unsafe")).toBe(false);
  });

  it("rejects a locale variant the SpeechTranscriber helper cannot represent before launching either model", async () => {
    modelStub("# --speech-transcriber\ntouch unsafe");
    await expect(NativeTranscription.transcribeDictation("audio.wav", "ja-JP-hepburn", undefined, undefined, model))
      .rejects.toThrow("language");
    expect(fs.existsSync("unsafe")).toBe(false);
  });

  it.each(["language", "unavailable"])("rejects a Standard-only repair when the recognizer cannot run (%s)", async reason => {
    const repair = () => NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, {
      text: "[00:00–00:02 未認識]", segments: [{ atMs: 0, text: "[00:00–00:02 未認識]" }],
      plan: { rate: 16000, channels: 1, frames: 32000,
        gaps: [{ startFrame: 0, endFrame: 32000, textOffset: 0, segmentIndex: 0 }] },
    });
    appStub(BINARY_NAME, "touch unsafe");
    await expect(repair()).rejects.toThrow();
    expect(fs.existsSync("unsafe")).toBe(false);
    appStub(BINARY_NAME, `test "$4" = "--strict-file-locale"
echo '{"error":"Cannot retry","reason":"${reason}"}' >&2
exit 1`);
    await expect(repair()).rejects.toThrow("Cannot retry");
    expect(fs.existsSync("unsafe")).toBe(false);
  });
});

describe("NativeTranscription.transcribe", () => {
  beforeEach(() => {
    const header = createWavHeader({ sampleRate: 16000, channels: 1, bitDepth: 16, dataSize: 2 });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.from([3, 1])]));
  });

  it.each([
    ["C++", "C#", "F#"],
    ["OAuth2", "IPv6", "k8s"],
    ["KeyboardLayout", "pnpm", "SQL"],
    ["VirtualKeyboard", "C#", "OAuth2"],
    ["TypeScript", "MonkeyType", "HotkeyHandler"],
    ["TypeScript", "KEYS", "SQL"],
    ["TypeScript", "UserKeyboard", "ClientKeynote"],
    ["AVCaptureSession", "HTTPCookie", "GitHub"],
    ["useHotKeyHandler", "KeyDown", "k8s"],
    ["IDisposable", "UIDevice", "C#"],
    ["Vue.js", "Next.js", "i18n"],
    ["SpeechRecognizer", "NativeRecognizer", "WindowRecognizer"],
  ])("preserves %s, %s and %s from the title probe to speech stdin", async (...terms) => {
    const json = JSON.stringify(terms);
    appStub("dictation-target", `test "$*" = "--window-terms"
printf '%s' '${json}'`);
    appStub(BINARY_NAME, `test "$#" = 4
test "$4" = "--window-terms-stdin"
test "$(cat)" = '${json}'
echo 認識した文`);
    const hints = await withPlatform("darwin", () => NativeTranscription.captureWindowTerms(new AbortController().signal));
    expect(hints).toEqual(terms);
    const result = withPlatform("darwin", () =>
      NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, undefined, { getTerms: () => hints }));
    expect(await result).toMatchObject({ text: "認識した文" });
  });

  it.each(["OAuth20", "k8s\n", "C++17", "pnpm-lock.yaml", "APIKey", "SessionID", "project"])(
    "discards the entire hint list at speech launch if it contains %s", async (invalid) => {
      appStub(BINARY_NAME, `# --window-terms-stdin
test "$#" = 3 && test -z "$(cat)" || exit 7
echo plain`);
      const result = withPlatform("darwin", () =>
        NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, undefined, { getTerms: () => ["C#", invalid] }));
      expect(await result).toMatchObject({ text: "plain" });
    },
  );

  it("sends hints only over stdin to the app's helper for local previews and final dictation", async () => {
    writeStub("#!/bin/sh\n# --window-terms-stdin\nexit 5\n");
    appStub(BINARY_NAME, `test "$#" = 4
test "$2 $3 $4" = "--language ja-JP --window-terms-stdin"
if env | grep -q PrivateHint; then exit 7; fi
test "$(cat)" = '["pnpm","PrivateHint","Node.js"]'
case "$1" in
  --local-only=audio.wav) echo preview ;;
  audio.wav) echo final ;;
  *) exit 8 ;;
esac`);
    const hints = () => ["pnpm", "PrivateHint", "Node.js"];
    const preview = withPlatform("darwin", () =>
      NativeTranscription.pretranscribeMeetingPart("audio.wav", "ja", undefined, { getTerms: hints }));
    expect(await preview).toBe("preview");
    const final = withPlatform("darwin", () =>
      NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, undefined, { getTerms: hints }));
    expect(await final).toMatchObject({ text: "final" });
  });

  it("never hands private data to a launch-directory helper when the app helper is outdated", async () => {
    appStub(BINARY_NAME, "exit 5");
    writeStub(`#!/bin/sh
# --window-terms-stdin
test "$#" = 3 && test -z "$(cat)" || exit 7
echo plain`);
    const hints = vi.fn(() => ["PrivateHint"]);
    const preview = withPlatform("darwin", () =>
      NativeTranscription.pretranscribeMeetingPart("audio.wav", "ja", undefined, { getTerms: hints }));
    expect(await preview).toBe("plain");
    expect(hints).not.toHaveBeenCalled();
  });

  it("checks consent again for each dictation chunk and omits revoked hints", async () => {
    const dataSize = 80 * 16000 * 2;
    const header = createWavHeader({ sampleRate: 16000, channels: 1, bitDepth: 16, dataSize });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.alloc(dataSize, 6)]));
    appStub(BINARY_NAME, `if [ "$#" = 4 ]; then
  test "$4" = "--window-terms-stdin"
  test "$(cat)" = '["pnpm"]'
  echo 冒頭
else
  test "$#" = 3 && test -z "$(cat)" || exit 7
  echo 結論
fi`);
    const hints = vi.fn<NativeTranscription.WindowTerms>().mockReturnValueOnce(["pnpm"]);
    const result = withPlatform("darwin", () =>
      NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, undefined, { getTerms: hints }));
    expect(await result).toMatchObject({ text: "冒頭結論" });
    expect(hints).toHaveBeenCalledTimes(2);
  });

  it("preserves permission help without forwarding private diagnostics", async () => {
    appStub(BINARY_NAME, `test "$4" = "--window-terms-stdin"
echo '{"error":"PrivateHint","reason":"speech-permission"}' >&2
exit 1`);
    const result = withPlatform("darwin", () =>
      NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, undefined, { getTerms: () => ["PrivateHint"] }));
    await expect(result).rejects.toMatchObject({
      message: "Speech recognition permission is required. Check System Settings > Privacy & Security > Speech Recognition.",
    });
  });

  it.each([false, true])("keeps private diagnostics out of recognition errors (no speech=%s)", async (silent) => {
    appStub(BINARY_NAME, `test "$4" = "--window-terms-stdin"
test "$(cat)" = '["PrivateHint"]'
echo '{"error":"PrivateHint","reason":"${silent ? "no-speech" : "unavailable"}","onDevice":true}' >&2
exit 1`);
    const result = withPlatform("darwin", () =>
      NativeTranscription.pretranscribeMeetingPart("audio.wav", "ja", undefined, { getTerms: () => ["PrivateHint"] }));
    await expect(result).rejects.toThrow(silent ? "No speech detected" : "Native transcription failed");
    if (silent) await expect(result).rejects.toBeInstanceOf(NoSpeechError);
  });

  it("runs the native helper for all parts and returns the entire ordered text", async () => {
    const dataSize = 120 * 16000 * 2;
    const header = createWavHeader({ sampleRate: 16000, channels: 1, bitDepth: 16, dataSize });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.alloc(dataSize, 6)]));
    writeStub(`#!/usr/bin/env bash
if [ ! -f first ]; then touch first; echo 冒頭
elif [ ! -f second ]; then touch second; echo 中盤
else echo 結論
fi
`);
    expect(await NativeTranscription.transcribe("audio.wav", "ja")).toBe("冒頭中盤結論");
  });

  it("finishes two minutes of dictation with one helper call after two verified previews", async () => {
    const second = 16000 * 2;
    const pcm = Buffer.alloc(120 * second, 6);
    const header = createWavHeader({ sampleRate: 16000, channels: 1, bitDepth: 16, dataSize: pcm.length });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), pcm]));
    const bytes = cutAtPause(pcm.subarray(0, 45 * second), 40 * second, 16000, 2);
    const digest = createHash("sha256").update(pcm.subarray(0, bytes)).digest("hex");
    const preview = new Map([
      [0, { bytes, digest, result: "冒頭" }],
      [bytes, { bytes, digest, result: "中盤" }],
    ]);
    writeStub(`#!/usr/bin/env bash
echo "$(wc -c < "$1")" >> sizes
echo 結論
`);
    expect(await NativeTranscription.transcribe("audio.wav", "ja", preview)).toBe("冒頭中盤結論");
    expect(fs.readFileSync("sizes", "utf8").trim()).toBe(String(pcm.length - 2 * bytes + 44));
  });

  it("throws the reported reason when stderr contains an error", async () => {
    writeStub(
      '#!/usr/bin/env bash\necho \'{"error":"speech recognition unavailable"}\' >&2\nexit 1\n',
    );
    await expect(
      NativeTranscription.transcribe("audio.wav", "ja"),
    ).rejects.toThrow("speech recognition unavailable");
  });

  it.each([false, true])("preserves the helper's onDevice=%s on a strict no-speech failure", async (onDevice) => {
    writeStub(`#!/usr/bin/env bash
echo '{"status":"started"}' >&2
echo '{"error":"音声なし","reason":"no-speech","onDevice":${onDevice}}' >&2
exit 1
`);
    const result = NativeTranscription.transcribe("audio.wav", "ja");
    await expect(result).rejects.toBeInstanceOf(NoSpeechError);
    await expect(result).rejects.toMatchObject({ message: "音声なし", onDevice });
  });

  const silent = '{"error":"No speech detected","reason":"no-speech","onDevice":true}';
  it.each([
    ['{"error":"No speech detected"}', "", 1],
    ['{"error":"No speech detected","reason":"no-speech","onDevice":"true"}', "", 1],
    [silent, "partial", 1],
    [silent, "", 3],
    [silent, "", 0],
    [`${silent}\n{"error":"unavailable"}`, "", 1],
    [`${silent}\n{"status":"completed"}`, "", 1],
  ])("rejects ambiguous helper output (%s, %s, exit %i)", async (stderr, stdout, code) => {
    writeStub(`#!/usr/bin/env bash
echo '${stderr}' >&2
printf '%s' '${stdout}'
exit ${code}
`);
    const result = NativeTranscription.transcribeMeeting("audio.wav", "en");
    await expect(result).rejects.toBeInstanceOf(Error);
    await expect(result).rejects.not.toBeInstanceOf(NoSpeechError);
  });

  it("retains later meeting speech without retrying a server request", async () => {
    const dataSize = 80 * 16000 * 2;
    const header = createWavHeader({ sampleRate: 16000, channels: 1, bitDepth: 16, dataSize });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.alloc(dataSize, 6)]));
    writeStub(`#!/usr/bin/env bash
if [ ! -f first ]; then
  touch first
  echo '{"error":"音声なし","reason":"no-speech","onDevice":false}' >&2
  exit 1
fi
echo 結論
`);
    const first = await NativeTranscription.transcribeMeeting("audio.wav", "ja");
    expect(first).toEqual({ text: "[00:00–00:40 未認識]結論", incomplete: true,
        plan: { rate: 16000, channels: 1, frames: 1280000,
          gaps: [{ startFrame: 0, endFrame: 638400, textOffset: 0, segmentIndex: 0 }] },
        segments: [{ atMs: 0, text: "[00:00–00:40 未認識]" }, { atMs: 39_900, text: "結論" }] });
    ok(first.segments && first.plan);
    writeStub("#!/usr/bin/env bash\necho 冒頭\n");
    await expect(NativeTranscription.transcribeMeeting("audio.wav", "ja", undefined, {
      text: first.text, segments: first.segments, plan: first.plan,
    })).resolves.toEqual({ text: "冒頭結論", incomplete: false, repaired: true,
      segments: [{ atMs: 0, text: "冒頭" }, { atMs: 39_900, text: "結論" }] });
  });

  it("keeps later dictation after a remote no-speech result and repairs it only on request", async () => {
    const dataSize = 80 * 16000 * 2;
    const header = createWavHeader({ sampleRate: 16000, channels: 1, bitDepth: 16, dataSize });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.alloc(dataSize, 6)]));
    writeStub(`#!/usr/bin/env bash
[[ "$2" = "--language" && "$3" = "ja-JP" ]] || exit 3
if [ ! -f first ]; then
  touch first
  echo '{"error":"No speech detected","reason":"no-speech","onDevice":false}' >&2
  exit 1
fi
echo 結論
`);
    const first = await NativeTranscription.transcribeDictation("audio.wav", "ja");
    expect(first).toMatchObject({ text: "[00:00–00:40 未認識]結論", incomplete: true });
    ok(first.segments && first.plan);
    appStub(BINARY_NAME, `test "$4" = "--strict-file-locale"
echo 冒頭
echo '{"status":"completed"}' >&2`);
    const retry = { text: first.text, segments: first.segments, plan: first.plan };
    await expect(withPlatform("darwin", () => NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, retry)))
      .resolves.toEqual({ text: "冒頭結論", incomplete: false, repaired: true });
  });

  it.each([
    ['echo \'{"status":"completed"}\' >&2', /No speech recognized/],
    ['echo \'{"error":"Unavailable"}\' >&2; exit 1', /Unavailable/],
  ] as const)("aborts dictation on unclassified helper output %s", async (failure, reason) => {
    const dataSize = 80 * 16000 * 2;
    const header = createWavHeader({ sampleRate: 16000, channels: 1, bitDepth: 16, dataSize });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.alloc(dataSize, 6)]));
    writeStub(`#!/usr/bin/env bash
if [ ! -f first ]; then touch first; echo 冒頭; exit 0; fi
${failure}
`);
    await expect(NativeTranscription.transcribeDictation("audio.wav", "ja")).rejects.toThrow(reason);
  });

  const localFailure = '{"error":"task failed","reason":"recognition","onDevice":true}';
  it("録音中に端末内の認識だけが失敗したら、ヒントを伏せて区間の失敗を伝える", async () => {
    appStub(BINARY_NAME, `test "$1" = "--local-only=audio.wav"
test "$4" = "--window-terms-stdin"
test "$(cat)" = '["PrivateHint"]'
echo '{"status":"started"}' >&2
echo '{"error":"PrivateHint","reason":"recognition","onDevice":true}' >&2
exit 1`);
    const result = withPlatform("darwin", () =>
      NativeTranscription.pretranscribeMeetingPart("audio.wav", "ja", undefined, { getTerms: () => ["PrivateHint"] }));
    await expect(result).rejects.toBeInstanceOf(SpeechSectionError);
    await expect(result).rejects.toHaveProperty("message", "Native transcription failed");
  });

  it.each([
    ['{"error":"Permission denied","reason":"speech-permission","onDevice":true}', "", 1],
    ['{"error":"Unavailable","reason":"language","onDevice":true}', "", 1],
    ['{"error":"task failed","reason":"recognition","onDevice":false}', "", 1],
    ['{"error":"task failed","reason":"recognition","onDevice":"true"}', "", 1],
    [localFailure, "partial", 1],
    [localFailure, "", 3],
    [`${localFailure}\n${localFailure}`, "", 1],
    [`${localFailure}\n{"status":"completed"}`, "", 1],
    [`{"status":"completed"}\n${localFailure}`, "", 1],
    [`${silent}\n${localFailure}`, "", 1],
  ])("権限・設定・端末外の失敗や矛盾した通知では先行処理を止める（%s, %s, exit %i）", async (stderr, stdout, code) => {
    writeStub(`#!/bin/sh
echo '${stderr}' >&2
printf '%s' '${stdout}'
exit ${code}
`);
    const result = NativeTranscription.pretranscribeMeetingPart("audio.wav", "ja");
    await expect(result).rejects.toBeInstanceOf(Error);
    await expect(result).rejects.not.toBeInstanceOf(SpeechSectionError);
    await expect(result).rejects.not.toBeInstanceOf(NoSpeechError);
  });

  it.each(["dictation", "meeting"])("録音の途中で端末内の認識が失敗しても次の区間まで読み進める（%s）", async mode => {
    const dataSize = 120 * 16_000 * 2;
    const header = createWavHeader({ sampleRate: 16_000, channels: 1, bitDepth: 16, dataSize });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.alloc(dataSize, 6)]));
    writeStub(`#!/usr/bin/env bash
if [ ! -f first ]; then touch first; echo 前; exit 0; fi
if [ ! -f second ]; then touch second; echo '${localFailure}' >&2; exit 1; fi
echo 後
`);
    const transcribe = mode === "dictation" ? NativeTranscription.transcribeDictation : NativeTranscription.transcribeMeeting;
    await expect(transcribe("audio.wav", "ja")).resolves.toMatchObject({
      text: "前[00:40–01:20 未認識]後", incomplete: true,
      // Equal volume makes the pause search choose the 39.9 s midpoint at each cut.
      plan: { gaps: [{ startFrame: 638_400, endFrame: 1_276_800 }] },
    });
  });

  function failAfterPartialRecognition(failure: string) {
    const dataSize = 1_862_400 * 2;
    const header = createWavHeader({ sampleRate: 48000, channels: 1, bitDepth: 16, dataSize });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.alloc(dataSize, 6)]));
    writeStub(`#!/usr/bin/env bash
if [ ! -f first ]; then
  touch first
  echo 前。
  echo '{"status":"completed","firstWord":0,"lastWordEnd":30.8}' >&2
  exit 0
fi
echo '${failure}' >&2
exit 1
`);
  }

  it.each([
    ["dictation", "task failed"], ["meeting", "task failed"],
    ["dictation", "Transcription timed out after 5 minutes"], ["meeting", "Transcription timed out after 5 minutes"],
  ])("追加認識だけが端末内で失敗したら初回の発話と八秒の再試行位置を残す（%s %s）", async (mode, error) => {
    failAfterPartialRecognition(JSON.stringify({ error, reason: "recognition", onDevice: true }));
    const transcribe = mode === "dictation" ? NativeTranscription.transcribeDictation : NativeTranscription.transcribeMeeting;
    await expect(transcribe("audio.wav", "ja")).resolves.toMatchObject({
      text: "前。[00:31–00:39 未認識]", incomplete: true,
      plan: { gaps: [{ startFrame: 1_478_400, endFrame: 1_862_400 }] },
    });
    await expect(transcribe("audio.wav", "ja")).rejects.toThrow(error);
  });

  it.each([
    '{"error":"Permission denied","reason":"speech-permission"}',
    '{"error":"Transcription timed out after 5 minutes"}',
    '{"error":"task failed","reason":"recognition","onDevice":false}',
    `${localFailure}\n{"status":"completed"}`,
    `${localFailure}\n${localFailure}`,
  ])("追加認識の権限エラーや端末外の失敗、矛盾した通知は伝える (%s)", async failure => {
    failAfterPartialRecognition(failure);
    await expect(NativeTranscription.transcribeDictation("audio.wav", "ja")).rejects.toThrow();
  });

  it("returns the trimmed stdout on success even when stderr is empty", async () => {
    writeStub("#!/usr/bin/env bash\nprintf '  hello world  \\n'\nexit 0\n");
    const result = await NativeTranscription.transcribe(
      "audio.wav",
      "en-US",
    );
    expect(result).toBe("hello world");
  });

  it("skips a non-JSON informational stderr line instead of throwing", async () => {
    writeStub(
      "#!/usr/bin/env bash\necho 'loading acoustic model...' >&2\nprintf 'hello world\\n'\nexit 0\n",
    );
    const result = await NativeTranscription.transcribe(
      "audio.wav",
      "en-US",
    );
    expect(result).toBe("hello world");
  });

  it("reports the exit code when the binary fails without a JSON error line", async () => {
    // 非 JSON 行は無条件でスキップされるため、stderr が非 JSON のみで
    // 終了コードが非ゼロの場合に到達するのはこの分岐だけになる。
    writeStub(
      "#!/usr/bin/env bash\necho 'unexpected crash' >&2\nexit 3\n",
    );
    await expect(
      NativeTranscription.transcribe("audio.wav", "en-US"),
    ).rejects.toThrow(/exit code: 3/);
  });

  it("converts an ISO 639-1 language code to BCP 47 before invoking the binary", async () => {
    // toBcp47() は非 export のため、スタブが受け取った argv をそのまま
    // stdout へ返すことで間接的に変換結果を確認する。
    writeStub(
      "#!/usr/bin/env bash\necho '{\"status\":\"ok\"}' >&2\necho \"$@\"\n",
    );
    const result = await NativeTranscription.transcribe(
      "audio.wav",
      "ja",
    );
    expect(result).toBe("audio.wav --language ja-JP");
  });

  it("passes an already-BCP47 language code through unchanged", async () => {
    writeStub(
      "#!/usr/bin/env bash\necho '{\"status\":\"ok\"}' >&2\necho \"$@\"\n",
    );
    const result = await NativeTranscription.transcribe(
      "audio.wav",
      "en-US",
    );
    expect(result).toBe("audio.wav --language en-US");
  });
});

it("retries a completed Apple Speech result with only the last words of a long utterance", async () => {
  const dataSize = 40 * 16000 * 2;
  const header = createWavHeader({ sampleRate: 16000, channels: 1, bitDepth: 16, dataSize });
  fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.alloc(dataSize, 6)]));
  writeStub(`#!/usr/bin/env bash
if [ "$1" = audio.wav ]; then
  echo '{"status":"completed","firstWord":36,"lastWordEnd":39.5}' >&2
  echo 最後
elif [ ! -f first ]; then touch first; echo 最初
else echo 中盤と最後
fi
`);
  expect(await NativeTranscription.transcribe("audio.wav", "ja")).toBe("最初中盤と最後");
});

describe("native meeting timing", () => {
  beforeEach(() => {
    const dataSize = 15 * 16000 * 2;
    const header = createWavHeader({ sampleRate: 16000, channels: 1, bitDepth: 16, dataSize });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.alloc(dataSize, 6)]));
  });

  it("uses real word times for breaks, preserving punctuation and UTF-16 text", async () => {
    writeStub(`#!/usr/bin/env bash
printf '%s' '📆です。明日、伺います。'
echo '{"status":"completed","firstWord":0.5,"lastWordEnd":14,"words":[[0,0.5,1],[2,1,2],[5,5.5,6],[8,6.1,14]]}' >&2
`);
    const meeting = await NativeTranscription.transcribeMeeting("audio.wav", "ja");
    expect(meeting.segments).toEqual([
      { atMs: 500, text: "📆です。" },
      { atMs: 5500, text: "明日、伺います。" },
    ]);
    expect(meeting.text).toBe("📆です。明日、伺います。");
  });

  it("keeps the whole phrase at its first word when the helper has no word list", async () => {
    writeStub(`#!/usr/bin/env bash
echo 'Hello.'
echo '{"status":"completed","firstWord":1.125,"lastWordEnd":10}' >&2
`);
    const meeting = await NativeTranscription.transcribeMeeting("audio.wav", "en");
    expect(meeting.segments).toEqual([{ atMs: 1125, text: "Hello." }]);
  });

  it("never supplies a positional audio file to an older helper in local-only mode", async () => {
    writeStub(`#!/usr/bin/env bash
[[ "$1" = "--local-only=audio.wav" && "$2" = "--language" && "$3" = "ja-JP" && "$#" = 3 ]] || exit 3
echo 'local'
`);
    expect(await NativeTranscription.pretranscribeMeetingPart("audio.wav", "ja")).toBe("local");
  });
});
