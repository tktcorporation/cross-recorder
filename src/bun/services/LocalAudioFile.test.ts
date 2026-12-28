import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocalFileError, transcribeLocalFile } from "./LocalAudioFile.js";
import { pcmWaveHeader } from "./PcmWave.js";
import { pinPlatform, restorePlatform, withPlatform } from "./testHelpers/platformMock.js";

let directory: string;
let cwd: string;
let platform: PropertyDescriptor;
let file: string;

// Keep the app helper separate from a similarly named executable in the launch directory.
vi.mock("node:path", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:path")>();
  return { ...actual, resolve(...parts: string[]) {
    if (parts[0] === (import.meta.dir ?? import.meta.dirname) && parts[1] === "../../../build/native") {
      return actual.join(directory, "app", ...parts.slice(2));
    }
    return actual.resolve(...parts);
  } };
});

const convert = vi.hoisted(() => vi.fn<(
  command: string, args: string[], options: object, done: (error: Error | null) => void,
) => void>());
vi.mock("node:child_process", () => ({ execFile: convert }));

function wave(seconds = 1, sample = 8) {
  const pcm = Buffer.alloc(16_000 * 2 * seconds, sample);
  return Buffer.concat([pcmWaveHeader(1, 16_000, pcm.length), pcm]);
}

const complete = `echo '{"status":"completed"}' >&2`;
const noSpeech = `echo '{"error":"private diagnostic","reason":"no-speech","onDevice":true}' >&2
exit 1`;
const recognitionFailure = noSpeech.replace("no-speech", "recognition");

function helper(body: string) {
  fs.writeFileSync(join("app", "transcribe-audio"), `#!/bin/sh
set -eu
touch launched
test "$#" = 4
test "$2" = "--language"
test "$4" = "--strict-file-locale"
test -z "$(cat)"
case "$1" in
  --local-only=/*) test -f "\${1#--local-only=}" ;;
  *) exit 3 ;;
esac
${body}
`, { mode: 0o755 });
}

beforeEach(() => {
  platform = pinPlatform("darwin");
  cwd = process.cwd();
  directory = fs.mkdtempSync(join(tmpdir(), "local-speech-"));
  process.chdir(directory);
  fs.mkdirSync("app");
  file = join(directory, "--private 音声 $1.WAV");
  fs.writeFileSync(file, wave());
  convert.mockReset();
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected upload"); }));
});

afterEach(() => {
  process.chdir(cwd);
  restorePlatform(platform);
  fs.rmSync(directory, { recursive: true, force: true });
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it.each([["ja", "ja-JP"], ["en", "en-US"], ["hi", "hi-IN"], ["zh-Hant-TW", "zh-Hant-TW"]])(
  "passes %s to the local helper as %s and leaves the original PCM file intact", async (language, locale) => {
    helper(`test "$3" = "${locale}"
echo 'First words.'
${complete}`);
    await expect(transcribeLocalFile(file, language)).resolves.toEqual({ text: "First words.", incomplete: false });
    expect(convert).not.toHaveBeenCalled();
    expect(fs.readFileSync(file).equals(wave())).toBe(true);
  },
);

it.each(["MP3", "m4a"])("keeps speech on both sides of a missed passage in a %s file", async extension => {
  const input = join(directory, `--private recording.${extension}`);
  fs.writeFileSync(input, "original");
  let decoded = "";
  convert.mockImplementation((_command, args, _options, done) => {
    decoded = args.at(-1) ?? "";
    expect(fs.statSync(dirname(decoded)).mode & 0o077).toBe(0);
    fs.writeFileSync(decoded, wave(120));
    done(null);
  });
  // The second 40 s request and both of its shorter local retries hear no speech.
  helper(`echo call >> calls
case "$(wc -l < calls | tr -d ' ')" in
  1) echo 冒頭 ;;
  2|3|4) ${noSpeech} ;;
  5) echo 結論 ;;
  *) exit 5 ;;
esac
${complete}`);
  await expect(transcribeLocalFile(input, "ja")).resolves.toEqual({
    text: "冒頭\n結論\n\n未認識 · 00:40–01:20", incomplete: true,
  });
  expect(convert).toHaveBeenCalledWith("/usr/bin/afconvert",
    ["-f", "WAVE", "-d", "LEI16", input, decoded], expect.anything(), expect.anything());
  expect(fs.existsSync(dirname(decoded))).toBe(false);
  expect(fs.readFileSync(input, "utf8")).toBe("original");
});

it.each([
  ["interrupted", `echo 'unfinished prefix'; kill -KILL $$`],
  ["failed on device", recognitionFailure],
])("retains both sides of a request (%s) without treating it as silence", async (_, failure) => {
  fs.writeFileSync(file, wave(120));
  helper(`echo call >> calls
case "$(wc -l < calls | tr -d ' ')" in
  1) echo 冒頭 ;;
  2) ${failure} ;;
  3) echo 結論 ;;
  *) exit 5 ;;
esac
${complete}`);
  await expect(transcribeLocalFile(file, "ja")).resolves.toEqual({
    text: "冒頭\n結論\n\n未認識 · 00:40–01:20", incomplete: true,
  });
});

it("appends all unrecognized intervals to the TXT and preserves a matching literal in the speech", async () => {
  const original = wave(200);
  fs.writeFileSync(file, original);
  helper(`echo call >> calls
case "$(wc -l < calls | tr -d ' ')" in
  1|3|5) ${recognitionFailure} ;;
  2) echo 'Say [01:20–02:00 Unrecognized]' ;;
  4) echo 'again.' ;;
  *) exit 5 ;;
esac
${complete}`);
  await expect(transcribeLocalFile(file, "en")).resolves.toEqual({
    text: "Say [01:20–02:00 Unrecognized]\nagain.\n\nUnrecognized · 00:00–00:40, 01:20–02:00, 02:40–03:20",
    incomplete: true,
  });
  expect(fs.readFileSync(file).equals(original)).toBe(true);
});

it("reports failure rather than silence when no section completed", async () => {
  fs.writeFileSync(file, wave(80));
  helper(`echo call >> calls
case "$(wc -l < calls | tr -d ' ')" in
  1|2|3) ${noSpeech} ;;
  4) ${recognitionFailure} ;;
  *) exit 5 ;;
esac`);
  await expect(transcribeLocalFile(file, "ja")).rejects.toMatchObject({ code: "recognition" });
  expect(fs.readFileSync("calls", "utf8")).toBe("call\n".repeat(4));
});

it.each([
  ['echo \'{"error":"private diagnostic","reason":"speech-permission"}\' >&2; exit 1', "access"],
  ['echo \'{"error":"private diagnostic","reason":"language"}\' >&2; exit 1', "language"],
  ["echo 'unfinished prefix'", "recognition"],
])("still stops the entire file on a fatal failure (%s)", async (failure, code) => {
  fs.writeFileSync(file, wave(120));
  helper(`echo call >> calls
if test "$(wc -l < calls | tr -d ' ')" = 1; then
  echo 冒頭
  ${complete}
else
  ${failure}
fi`);
  await expect(transcribeLocalFile(file, "ja")).rejects.toMatchObject({ code });
  expect(fs.readFileSync("calls", "utf8")).toBe("call\ncall\n");
});

it("does not launch a stale app helper or a launch-directory substitute", async () => {
  fs.mkdirSync("build/native", { recursive: true });
  fs.writeFileSync("build/native/transcribe-audio", "#!/bin/sh\n# --strict-file-locale\ntouch unsafe", { mode: 0o755 });
  fs.writeFileSync("app/transcribe-audio", "#!/bin/sh\n# --local-only=\ntouch unsafe", { mode: 0o755 });
  await expect(transcribeLocalFile(file, "en")).rejects.toMatchObject({ code: "recognition" });
  expect(fs.existsSync("unsafe")).toBe(false);
});

it("rejects invalid languages, unsupported inputs and non-regular files before launching", async () => {
  helper("exit 9");
  for (const language of ["", "und", "auto", "--check", "ja JP"]) {
    await expect(transcribeLocalFile(file, language)).rejects.toMatchObject({ code: "language" });
  }
  fs.symlinkSync(file, "link.mp3");
  fs.mkdirSync("folder.wav");
  for (const invalid of ["link.mp3", "folder.wav", "missing.m4a"]) {
    await expect(transcribeLocalFile(join(directory, invalid), "ja")).rejects.toMatchObject({ code: "access" });
  }
  await expect(transcribeLocalFile("relative.wav", "ja")).rejects.toBeInstanceOf(LocalFileError);
  await expect(transcribeLocalFile(file + ".aac", "ja")).rejects.toMatchObject({ code: "unsupported" });
  await expect(withPlatform("linux", () => transcribeLocalFile(file, "ja"))).rejects.toMatchObject({ code: "unsupported" });
  fs.truncateSync(file, 60);
  await expect(transcribeLocalFile(file, "ja")).rejects.toMatchObject({ code: "decode" });
  expect(fs.existsSync("launched")).toBe(false);
  expect(convert).not.toHaveBeenCalled();
});

it("removes even a partial decoded file and discards the decoder's raw error", async () => {
  const input = join(directory, "private.mp3");
  fs.writeFileSync(input, "unreadable");
  let decoded = "";
  convert.mockImplementation((_command, args, _options, done) => {
    decoded = args.at(-1) ?? "";
    fs.writeFileSync(decoded, "truncated");
    done(new Error(input));
  });
  helper("exit 9");
  await expect(transcribeLocalFile(input, "ja")).rejects.toMatchObject({ code: "decode", message: "decode" });
  expect(fs.existsSync(dirname(decoded))).toBe(false);
  expect(fs.existsSync("launched")).toBe(false);
});

it("classifies digital silence without submitting it", async () => {
  fs.writeFileSync(file, wave(1, 0));
  helper("exit 9");
  await expect(transcribeLocalFile(file, "ja")).rejects.toMatchObject({ code: "no-speech" });
  expect(fs.existsSync("launched")).toBe(false);
});

it.each([
  [noSpeech, "no-speech"],
  [noSpeech.replace("true", "false"), "recognition"],
  ['echo \'{"error":"private diagnostic","reason":"speech-permission"}\' >&2; exit 1', "access"],
  ['echo \'{"error":"private diagnostic","reason":"language"}\' >&2; exit 1', "language"],
  ['echo \'{"error":"private diagnostic"}\' >&2; exit 1', "recognition"],
  ['echo "private words"; exit 0', "recognition"],
  [complete, "recognition"],
])("sanitizes native failures (%s)", async (body, code) => {
  helper(body);
  const result = transcribeLocalFile(file, "ja");
  await expect(result).rejects.toBeInstanceOf(LocalFileError);
  await expect(result).rejects.toMatchObject({ code, message: code });
});
