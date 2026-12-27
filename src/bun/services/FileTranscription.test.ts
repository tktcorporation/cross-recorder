import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { DOWNLOADS_DIR } from "../../shared/constants.js";
import type { FileTranscriptionCommand, FileTranscriptionState } from "../../shared/fileTranscription.js";
import * as FileService from "./FileService.js";
import { FileTranscription } from "./FileTranscription.js";
import { LocalFileError, transcribeLocalFile } from "./LocalAudioFile.js";

const home = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  return mkdtempSync(join(tmpdir(), "cross-recorder-transcript-"));
});
vi.mock("node:os", async (original) => ({
  ...await original<typeof import("node:os")>(), homedir: () => home,
}));
vi.mock("./LocalAudioFile.js", async (original) => ({
  ...await original<typeof import("./LocalAudioFile.js")>(), transcribeLocalFile: vi.fn(),
}));

const downloads = join(home, DOWNLOADS_DIR);
const recognize = vi.mocked(transcribeLocalFile);
beforeEach(() => { recognize.mockReset(); });
afterAll(() => rmSync(home, { recursive: true, force: true }));

function setup() {
  const host = {
    choose: vi.fn<() => Promise<string[]>>().mockResolvedValue([]),
    reveal: vi.fn(),
    publish: vi.fn<(state: FileTranscriptionState) => void>(),
    blocked: vi.fn(() => false),
    requestSpeech: vi.fn().mockResolvedValue({ success: true }),
  };
  const job = new FileTranscription(host);
  const choose = (language = "pt-PT") => job.command({ action: "choose", language, revision: job.state.revision });
  const waitFor = async (phase: FileTranscriptionState["phase"]) => {
    await vi.waitFor(() => expect(job.state.phase).toBe(phase), { interval: 5 });
    return job.state;
  };
  return { job, host, choose, waitFor };
}

it("only accepts native choices for the current menu session and ignores delayed duplicates after cancel", async () => {
  const { job, host, choose, waitFor } = setup();
  expect(await choose()).toEqual({ phase: "idle", revision: 0 });
  job.open("zh_hant_TW");
  expect(job.state).toEqual({ phase: "ready", revision: 1, language: "zh-Hant-TW" });
  for (const command of [
    null, {}, { action: "open", revision: 1 }, { action: "choose", language: "ja" },
    { action: "choose", language: "ja", revision: 1, path: "/untrusted.wav" },
  ]) {
    expect(await job.command(command as FileTranscriptionCommand)).toMatchObject({ phase: "ready", revision: 1 });
  }
  const command = { action: "choose", language: "en-GB", revision: 1 } as const;
  const choosing = await job.command(command);
  expect(choosing.phase).toBe("choosing");
  expect(host.choose).not.toHaveBeenCalled();
  expect(await job.command({ action: "dismiss", revision: choosing.revision })).toEqual(choosing);
  expect(await waitFor("ready")).toEqual({ phase: "ready", revision: 3, language: "en-GB" });
  expect(await job.command(command)).toEqual(job.state);
  expect(host.choose).toHaveBeenCalledOnce();
  expect(recognize).not.toHaveBeenCalled();
});

it("ignores queued commands after quit approval without sending to a closing window", async () => {
  const { job, host } = setup();
  job.open("ja");
  const revision = job.state.revision;
  job.dispose();
  expect((await job.command({ revision, action: "choose", language: "ja" })).phase).toBe("idle");
  expect(host.publish).toHaveBeenCalledOnce();
  expect(host.choose).not.toHaveBeenCalled();
});

it("rechecks recording activity before and after the synchronous picker", async () => {
  const { job, host, choose, waitFor } = setup();
  job.open();
  host.blocked.mockReturnValueOnce(false).mockReturnValueOnce(true);
  await choose();
  expect((await waitFor("error")).error).toBe("busy");
  expect(host.choose).not.toHaveBeenCalled();
  host.choose.mockImplementationOnce(async () => {
    host.blocked.mockReturnValue(true);
    return [join(home, "sample.mp3")];
  });
  await choose();
  expect((await waitFor("error")).error).toBe("busy");
  expect(host.choose).toHaveBeenCalledOnce();
  expect(recognize).not.toHaveBeenCalled();
});

it("keeps one job across reopen, publishes a private UTF-8 download and forgets the result on dismissal", async () => {
  const { job, host, choose, waitFor } = setup();
  const source = join(home, ".予定, notes.WAV");
  const previous = join(downloads, "予定, notes.txt");
  const output = join(downloads, "予定, notes (1).txt");
  mkdirSync(downloads, { recursive: true });
  writeFileSync(previous, "keep");
  writeFileSync(source, "original");
  host.choose.mockResolvedValue([source]);
  const speech = Promise.withResolvers<{ text: string; incomplete: boolean }>();
  recognize.mockReturnValueOnce(speech.promise);
  job.open("ja");
  await choose();
  const working = await waitFor("working");
  expect(recognize).toHaveBeenCalledExactlyOnceWith(source, "pt-PT");
  job.open("en");
  expect(await choose("de")).toEqual(working);
  expect(await job.command({ action: "dismiss", revision: working.revision })).toEqual(working);
  expect(job.isBusy()).toBe(true);
  const text = "個人用テキスト\nLine two.";
  speech.resolve({ text, incomplete: false });
  const done = await waitFor("done");
  expect(job.isBusy()).toBe(false);
  expect(done).toEqual({ phase: "done", revision: 4, outputName: "予定, notes (1).txt" });
  expect(readFileSync(output, "utf8")).toBe(text);
  if (process.platform !== "win32") expect(statSync(output).mode & 0o777).toBe(0o600);
  expect(readFileSync(source, "utf8")).toBe("original");
  expect(readFileSync(previous, "utf8")).toBe("keep");
  expect(JSON.stringify(host.publish.mock.calls)).not.toContain(home);
  expect(JSON.stringify(host.publish.mock.calls)).not.toContain(text.split("\n")[0]);
  job.open();
  expect(host.publish).toHaveBeenLastCalledWith(done);
  expect(await choose()).toEqual(done);
  const reveal = { action: "reveal", revision: done.revision } as const;
  await job.command(reveal);
  await vi.waitFor(() => expect(host.reveal).toHaveBeenCalledExactlyOnceWith(output));
  const idle = await job.command({ action: "dismiss", revision: done.revision });
  expect(idle).toEqual({ phase: "idle", revision: 5 });
  job.open();
  await job.command(reveal);
  await job.command({ ...reveal, revision: job.state.revision });
  expect(host.reveal).toHaveBeenCalledOnce();
  expect(host.choose).toHaveBeenCalledOnce();
});

it.each(["removed", "replaced"])("retains gap times and refuses to reveal a %s result", async (change) => {
  const { job, host, choose, waitFor } = setup();
  const stem = change === "removed" ? ".." : "日".repeat(80);
  host.choose.mockResolvedValue([join(home, stem + ".m4a")]);
  const text = "First [00:00:03–00:00:12 Unrecognized] last";
  recognize.mockResolvedValue({ text, incomplete: true });
  job.open();
  await choose();
  const { revision, outputName } = await waitFor("partial");
  expect(outputName).toMatch(/^(Transcript|日+) \(partial\)\.txt$/);
  const path = join(downloads, outputName ?? "");
  expect(readFileSync(path, "utf8")).toBe(text);
  renameSync(path, join(home, change));
  if (change === "replaced") writeFileSync(path, "different");
  await job.command({ action: "reveal", revision });
  expect((await waitFor("error")).error).toBe("reveal");
  expect(host.reveal).not.toHaveBeenCalled();
});

it("keeps native errors, private paths and unsaved text out of every status", async ({ onTestFinished }) => {
  const { job, host, choose, waitFor } = setup();
  job.open("");
  expect(await choose("auto")).toMatchObject({ phase: "error", error: "language" });
  expect(host.choose).not.toHaveBeenCalled();
  for (const paths of [["relative.wav"], [join(home, "clip.flac")], [join(home, "a.wav"), join(home, "b.wav")]]) {
    host.choose.mockResolvedValueOnce(paths);
    await choose();
    expect((await waitFor("error")).error).toBe("unsupported");
  }
  expect(recognize).not.toHaveBeenCalled();
  const secret = new Error("sensitive-text");
  host.choose.mockRejectedValueOnce(secret).mockResolvedValue([join(home, "private.mp3")]);
  recognize.mockRejectedValueOnce(new LocalFileError("decode")).mockRejectedValueOnce(secret)
    .mockResolvedValueOnce({ text: " ", incomplete: false })
    .mockResolvedValueOnce({ text: secret.message, incomplete: false });
  const save = vi.spyOn(FileService, "saveMinutesDownload").mockRejectedValueOnce(secret);
  onTestFinished(() => save.mockRestore());
  for (const code of ["access", "decode", "recognition", "no-speech", "save"]) {
    await choose();
    expect((await waitFor("error")).error).toBe(code);
  }
  expect(save).toHaveBeenCalledOnce();
  expect(JSON.stringify(host.publish.mock.calls)).not.toMatch(/sensitive-text|private/);
});
