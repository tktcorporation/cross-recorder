import { Effect } from "effect";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { formatDictation } from "../../shared/formatDictation.js";
import type { DictationResult, TranscriptionResult } from "../../shared/types.js";
import { startTranscription } from "./TranscriptionService.js";

type Target = {
  insert: (text: string) => Promise<string>;
  cancel: () => void;
};

function openTarget(): Target | null {
  const file = process.platform === "darwin" ? "dictation-target"
    : process.platform === "win32" ? "dictation-target.exe"
    : process.platform === "linux" ? "dictation-target.py" : null;
  if (!file) return null;

  // Electrobun copies build/native to app/native alongside app/bun/index.js.
  // Resolve relative to our own code, never a caller's working directory.
  const dir = import.meta.dir ?? import.meta.dirname;
  const helper = path.basename(dir) === "services"
    ? path.resolve(dir, "../../../build/native", file)
    : path.resolve(dir, "../native", file);
  if (!existsSync(helper)) return null;
  const command = process.platform === "linux" ? ["/usr/bin/python3", helper] : [helper];
  const child = Bun.spawn(command, {
    stdin: "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true,
  });
  // An unavailable target can exit before transcription completes.
  const response = Promise.all([child.exited, new Response(child.stdout).text()])
    .then(([code, output]) => code === 0 ? output.trim() : "failed")
    .catch(() => "failed");

  return {
    async insert(text) {
      if (child.exitCode === null) {
        child.stdin.write(text);
        await child.stdin.end();
      }
      return response;
    },
    cancel() {
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}

type Session = {
  token: string;
  target: Target | null;
  expiry: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setTimeout>;
  phase: "recording" | "transcribing" | "inserting";
  expiresAt: number;
};

// Never type old speech into an application long after the shortcut was pressed.
const TARGET_LIFETIME_MS = 120_000;
const INSERT_TIMEOUT_MS = 5_000;
const unsafeInput = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export class DictationService {
  private current: Session | null = null;

  constructor(
    private readonly open = openTarget,
    private readonly transcribe = startTranscription,
  ) {}

  begin(): { token: string } {
    this.dispose();
    const token = crypto.randomUUID();
    const opened = Effect.runSyncExit(Effect.sync(this.open));
    const session: Session = {
      token,
      target: opened._tag === "Success" ? opened.value : null,
      phase: "recording",
      expiresAt: Date.now() + TARGET_LIFETIME_MS,
      expiry: setTimeout(() => this.closeTarget(session), TARGET_LIFETIME_MS),
    };
    this.current = session;
    return { token };
  }

  private closeTarget(session: Session) {
    const target = session.target;
    session.target = null;
    if (target) {
      const closed = Effect.runSyncExit(Effect.sync(target.cancel));
      if (closed._tag === "Failure") console.error("[Dictation] Target cleanup failed", closed.cause);
    }
  }

  discard(token: string): void {
    if (this.current?.token === token) this.dispose();
  }

  dispose(): void {
    const session = this.current;
    if (!session) return;
    this.current = null;
    clearTimeout(session.expiry);
    clearTimeout(session.timer);
    this.closeTarget(session);
  }

  finish(token: string, recordingId: string, notify: (update: DictationResult) => void): void {
    const session = this.current;
    if (!session || session.token !== token || session.phase !== "recording") return;
    session.phase = "transcribing";

    const complete = (result: Omit<DictationResult, "token" | "recordingId">) => {
      if (this.current !== session) return;
      this.dispose();
      const delivery = Effect.runSyncExit(Effect.sync(() => notify({ token, recordingId, ...result })));
      if (delivery._tag === "Failure") console.error("[Dictation] Result delivery failed", delivery.cause);
    };
    // Expiring the target never cancels the user's saved transcription.
    session.timer = setTimeout(() => complete({
      status: "error", text: "", reason: "timeout",
    }), TARGET_LIFETIME_MS);
    const onTranscription = (update: TranscriptionResult) => {
      if (this.current !== session || session.phase !== "transcribing") return;
      if (update.status === "transcribing") return;
      clearTimeout(session.expiry);
      if (update.status !== "done" || !update.text?.trim()) {
        complete({ status: "error", text: "", reason: update.error ?? "empty" });
        return;
      }
      const raw = update.text;
      const text = formatDictation(raw);
      const copy = (reason: string) => complete({ status: "copy", text: text || raw, raw, reason });
      if (!text.trim() || unsafeInput.test(raw) || unsafeInput.test(text)) return copy("unsafe-text");
      if (Date.now() >= session.expiresAt) return copy("timeout");
      const target = session.target;
      if (!target) return copy("unsupported");

      session.phase = "inserting";
      clearTimeout(session.timer);
      session.timer = setTimeout(() => copy("timeout"), INSERT_TIMEOUT_MS);
      void target.insert(text).then((status) => {
        if (status === "inserted") complete({ status: "inserted", text, raw });
        else if (status === "focus-changed" || status === "permission" || status === "unsupported") copy(status);
        else copy("failed");
      }, () => copy("failed"));
    };
    const started = Effect.runSyncExit(Effect.sync(() =>
      this.transcribe(recordingId, "mic", onTranscription, { allowNativeFallback: false }),
    ));
    if (started._tag === "Failure") {
      clearTimeout(session.expiry);
      complete({ status: "error", text: "", reason: "failed" });
    }
  }
}

export const dictation = new DictationService();
