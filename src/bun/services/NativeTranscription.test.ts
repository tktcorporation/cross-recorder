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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createWavHeader } from "../../mainview/audio/WavEncoder.js";
import * as NativeTranscription from "./NativeTranscription.js";
import { cutAtPause, NoSpeechError } from "./SpeechChunks.js";
import { withPlatform } from "./testHelpers/platformMock.js";

const BINARY_NAME = "transcribe-audio";

let tempDir: string;
let originalCwd: string;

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
function writeStub(script: string): void {
  const binDir = path.join(tempDir, "build", "native");
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, BINARY_NAME), script, { mode: 0o755 });
}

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

describe("NativeTranscription.transcribe", () => {
  beforeEach(() => {
    const header = createWavHeader({ sampleRate: 16000, channels: 1, bitDepth: 16, dataSize: 2 });
    fs.writeFileSync("audio.wav", Buffer.concat([Buffer.from(header), Buffer.from([3, 1])]));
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
    writeStub("#!/usr/bin/env bash\necho 冒頭\n");
    await expect(NativeTranscription.transcribeDictation("audio.wav", "ja", undefined, {
      text: first.text, segments: first.segments, plan: first.plan,
    })).resolves.toEqual({ text: "冒頭結論", incomplete: false, repaired: true });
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
