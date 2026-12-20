import { Effect } from "effect";
import { existsSync } from "node:fs";
import * as path from "node:path";
import type { DictationPreferences } from "../../shared/dictationPreferences.js";
import { formatDictation } from "../../shared/formatDictation.js";
import type { DictationResult, TranscriptionResult } from "../../shared/types.js";
import { startTranscription } from "./TranscriptionService.js";

type Target = {
  // Injected, already-bound targets need no handshake.
  ready?: Promise<string>;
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
  // The helper emits one line after taking a focus snapshot, then blocks on
  // stdin. Do not send any transcription until that snapshot is accepted.
  const reader = child.stdout.getReader();
  async function readStatus(): Promise<string> {
    let line = "";
    const decoder = new TextDecoder();
    while (line.length < 64) {
      const { done, value } = await reader.read();
      if (done) break;
      line += decoder.decode(value, { stream: true });
      if (line.includes("\n")) break;
    }
    return /^([a-z-]+)\r?\n$/.exec(line)?.[1] ?? "failed";
  }

  return {
    ready: readStatus().catch(() => "failed"),
    async insert(text) {
      if (child.exitCode !== null) return "failed";
      child.stdin.write(text);
      await child.stdin.end();
      const [code, status] = await Promise.all([child.exited, readStatus()]);
      return code === 0 ? status : "failed";
    },
    cancel() {
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}

// Fixed helper statuses only; never display raw process output or target data.
const unsupportedTarget = new Set([
  "unsupported",
  "unsupported-focus",
  "unsupported-role",
  "unsupported-enabled",
  "unsupported-focused",
  "unsupported-protected",
  "unsupported-write-access",
  "unsupported-caret",
  "unsupported-write",
]);

type Session = {
  token: string;
  target: Target | null;
  expiry: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setTimeout>;
  unavailable?: string;
  phase: "binding" | "recording" | "transcribing" | "inserting";
  expiresAt: number;
};

// Windows and Linux capture the shortcut's target. macOS launches the
// helper only when text is ready, with a bounded cold-start allowance.
const BIND_TIMEOUT_MS = 200;
const MAC_BIND_TIMEOUT_MS = 1_000;
// The destination expires from the shortcut, independently of how long
// recognition takes after stop. A two-minute utterance must fit both.
const TARGET_LIFETIME_MS = 300_000;
const TRANSCRIPTION_TIMEOUT_MS = 120_000;
const INSERT_TIMEOUT_MS = 5_000;
const unsafeInput = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export class DictationService {
  private current: Session | null = null;

  constructor(
    private readonly open = openTarget,
    private readonly transcribe = startTranscription,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  private openTarget(): Target | null {
    const opened = Effect.runSyncExit(Effect.sync(this.open));
    return opened._tag === "Success" ? opened.value : null;
  }

  begin(shortcutAt = performance.now()): { token: string; ready: Promise<void> } {
    this.dispose();
    const token = crypto.randomUUID();
    const deadline = shortcutAt + BIND_TIMEOUT_MS;
    const late = this.platform !== "darwin" && performance.now() >= deadline;
    const target = this.platform === "darwin" || late ? null : this.openTarget();
    const remaining = Math.max(0, TARGET_LIFETIME_MS - Math.max(0, performance.now() - shortcutAt));
    const session: Session = {
      token,
      target,
      unavailable: late ? "timeout" : undefined,
      phase: target?.ready ? "binding" : "recording",
      expiresAt: Date.now() + remaining,
      expiry: setTimeout(() => {
        session.unavailable = "expired";
        this.closeTarget(session);
      }, remaining),
    };
    this.current = session;
    const ready = target?.ready
      ? this.bind(session, target.ready, deadline)
      : Promise.resolve();
    return { token, ready };
  }

  private async bind(session: Session, ready: Promise<string>, deadline: number): Promise<void> {
    // Check the monotonic clock as well as the timer in case Bun was busy.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("timeout"), Math.max(0, deadline - performance.now()));
    });
    const status = await Promise.race([ready.catch(() => "failed"), timeout]);
    clearTimeout(timer);
    if (this.current !== session) return;
    if (status !== "ready" || performance.now() >= deadline) {
      // A Mac lookup failure is safe to retry manually. A timed-out write
      // may already have reached the field and needs separate feedback.
      const failure = status === "failed" ? "failed" : "timeout";
      session.unavailable = status === "focus-changed" || status === "permission" || unsupportedTarget.has(status) ? status
        : this.platform === "darwin" ? `bind-${failure}` : failure;
      this.closeTarget(session);
    }
    if (session.phase === "binding") session.phase = "recording";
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

  finish(
    token: string,
    recordingId: string,
    notify: (update: DictationResult) => void,
    notifyLibrary?: (update: TranscriptionResult) => void,
    preferences?: DictationPreferences,
    copyToClipboard?: (text: string) => boolean,
  ): boolean {
    const session = this.current;
    if (!session || session.token !== token || session.phase !== "recording") return false;
    session.phase = "transcribing";

    const complete = (result: Omit<DictationResult, "token" | "recordingId">) => {
      if (this.current !== session) return;
      this.dispose();
      // Only copy a completed fallback from this session. A native Paste
      // command already supplies its own clipboard text on success.
      const copied = result.status === "copy" && result.text.trim().length > 0 && copyToClipboard
        ? Effect.runSyncExit(Effect.sync(() => copyToClipboard(result.text))) : null;
      const feedback: DictationResult = { token, recordingId, ...result };
      if (copied) feedback.copiedToClipboard = copied._tag === "Success" && copied.value;
      const delivery = Effect.runSyncExit(Effect.sync(() => notify(feedback)));
      if (delivery._tag === "Failure") console.error("[Dictation] Result delivery failed", delivery.cause);
    };
    // Expiring the target never cancels the user's saved transcription.
    session.timer = setTimeout(() => complete({
      status: "error", text: "", reason: "timeout",
    }), TRANSCRIPTION_TIMEOUT_MS);
    let settled = false;
    const onTranscription = (update: TranscriptionResult) => {
      if (settled || (update.status !== "done" && update.status !== "error")) return;
      settled = true;
      // The recording outlives the insertion target. Publish its raw transcript
      // even when an earlier cancellation or timeout revoked automatic input.
      if (notifyLibrary) {
        const delivery = Effect.runSyncExit(Effect.sync(() => notifyLibrary(update)));
        if (delivery._tag === "Failure") console.error("[Dictation] Library delivery failed", delivery.cause);
      }
      if (this.current !== session || session.phase !== "transcribing") return;
      clearTimeout(session.expiry);
      if (update.status !== "done" || !update.text?.trim()) {
        complete({ status: "error", text: "", reason: update.error ?? "empty" });
        return;
      }
      const raw = update.text;
      const text = formatDictation(raw, preferences);
      const copy = (reason: string) => complete({ status: "copy", text: text || raw, raw, reason });
      if (!text.trim() || unsafeInput.test(raw) || unsafeInput.test(text)) return copy("unsafe-text");
      if (Date.now() >= session.expiresAt) return copy("expired");
      clearTimeout(session.timer);
      const insert = () => {
        // A cancellation or replacement can arrive during the Mac handshake.
        if (this.current !== session || session.phase !== "transcribing") return;
        if (Date.now() >= session.expiresAt) return copy("expired");
        const target = session.target;
        if (!target) return copy(session.unavailable ?? "unsupported");
        session.phase = "inserting";
        session.timer = setTimeout(() => copy("timeout"), INSERT_TIMEOUT_MS);
        void target.insert(text).then((status) => {
          if (status === "inserted") complete({ status: "inserted", text, raw });
          else if (status === "focus-changed" || status === "permission" || unsupportedTarget.has(status)) copy(status);
          else copy("failed");
        }, () => copy("failed"));
      };
      if (this.platform === "darwin") {
        const deadline = performance.now() + Math.min(MAC_BIND_TIMEOUT_MS, session.expiresAt - Date.now());
        session.target = this.openTarget();
        if (session.target?.ready) {
          void this.bind(session, session.target.ready, deadline).then(insert);
          return;
        }
      }
      insert();
    };
    const started = Effect.runSyncExit(Effect.sync(() =>
      this.transcribe(recordingId, "mic", onTranscription, { allowNativeFallback: false }),
    ));
    if (started._tag === "Failure") {
      onTranscription({ status: "error", trackKind: "mic", error: "Could not start transcription." });
    } else {
      // A competing job can reject this request synchronously.
      onTranscription(started.value);
    }
    return true;
  }
}

export const dictation = new DictationService();
