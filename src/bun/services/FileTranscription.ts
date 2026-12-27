import { lstat } from "node:fs/promises";
import { basename, isAbsolute, parse } from "node:path";
import {
  fileSpeechLanguage, type FileTranscriptionCommand, type FileTranscriptionState,
} from "../../shared/fileTranscription.js";
import { saveMinutesDownload } from "./FileService.js";
import { LocalFileError, supportedAudioExtension, transcribeLocalFile } from "./LocalAudioFile.js";

type Host = {
  choose: () => Promise<string[]>;
  reveal: (path: string) => void;
  blocked: () => boolean;
  requestSpeech: () => Promise<{ success: boolean }>;
  publish: (state: FileTranscriptionState) => void | PromiseLike<void>;
};

type Download = { path: string; dev: number; ino: number; birthtimeMs: number };

function downloadName(path: string, partial: boolean) {
  const stem = parse(path).name.replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, "").replace(/^[.\s]+/u, "");
  // Leave room for the partial label, collision suffix and extension. Never
  // split a surrogate pair or let a hidden source produce a hidden result.
  let name = "";
  for (const character of stem) {
    if (Buffer.byteLength(name + character) > 200) break;
    name += character;
  }
  return (name.trimEnd() || "Transcript") + (partial ? " (partial)" : "");
}

/** One menu-initiated job, independent of the window's visibility and the Library. */
export class FileTranscription {
  private current: FileTranscriptionState = { revision: 0, phase: "idle" };
  private output?: Download;
  private requesting = false;

  constructor(private readonly host: Host) {}

  get state() { return this.current; }

  isBusy() {
    return this.current.phase === "choosing" || this.current.phase === "working";
  }

  // Invalidate commands still in transit from the closing WebView.
  dispose() {
    this.output = undefined;
    this.current = { revision: this.current.revision + 1, phase: "idle" };
  }

  open(savedLanguage?: string) {
    if (this.current.phase !== "idle") {
      void this.publish();
      return;
    }
    const language = fileSpeechLanguage(savedLanguage);
    this.update({ phase: "ready", ...(language && { language }) });
  }

  private async publish() {
    try {
      await this.host.publish(this.current);
    } catch {
      // A reloaded WebView retrieves the latest snapshot. Never log the payload.
      console.warn("[FileTranscription] Could not deliver status.");
    }
  }

  private update(next: Omit<FileTranscriptionState, "revision">) {
    this.current = { revision: this.current.revision + 1, ...next };
    void this.publish();
    return this.current;
  }

  private fail(error: NonNullable<FileTranscriptionState["error"]>) {
    this.output = undefined;
    return this.update({ phase: "error", error, language: this.current.language });
  }

  async command(command: FileTranscriptionCommand): Promise<FileTranscriptionState> {
    const { phase, revision } = this.current;
    if (phase === "idle" || this.isBusy() || command?.revision !== revision) return this.current;
    const { action } = command;
    if (Object.keys(command).some(key => key !== "revision" && key !== "action" &&
        !(action === "choose" && key === "language"))) return this.current;
    if (action === "dismiss") {
      this.output = undefined;
      return this.update({ phase: "idle" });
    }
    if (action === "reveal") {
      if (this.output) void this.reveal(this.output);
      return this.current;
    }
    const canChoose = phase === "ready" || (phase === "error" && this.current.error !== "reveal");
    if (!canChoose || this.requesting || (action !== "choose" && action !== "request-speech")) return this.current;
    if (this.host.blocked()) return this.fail("busy");

    if (command.action === "choose") {
      const language = fileSpeechLanguage(command.language);
      if (!language) return this.fail("language");
      this.update({ phase: "choosing", language });
      // The SDK wraps a synchronous native dialog. Reply to the WebView before
      // entering it and recheck for a shortcut or capture starting in between.
      setTimeout(() => { void this.run(language); }, 0);
      return this.current;
    }

    this.requesting = true;
    const result = await this.host.requestSpeech().catch(() => ({ success: false }));
    this.requesting = false;
    if (revision !== this.current.revision) return this.current;
    // A completed prompt is not a grant. The view checks macOS again.
    return result.success ? this.update({ phase: "ready", language: this.current.language }) : this.fail("access");
  }

  private async run(language: string) {
    let stage: "access" | "recognition" | "save" = "access";
    try {
      if (this.host.blocked()) return this.fail("busy");
      const paths = await this.host.choose();
      if (!paths.length) return this.update({ phase: "ready", language });
      const path = paths[0];
      if (paths.length !== 1 || typeof path !== "string" || !isAbsolute(path) || !supportedAudioExtension(path)) {
        return this.fail("unsupported");
      }
      if (this.host.blocked()) return this.fail("busy");
      this.update({ phase: "working", language });
      stage = "recognition";
      const { text, incomplete } = await transcribeLocalFile(path, language);
      if (!text.trim()) return this.fail("no-speech");
      stage = "save";
      const { filePath } = await saveMinutesDownload(downloadName(path, incomplete), text);
      const { dev, ino, birthtimeMs } = await lstat(filePath);
      this.output = { path: filePath, dev, ino, birthtimeMs };
      this.update({ phase: incomplete ? "partial" : "done", outputName: basename(filePath) });
    } catch (error) {
      // Native and filesystem exceptions can contain paths or transcript text.
      this.fail(error instanceof LocalFileError ? error.code : stage);
    }
  }

  private async reveal(output: Download) {
    try {
      const file = await lstat(output.path);
      if (this.output !== output) return;
      if (!file.isFile() || file.dev !== output.dev || file.ino !== output.ino ||
          file.birthtimeMs !== output.birthtimeMs) return this.fail("reveal");
      this.host.reveal(output.path);
    } catch {
      if (this.output === output) this.fail("reveal");
    }
  }
}
