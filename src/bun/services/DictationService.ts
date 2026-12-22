import { Effect } from "effect";
import { existsSync } from "node:fs";
import * as path from "node:path";
import type { DictationPreferences } from "../../shared/dictationPreferences.js";
import { formatDictation } from "../../shared/formatDictation.js";
import type { DictationResult, TranscriptionResult } from "../../shared/types.js";
import { startTranscription } from "./TranscriptionService.js";

type Target = {
  // Injected, already-bound targets need no handshake.
  bindingStatus?: Promise<string>;
  insert: (text: string) => Promise<string>;
  cancel: (signal: "SIGKILL" | "SIGTERM") => void;
};

function hostHelperPath(): string | null {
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
  return existsSync(helper) ? helper : null;
}

async function prepareAccessibility(signal: AbortSignal): Promise<string | undefined> {
  if (process.platform !== "darwin") return;
  const helper = hostHelperPath();
  if (!helper) return;
  const child = Bun.spawn([helper, "--prepare-accessibility"], {
    stdin: "ignore", stdout: "pipe", stderr: "ignore", signal, timeout: 1_000, killSignal: "SIGKILL",
  });
  const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  return code === 0 ? output : undefined;
}

function openHostTarget(requestedPid?: number, pasteLast = false): Target | null {
  const helper = hostHelperPath();
  if (!helper) return null;
  const command = process.platform === "linux" ? ["/usr/bin/python3", helper] : [helper];
  if (process.platform === "darwin" && requestedPid !== undefined) {
    command.push(`--accessibility-requested=${requestedPid}`);
  }
  if (pasteLast) command.push("--paste-last");
  const child = Bun.spawn(command, {
    stdin: "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true,
  });
  // The helper emits one line after taking a focus snapshot, then blocks on
  // stdin. Do not send any transcription until that snapshot is accepted.
  const reader = child.stdout.getReader();
  async function readStatus(): Promise<string> {
    let line = "";
    const decoder = new TextDecoder();
    // Check between reads. The last chunk can take the line past 64 characters.
    while (line.length < 64) {
      const { done, value } = await reader.read();
      if (done) break;
      line += decoder.decode(value, { stream: true });
      if (line.includes("\n")) break;
    }
    // Malformed lines fail here. Unknown well-formed tokens are handled by each phase.
    return /^([a-z-]+)\r?\n$/.exec(line)?.[1] ?? "failed";
  }

  return {
    bindingStatus: readStatus().catch(() => "failed"),
    async insert(text) {
      if (child.exitCode !== null) return "failed";
      child.stdin.write(text);
      await child.stdin.end();
      const [code, status] = await Promise.all([child.exited, readStatus()]);
      return code === 0 ? status : "failed";
    },
    cancel(signal) {
      if (child.exitCode !== null) return;
      child.kill(signal);
      if (signal === "SIGTERM") {
        // Allow the Mac helper to restore the pasteboard, but bound a stalled cleanup.
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
        }, 3_000);
        void child.exited.then(() => clearTimeout(timer));
      }
    },
  };
}

// Fixed helper statuses only; never display raw process output or target data.
const publicTargetFailures = new Set([
  "focus-changed",
  "focus-busy",
  "focus-window-busy",
  "focus-app-busy",
  "focus-unavailable",
  "focus-access",
  "permission",
  "unsupported",
  "unsupported-focus", // No focused target could be located.
  "unsupported-role",
  "unsupported-enabled", // The field is disabled or its enabled state could not be verified.
  "unsupported-focused", // The located field did not confirm focus.
  "unsupported-protected",
  "protection-unknown", // macOS could not verify whether the field is protected.
  "unsupported-write-access", // Field checks did not authorize a write.
  "unsupported-caret",
  "unsupported-write", // The insertion operation was unsupported.
]);

function bindingFailure(status: string, platform: NodeJS.Platform): string {
  if (platform === "darwin" && status === "pasteboard-changed") return status;
  if (publicTargetFailures.has(status)) return status;
  // Preserve known failures even if late. A late "ready" or unknown
  // well-formed token counts as a timeout. Malformed lines arrive as "failed".
  // On Mac, distinguish lookup failures from writes that may already have landed.
  const failure = status === "failed" ? "failed" : "timeout";
  return platform === "darwin" ? `bind-${failure}` : failure;
}

type Complete = (result:
  | { status: "inserted" | "paste-sent"; text: string; raw: string }
  | { status: "copy"; text: string; raw: string; reason: string }
  | { status: "error"; text: ""; reason: string }
) => void;

type Session = {
  token: string;
  target: Target | null;
  preparation?: AbortController;
  requestedPid?: number;
  recordingId?: string;
  retainForPasteLast?: boolean;
  expiry?: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setTimeout>;
  unavailable?: string;
  phase: "binding" | "recording" | "transcribing" | "preparing" | "inserting";
  writeStartDeadline: number;
};

// Windows and Linux capture the shortcut's target. macOS binds after
// transcription and allows for Electron's two-second accessibility delay.
const BIND_TIMEOUT_MS = 200;
const MAC_BIND_TIMEOUT_MS = 3_000;
// The shortcut starts the window for starting a write. Once started, a
// write gets its own full timeout, even if the window closes meanwhile.
const WRITE_START_WINDOW_MS = 300_000;
const TRANSCRIPTION_TIMEOUT_MS = 120_000;
const INSERT_TIMEOUT_MS = 5_000;
const unsafeForAutomaticInsertion = /[\p{Cc}\p{Zl}\p{Zp}]/u;

// A fallback copy starts a new write, even if insertion began on time.
// Honor a fired expiry timer too, in case the wall clock moved back.
function canStartWrite(session: Session): boolean {
  return session.unavailable !== "expired" && Date.now() < session.writeStartDeadline;
}

export class DictationService {
  private current: Session | null = null;
  private last?: {
    token: string;
    recordingId: string;
    text: string;
    deadline: number;
    expiry: ReturnType<typeof setTimeout>;
  };

  constructor(
    private readonly open = openHostTarget,
    private readonly transcribe = startTranscription,
    // Controls focus timing and failure reporting. The default helper always runs on the host OS.
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly prepare = open === openHostTarget ? prepareAccessibility : undefined,
  ) {}

  private openTarget(requestedPid?: number, pasteLast = false): Target | null {
    const opened = Effect.runSyncExit(Effect.sync(() =>
      pasteLast ? this.open(undefined, true) : this.open(requestedPid),
    ));
    return opened._tag === "Success" ? opened.value : null;
  }

  // shortcutAt is the keypress time in performance.now() milliseconds.
  // Startup settles even if focus capture fails or is deferred until after
  // transcription on Mac. Recording can proceed without an insertion target.
  begin(shortcutAt = performance.now(), retainForPasteLast = false): { token: string; startupSettled: Promise<void> } {
    this.clearLast();
    this.discardCurrentSession();
    const token = crypto.randomUUID();
    const deadline = shortcutAt + BIND_TIMEOUT_MS;
    const late = this.platform !== "darwin" && performance.now() >= deadline;
    const target = this.platform === "darwin" || late ? null : this.openTarget();
    const remaining = Math.max(0, WRITE_START_WINDOW_MS - Math.max(0, performance.now() - shortcutAt));
    const session: Session = {
      token,
      target,
      retainForPasteLast,
      unavailable: late ? "timeout" : undefined,
      phase: target?.bindingStatus ? "binding" : "recording",
      // Recheck wall time before writing even if the expiry timer runs late.
      // Short binding budgets use performance.now() independently.
      writeStartDeadline: Date.now() + remaining,
      expiry: setTimeout(() => {
        session.unavailable = "expired";
        this.closeTarget(session);
      }, remaining),
    };
    this.current = session;
    // Repeating an accessibility request can restart Electron's delay.
    // The PID only suppresses a repeat request. It never selects a target.
    if (this.platform === "darwin" && this.prepare && remaining > 0) {
      const controller = new AbortController();
      session.preparation = controller;
      const prepare = this.prepare;
      void Promise.resolve()
        .then(() => controller.signal.aborted ? undefined : prepare(controller.signal))
        // A failed preparation leaves the normal lookup responsible for requesting access.
        .catch(() => undefined)
        .then((output) => {
          if (controller.signal.aborted || !output || !/^[1-9]\d{0,9}\n$/.test(output)) return;
          const pid = Number(output);
          if (pid <= 2_147_483_647) session.requestedPid = pid;
        });
    }
    const startupSettled = target?.bindingStatus
      ? this.bind(session, target.bindingStatus, deadline)
      : Promise.resolve();
    return { token, startupSettled };
  }

  private async bind(session: Session, bindingStatus: Promise<string>, deadline: number): Promise<void> {
    // Check the monotonic clock as well as the timer in case Bun was busy.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("timeout"), Math.max(0, deadline - performance.now()));
    });
    const status = await Promise.race([bindingStatus.catch(() => "failed"), timeout]);
    clearTimeout(timer);
    if (this.current !== session) return;
    if (status !== "ready" || performance.now() >= deadline) {
      session.unavailable = bindingFailure(status, this.platform);
      this.closeTarget(session);
    }
    if (session.phase === "binding") session.phase = "recording";
  }

  private closeTarget(session: Session) {
    session.preparation?.abort();
    const target = session.target;
    session.target = null;
    if (target) {
      const signal = this.platform === "darwin" && session.phase === "inserting" ? "SIGTERM" : "SIGKILL";
      const closed = Effect.runSyncExit(Effect.sync(() => target.cancel(signal)));
      if (closed._tag === "Failure") console.error("[Dictation] Target cleanup failed", closed.cause);
    }
  }

  discard(token: string): void {
    // Cancellation can arrive while the Library is saving the result.
    if (this.last?.token === token) this.clearLast();
    if (this.current?.token === token) this.discardCurrentSession();
  }

  // Release the insertion target. Recognition already underway continues for the Library.
  discardCurrentSession(): void {
    const session = this.current;
    if (!session) return;
    this.current = null;
    clearTimeout(session.expiry);
    clearTimeout(session.timer);
    this.closeTarget(session);
  }

  revokePasteLast(): void {
    // An ordinary dictation still owns its original target and Library delivery.
    if (this.current) this.current.retainForPasteLast = false;
    this.clearLast();
  }

  clearLast(): void {
    if (!this.last) return;
    clearTimeout(this.last.expiry);
    this.last = undefined;
    // A fresh dictation always clears last before it starts. The only
    // session that can coexist with a cached result is its explicit paste.
    this.discardCurrentSession();
  }

  forgetRecording(recordingId: string): void {
    if (this.last?.recordingId === recordingId) this.clearLast();
    if (this.current?.recordingId === recordingId) this.discardCurrentSession();
  }

  pasteLast(): void {
    const last = this.last;
    if (this.platform !== "darwin" || this.current || !last) return;
    if (Date.now() >= last.deadline) return this.clearLast();
    const session: Session = {
      token: crypto.randomUUID(),
      target: null,
      phase: "preparing",
      writeStartDeadline: last.deadline,
    };
    this.current = session;
    // No second Library entry, renderer notification or clipboard copy.
    // The helper may already have sent the paste or observed a newer copy.
    this.startInsertion(session, last.text, last.text, () => this.discard(session.token), true);
  }

  // True means the session accepted the request. Only notify reports its outcome.
  requestTranscriptionAndInsertion(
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
    session.recordingId = recordingId;

    const complete: Complete = (result) => {
      if (this.current !== session) return;
      this.discardCurrentSession();
      // Only validated, formatted text reaches the preparation phase.
      if (session.retainForPasteLast && this.platform === "darwin" && result.status !== "error" &&
          (session.phase === "preparing" || session.phase === "inserting") &&
          !(result.status === "copy" && result.reason === "expired")) {
        this.last = {
          token, recordingId, text: result.text,
          deadline: Date.now() + WRITE_START_WINDOW_MS,
          expiry: setTimeout(() => this.discard(token), WRITE_START_WINDOW_MS),
        };
      }
      // RPC status "copy" requests manual insertion. Omit copiedToClipboard
      // unless an automatic clipboard write was actually attempted.
      const feedback: DictationResult = { token, recordingId, ...result };
      // Once Mac lookup starts, only an explicit field rejection permits copying.
      // A timeout or lost reply can hide a newer clipboard generation.
      if (result.status === "copy" && result.text.trim() && copyToClipboard && canStartWrite(session) &&
          (this.platform !== "darwin" || session.phase === "transcribing" || publicTargetFailures.has(result.reason))) {
        const copied = Effect.runSyncExit(Effect.sync(() => copyToClipboard(result.text)));
        feedback.copiedToClipboard = copied._tag === "Success" && copied.value;
      }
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
      this.prepareInsertion(session, update.text, preferences, complete);
    };
    // If the selected native recognizer is unavailable, block automatic
    // fallback to the configured Whisper API. Explicit API use is unaffected.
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

  private prepareInsertion(
    session: Session,
    raw: string,
    preferences: DictationPreferences | undefined,
    complete: Complete,
  ): void {
    const text = formatDictation(raw, preferences);
    // Only an empty string falls back to raw. Whitespace remains available
    // for manual review but is never automatically copied or inserted.
    const requireManualInsertion = (reason: string) =>
      complete({ status: "copy", text: text || raw, raw, reason });
    // Cleanup can hide control characters, so check the raw transcript too.
    if (!text.trim() || unsafeForAutomaticInsertion.test(raw) || unsafeForAutomaticInsertion.test(text)) {
      return requireManualInsertion("unsafe-text");
    }
    if (!canStartWrite(session)) return requireManualInsertion("expired");
    clearTimeout(session.timer);

    session.phase = "preparing";
    this.startInsertion(session, text, raw, complete);
  }

  private startInsertion(session: Session, text: string, raw: string, complete: Complete, pasteLast = false): void {
    const requireManualInsertion = (reason: string) => complete({ status: "copy", text, raw, reason });
    const write = () => this.writeToTarget(session, text, raw, complete, requireManualInsertion);
    if (this.platform === "darwin") {
      const deadline = performance.now() + Math.min(MAC_BIND_TIMEOUT_MS, session.writeStartDeadline - Date.now());
      session.preparation?.abort();
      session.target = this.openTarget(session.requestedPid, pasteLast);
      if (session.target?.bindingStatus) {
        void this.bind(session, session.target.bindingStatus, deadline).then(write);
        return;
      }
    }
    write();
  }

  private writeToTarget(
    session: Session,
    text: string,
    raw: string,
    complete: Complete,
    requireManualInsertion: (reason: string) => void,
  ): void {
    // A cancellation, replacement or expiry can arrive during the Mac handshake.
    if (this.current !== session || session.phase !== "preparing") return;
    if (!canStartWrite(session)) return requireManualInsertion("expired");
    const target = session.target;
    if (!target) return requireManualInsertion(session.unavailable ?? "unsupported");

    session.phase = "inserting";
    // The write may have landed before the timeout. The UI asks users to check before pasting.
    session.timer = setTimeout(() => requireManualInsertion("timeout"), INSERT_TIMEOUT_MS);
    void target.insert(text).then((status) => {
      if (status === "inserted") complete({ status: "inserted", text, raw });
      else if (this.platform === "darwin" && status === "paste-sent") {
        complete({ status, text, raw });
      } else if (this.platform === "darwin" && (status === "pasteboard-changed" || status === "pasteboard-unavailable")) {
        requireManualInsertion(status);
      } else requireManualInsertion(publicTargetFailures.has(status) ? status : "failed");
    }, () => requireManualInsertion("failed"));
  }
}

export const dictation = new DictationService();
