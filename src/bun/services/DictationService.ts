import { Effect } from "effect";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { normalizePreferences, supportsFillerRemoval, type DictationPreferences } from "../../shared/dictationPreferences.js";
import { planFillerRemoval } from "../../shared/fillerCandidates.js";
import { formatDictation } from "../../shared/formatDictation.js";
import type { DictationResult, TranscriptionConfig, TranscriptionResult } from "../../shared/types.js";
import { playDictationCue } from "./DictationCue.js";
import { selectFillers } from "./LocalFillers.js";
import { captureWindowTerms, type WindowTerms } from "./NativeTranscription.js";
import { observePaste, type DictationStop } from "./PasteTiming.js";
import { startTranscription, type TranscriptionOptions } from "./TranscriptionService.js";

type Target = {
  timing?: ReturnType<typeof observePaste>;
  // Injected, already-bound targets need no handshake.
  bindingStatus?: Promise<string>;
  insert: (text: string) => Promise<string>;
  cancel: (signal: "SIGKILL" | "SIGTERM") => void | Promise<void>;
};

export function hostHelperPath(): string | null {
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

// macOS reports dispatch before restoring the clipboard. Keep waiting for
// cleanup before allowing another paste, but do not delay the sound with it.
export async function insertionResult(
  statusLine: Promise<string>, exited: Promise<number>, onPasteSent?: () => void,
): Promise<string> {
  const status = await statusLine;
  if (status === "paste-sent") onPasteSent?.();
  return await exited === 0 ? status : "failed";
}

// A menu paste must stay bound to the app that was active when the menu opened.
// Keyboard pastes continue to resolve the active app in the helper.
type PasteSelector = "--paste-last" | `--paste-last-pid=${number}`;

function openHostTarget(pasteLast?: PasteSelector, releaseMicros?: number, stop?: DictationStop): Target | null {
  const helper = hostHelperPath();
  if (!helper) return null;
  const command = process.platform === "linux" ? ["/usr/bin/python3", helper] : [helper];
  if (pasteLast) command.push(pasteLast);
  const measure = process.platform === "darwin" && !pasteLast ? stop : undefined;
  const child = Bun.spawn(command, {
    stdin: "pipe", stdout: "pipe", stderr: measure ? "pipe" : "ignore", windowsHide: true,
    // Scope the optional release to this helper. Keep argv and transcript bytes unchanged.
    ...(process.platform === "darwin" && {
      env: {
        ...process.env,
        CROSS_RECORDER_FN_RELEASE_US: releaseMicros?.toString() ?? "",
        CROSS_RECORDER_PASTE_TIMING: measure ? "1" : "",
      },
    }),
  });
  const timing = measure && child.stderr && !child.stderr.locked
    ? observePaste(measure, releaseMicros !== undefined, child.stderr, child.exited) : undefined;
  // The helper emits one line after taking a focus snapshot, then blocks on
  // stdin. Do not send any transcription until that snapshot is accepted.
  let cancelled = false;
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
    timing,
    bindingStatus: readStatus().catch(() => "failed"),
    async insert(text) {
      if (child.exitCode !== null) return "failed";
      child.stdin.write(text);
      await child.stdin.end();
      return insertionResult(readStatus(), child.exited, () => {
        if (process.platform === "darwin" && !pasteLast && !cancelled) {
          timing?.dispatched();
          playDictationCue("complete");
        }
      });
    },
    cancel(signal) {
      cancelled = true;
      if (child.exitCode !== null) return;
      child.kill(signal);
      if (signal === "SIGTERM") {
        // Allow the Mac helper to restore the pasteboard, but bound a stalled cleanup.
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
        }, 3_000);
        return child.exited.then(() => clearTimeout(timer));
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

function isClipboardConflict(status: string): boolean {
  return status === "pasteboard-changed" || status === "pasteboard-unavailable";
}

function bindingFailure(status: string, platform: NodeJS.Platform): string {
  if (platform === "darwin" && isClipboardConflict(status)) return status;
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

type Deadline = { wall: number; monotonic: number };

type Session = {
  token: string;
  releaseMicros?: number;
  stop?: DictationStop;
  terms?: DictationTerms;
  fillerRequest?: AbortController;
  target: Target | null;
  deliveryWaiters?: Set<() => void>;
  recordingId?: string;
  retainForPasteLast?: boolean;
  timer?: ReturnType<typeof setTimeout>;
  unavailable?: string;
  phase: "recording" | "transcribing" | "preparing" | "inserting";
  writeStartDeadline: Deadline;
  bindingDeadline?: Deadline;
  copyDeadline?: Deadline | "expired";
};

// Resolve the active field only after recognition. Allow for Electron’s
// two-second accessibility delay on macOS.
const BIND_TIMEOUT_MS = 200;
const LINUX_BIND_TIMEOUT_MS = 600;
const MAC_BIND_TIMEOUT_MS = 3_000;
// Start the freshness window when speech becomes text. The wall-clock
// check prevents stale writes after suspend, independent of helper timeouts.
const WRITE_START_WINDOW_MS = 300_000;
const TRANSCRIPTION_TIMEOUT_MS = 120_000;
const FILLER_TIMEOUT_MS = 4_000;
const INSERT_TIMEOUT_MS = 5_000;
const unsafeForAutomaticInsertion = /[\p{Cc}\p{Zl}\p{Zp}]/u;

// A helper reply can beat an overdue timer after sleep or an event loop stall.
// Check both clocks at each write, including fallback after target cleanup.
function operationDeadline(ms: number): Deadline {
  return { wall: Date.now() + ms, monotonic: performance.now() + ms };
}

function timeLeft(deadline?: Deadline): number {
  if (!deadline) return Infinity; // Unsafe text goes straight to manual paste.
  return Math.min(deadline.wall - Date.now(), deadline.monotonic - performance.now());
}

// Retain only the eligible language between recordings. Custom Apple locales
// can include a script and a region, with either hyphens or underscores.
export function windowTermsLanguage(config: TranscriptionConfig) {
  const { language } = config;
  if (process.platform === "darwin" && config.useNative === true && config.windowTerms === true &&
      typeof language === "string" && /^[a-z]{2,3}(?:[-_][a-z]{4})?(?:[-_](?:[a-z]{2}|[0-9]{3}))?$/i.test(language)) {
    return language;
  }
}

export type DictationTerms = ReturnType<typeof collectTerms>;

function collectTerms(recordingId: string, language: string) {
  const controller = new AbortController();
  const { signal } = controller;
  let terms: readonly string[] | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let deadline: Deadline | undefined;
  const discard = () => {
    terms = undefined;
    clearTimeout(expiry);
    controller.abort();
  };
  void captureWindowTerms(signal).then(result => {
    if (!result.length) return discard();
    if (!signal.aborted) terms = result;
  }, discard);

  // A stable getter doubles as the preview owner. Helpers read it immediately
  // before each local recognition request, even for a multi-part recording.
  const get: WindowTerms = () => {
    if (timeLeft(deadline) <= 0) discard();
    return terms;
  };
  const matches = (id: string, config: TranscriptionConfig) =>
    id === recordingId && windowTermsLanguage(config) === language && Boolean(get());
  return {
    get, signal, discard, recordingId, matches,
    stop() {
      // Seal at stop, before the WAV drain or metadata write can yield.
      if (!get()) return discard();
      if (deadline) return;
      deadline = operationDeadline(30_000);
      expiry = setTimeout(discard, 30_000);
      expiry.unref();
    },
    transcribe(id: string, limit: Deadline) {
      if (recordingId !== id || !get()) {
        discard();
        return;
      }
      clearTimeout(expiry);
      deadline = limit;
      return { get, matches };
    },
  };
}

// A fallback copy starts a new write, even if insertion began on time.
function canStartWrite(session: Session): boolean {
  return timeLeft(session.writeStartDeadline) > 0;
}

function withinCopyWindow(session: Session): boolean {
  return session.copyDeadline !== "expired" && timeLeft(session.copyDeadline) > 0;
}

function safeForInsertion(raw: string, text: string): boolean {
  // Cleanup can hide control characters, so check the raw transcript too.
  return Boolean(text.trim()) && !unsafeForAutomaticInsertion.test(raw) && !unsafeForAutomaticInsertion.test(text);
}

export class DictationService {
  private current: Session | null = null;
  private restoring = 0;
  private last?: {
    token: string;
    recordingId: string;
    // Empty until a timed-out recognition finishes. Never queue a shortcut.
    text?: string;
    deadline: Deadline;
    expiry: ReturnType<typeof setTimeout>;
  };

  constructor(
    private readonly open = openHostTarget,
    private readonly transcribe = startTranscription,
    // Controls focus timing and failure reporting. The default helper always runs on the host OS.
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  get phase() {
    return this.current?.phase ?? (this.restoring ? "inserting" : undefined);
  }

  get terms() {
    return this.current?.terms;
  }

  collectTerms(token: string, recordingId: string, language: string) {
    const session = this.current;
    if (session?.token === token && session.phase === "recording" && !session.terms) {
      session.terms = collectTerms(recordingId, language);
    }
  }

  // Recording and recognition never reserve a target or touch the clipboard.
  begin(_shortcutAt = performance.now(), retainForPasteLast = false, token: string = crypto.randomUUID()): { token: string; startupSettled: Promise<void> } {
    this.clearLast();
    this.discardCurrentSession();
    this.current = {
      token,
      target: null,
      retainForPasteLast,
      phase: "recording",
      writeStartDeadline: { wall: 0, monotonic: 0 },
    };
    return { token, startupSettled: Promise.resolve() };
  }

  private accountForLookupSleep(session: Session): void {
    if (this.platform !== "linux") return;
    // Keep sleep during startup or lookup charged even if the wall clock rolls back.
    const now = performance.now();
    const wall = Date.now();
    for (const deadline of [session.copyDeadline, session.bindingDeadline]) {
      if (deadline && deadline !== "expired") {
        deadline.monotonic = Math.min(deadline.monotonic, now + (deadline.wall - wall));
      }
    }
  }

  private async bind(session: Session, bindingStatus: Promise<string>): Promise<void> {
    this.accountForLookupSleep(session);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("timeout"), Math.max(0, timeLeft(session.bindingDeadline)));
    });
    const status = await Promise.race([bindingStatus.catch(() => "failed"), timeout]);
    clearTimeout(timer);
    if (this.current !== session) return;
    this.accountForLookupSleep(session);
    if (status !== "ready") {
      session.unavailable = bindingFailure(status, this.platform);
      this.closeTarget(session);
    }
  }

  private closeTarget(session: Session) {
    const target = session.target;
    session.target = null;
    if (target) {
      const signal = this.platform === "darwin" && session.phase === "inserting" ? "SIGTERM" : "SIGKILL";
      const closed = Effect.runSyncExit(Effect.sync(() => target.cancel(signal)));
      if (closed._tag === "Failure") console.error("[Dictation] Target cleanup failed");
      else if (closed.value instanceof Promise) {
        // A timeout or opt-out releases the session before the Mac helper has
        // restored the pasteboard. Wait for its bounded cleanup before exit.
        this.restoring++;
        void closed.value.catch(() => console.error("[Dictation] Target cleanup failed"))
          .finally(() => { this.restoring--; });
      }
    }
  }

  discard(token: string): void {
    // Cancellation can arrive while the Library is saving the result.
    if (this.last?.token === token) this.clearLast();
    if (this.current?.token === token) this.discardCurrentSession();
  }

  // Late recognition must never wait for a newer dictation or a Paste Last.
  waitForDelivery(token: string): Promise<void> {
    const session = this.current;
    if (session?.token !== token) return Promise.resolve();
    return new Promise<void>((resolve) => {
      (session.deliveryWaiters ??= new Set()).add(resolve);
    });
  }

  // Release the insertion target. Recognition already underway continues for the Library.
  discardCurrentSession(): void {
    const session = this.current;
    if (!session) {
      if (this.last && !this.last.text) this.clearLast();
      return;
    }
    this.current = null;
    session.terms?.discard();
    session.fillerRequest?.abort();
    clearTimeout(session.timer);
    this.closeTarget(session);
    for (const resolve of session.deliveryWaiters ?? []) resolve();
    session.deliveryWaiters?.clear();
  }

  revokePasteLast(): void {
    // An ordinary dictation can still deliver its result and update the Library.
    if (this.current) this.current.retainForPasteLast = false;
    if (this.last) this.clearLast();
  }

  clearLast(): void {
    // Starting a meeting can supersede a dictation before the model replies.
    if (this.current?.fillerRequest) this.discardCurrentSession();
    if (!this.last) return;
    clearTimeout(this.last.expiry);
    this.last = undefined;
    // A fresh dictation always clears last before it starts. The only
    // session that can coexist with a cached result is its explicit paste.
    if (this.current) this.discardCurrentSession();
  }

  forgetRecording(recordingId: string): void {
    if (this.last?.recordingId === recordingId) this.clearLast();
    if (this.current?.recordingId === recordingId) this.discardCurrentSession();
  }

  private availablePaste() {
    const last = this.last;
    if (this.platform !== "darwin" || this.phase || !last?.text) return;
    if (timeLeft(last.deadline) <= 0) return this.clearLast();
    return { text: last.text, deadline: last.deadline };
  }

  canPasteLast(): boolean {
    return Boolean(this.availablePaste());
  }

  pasteLast(pid?: number): void {
    const last = this.availablePaste();
    if (!last) return;
    const session: Session = {
      token: crypto.randomUUID(),
      target: null,
      phase: "preparing",
      writeStartDeadline: last.deadline,
    };
    this.current = session;
    // No second Library entry, renderer notification or clipboard copy.
    // The helper may already have sent the paste or observed a newer copy.
    this.startInsertion(session, last.text, last.text, () => this.discard(session.token),
      pid === undefined ? "--paste-last" : `--paste-last-pid=${pid}`);
  }

  // True means the session accepted the request. Only notify reports its outcome.
  requestTranscriptionAndInsertion(
    token: string,
    recordingId: string,
    notify: (update: DictationResult) => void,
    notifyLibrary?: (update: TranscriptionResult) => void,
    preferences?: DictationPreferences,
    copyToClipboard?: (text: string) => boolean,
    takePreview?: TranscriptionOptions["takePreview"],
    releaseMicros?: number,
    stop?: DictationStop,
  ): boolean {
    const session = this.current;
    if (!session || session.token !== token || session.phase !== "recording") return false;
    session.phase = "transcribing";
    session.recordingId = recordingId;
    if (this.platform === "darwin") session.stop = stop;
    if (this.platform === "darwin" && releaseMicros !== undefined && Number.isSafeInteger(releaseMicros) && releaseMicros > 0) {
      session.releaseMicros = releaseMicros;
    }
    const settings = normalizePreferences(preferences);
    // A coalesced Library job may have started before we subscribed.
    let language = "";

    let settled = false;
    const transcriptionDeadline = operationDeadline(TRANSCRIPTION_TIMEOUT_MS);
    const terms = session.terms?.transcribe(recordingId, transcriptionDeadline);
    const remember = (deadline: Deadline, text?: string) => {
      const remaining = Math.min(WRITE_START_WINDOW_MS, timeLeft(deadline));
      if (remaining <= 0) return;
      this.last = {
        token, recordingId, text, deadline,
        expiry: setTimeout(() => this.discard(token), Math.ceil(remaining)),
      };
    };
    const complete: Complete = (result) => {
      if (this.current !== session) return;
      this.discardCurrentSession();
      if (session.retainForPasteLast && this.platform === "darwin") {
        // A timeout ends automatic delivery. Keep only the opt-in token
        // while the Library is still waiting for the final transcript.
        if (!settled) remember({
          wall: transcriptionDeadline.wall + WRITE_START_WINDOW_MS,
          monotonic: transcriptionDeadline.monotonic + WRITE_START_WINDOW_MS,
        });
        else if (result.status !== "error" && (session.phase === "preparing" || session.phase === "inserting") &&
            !(result.status === "copy" && result.reason === "expired")) {
          remember(operationDeadline(WRITE_START_WINDOW_MS), result.text);
        }
      }
      // RPC status "copy" requests manual insertion. Omit copiedToClipboard
      // unless an automatic clipboard write was actually attempted.
      const feedback: DictationResult = { token, recordingId, ...result };
      // After lookup starts, only an explicit rejection permits automatic copy.
      // A timeout or lost reply can hide a newer clipboard change or a completed write.
      if (result.status === "copy" && result.text.trim() && copyToClipboard && canStartWrite(session) && withinCopyWindow(session) &&
          (session.phase === "transcribing" || publicTargetFailures.has(result.reason))) {
        const copied = Effect.runSyncExit(Effect.sync(() => copyToClipboard(result.text)));
        feedback.copiedToClipboard = copied._tag === "Success" && copied.value;
      }
      const delivery = Effect.runSyncExit(Effect.sync(() => notify(feedback)));
      if (delivery._tag === "Failure") console.error("[Dictation] Result delivery failed");
    };
    // Expiring the target never cancels the user's saved transcription.
    const expire = () => complete({ status: "error", text: "", reason: "timeout" });
    session.timer = setTimeout(expire, TRANSCRIPTION_TIMEOUT_MS);
    const onTranscription = (update: TranscriptionResult) => {
      if (settled || (update.status !== "done" && update.status !== "error")) return;
      // A result can arrive before the overdue timer on wake. Revoke automatic
      // delivery first, leaving the same explicit recovery window as the timer.
      if (timeLeft(transcriptionDeadline) <= 0) expire();
      settled = true;
      session.terms?.discard();
      session.writeStartDeadline = operationDeadline(WRITE_START_WINDOW_MS);
      // The recording outlives the insertion target. Publish its raw transcript
      // even when an earlier cancellation or timeout revoked automatic input.
      if (notifyLibrary) {
        const delivery = Effect.runSyncExit(Effect.sync(() => notifyLibrary(update)));
        if (delivery._tag === "Failure") console.error("[Dictation] Library delivery failed");
      }
      // A timeout may have reserved a Paste Last token before the gaps were known.
      if (update.incomplete) {
        if (this.last?.token === token) this.clearLast();
        complete({ status: "error", text: "", reason: "incomplete" });
        return;
      }
      if (this.last?.token === token) {
        if (update.status === "done" && update.text?.trim() && timeLeft(this.last.deadline) > 0) {
          const text = formatDictation(update.text, settings, language);
          if (safeForInsertion(update.text, text)) this.last.text = text;
        }
        if (!this.last.text) this.clearLast();
        return;
      }
      if (this.current !== session || session.phase !== "transcribing") return;
      if (update.status !== "done" || !update.text?.trim()) {
        complete({ status: "error", text: "", reason: update.error ?? "empty" });
        return;
      }
      this.prepareInsertion(session, update.text, settings, language, complete);
    };
    // If the selected native recognizer is unavailable, block automatic
    // fallback to the configured Whisper API. Explicit API use is unaffected.
    const started = Effect.runSyncExit(Effect.sync(() =>
      this.transcribe(recordingId, "mic", onTranscription, {
        allowNativeFallback: false, takePreview, terms,
        onLanguage: (value) => { language = value ?? ""; },
      }),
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
    preferences: DictationPreferences,
    language: string,
    complete: Complete,
  ): void {
    clearTimeout(session.timer);
    const model = preferences.fillerModel;
    const plan = model && supportsFillerRemoval(language) && (model !== "apple" || this.platform === "darwin") &&
      !unsafeForAutomaticInsertion.test(raw) && canStartWrite(session)
      ? planFillerRemoval(raw, preferences) : null;
    if (!model || !plan) return this.insertPrepared(session, raw, formatDictation(raw, preferences, language), complete);

    const budget = Math.min(FILLER_TIMEOUT_MS, timeLeft(session.writeStartDeadline));
    if (budget <= 0) return this.insertPrepared(session, raw, plan.apply([]), complete);
    session.phase = "preparing";
    const controller = new AbortController();
    session.fillerRequest = controller;
    const deadline = operationDeadline(budget);
    // A cold model may ignore cancellation or reply before an overdue timer
    // on wake. Only one path can release the text for a fresh focus lookup.
    const finish = (ids?: number[]) => {
      if (this.current !== session || session.fillerRequest !== controller) return;
      session.fillerRequest = undefined;
      clearTimeout(session.timer);
      if (!ids || timeLeft(deadline) <= 0) controller.abort();
      this.insertPrepared(session, raw, plan.apply(controller.signal.aborted ? [] : ids), complete);
    };
    session.timer = setTimeout(finish, Math.ceil(budget));
    void selectFillers(model, plan.candidates, controller.signal).then(finish, () => finish());
  }

  private insertPrepared(session: Session, raw: string, text: string, complete: Complete): void {
    if (this.current !== session) return;
    // Only an empty string falls back to raw. Whitespace remains available
    // for manual review but is never automatically copied or inserted.
    const requireManualInsertion = (reason: string) =>
      complete({ status: "copy", text: text || raw, raw, reason });
    if (!safeForInsertion(raw, text)) {
      return requireManualInsertion("unsafe-text");
    }
    if (!canStartWrite(session)) return requireManualInsertion("expired");
    session.phase = "preparing";
    this.startInsertion(session, text, raw, complete);
  }

  private startInsertion(session: Session, text: string, raw: string, complete: Complete, pasteLast?: PasteSelector): void {
    const requireManualInsertion = (reason: string) => complete({ status: "copy", text, raw, reason });
    const write = () => this.writeToTarget(session, text, raw, complete, requireManualInsertion);
    const remaining = timeLeft(session.writeStartDeadline);
    const copyBudget = this.platform === "darwin" ? MAC_BIND_TIMEOUT_MS : BIND_TIMEOUT_MS;
    // Linux helper startup can exceed 200 ms. Wait longer for a field, but
    // never extend the time a rejection can overwrite the clipboard.
    session.copyDeadline = operationDeadline(Math.min(copyBudget, remaining));
    session.bindingDeadline = this.platform === "linux"
      ? operationDeadline(Math.min(LINUX_BIND_TIMEOUT_MS, remaining))
      : session.copyDeadline;
    const opened = Effect.runSyncExit(Effect.sync(() => {
      if (session.stop) return this.open(undefined, session.releaseMicros, session.stop);
      return session.releaseMicros ? this.open(undefined, session.releaseMicros) : this.open(pasteLast);
    }));
    session.target = opened._tag === "Success" ? opened.value : null;
    if (session.target?.bindingStatus) {
      void this.bind(session, session.target.bindingStatus).then(write);
      return;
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
    // A cancellation, replacement or expiry can arrive during the handshake.
    if (this.current !== session || session.phase !== "preparing") return;
    if (!canStartWrite(session)) return requireManualInsertion("expired");
    const target = session.target;
    if (!target) return requireManualInsertion(session.unavailable ?? "unsupported");

    if (timeLeft(session.bindingDeadline) <= 0) return requireManualInsertion(bindingFailure("timeout", this.platform));
    session.phase = "inserting";
    // Only a timely lookup can start a new copy window during insertion.
    session.copyDeadline = this.platform === "linux" && !withinCopyWindow(session)
      ? "expired"
      : operationDeadline(INSERT_TIMEOUT_MS);
    // The write may have landed before the timeout. The UI asks users to check before pasting.
    session.timer = setTimeout(() => requireManualInsertion("timeout"), INSERT_TIMEOUT_MS);
    void target.insert(text).then((status) => {
      if (status === "inserted") complete({ status: "inserted", text, raw });
      else if (this.platform === "darwin" && status === "paste-sent") {
        if (this.current === session && session.stop && withinCopyWindow(session)) target.timing?.record();
        complete({ status, text, raw });
      } else if (this.platform === "darwin" && isClipboardConflict(status)) {
        requireManualInsertion(status);
      } else requireManualInsertion(publicTargetFailures.has(status) ? status : "failed");
    }, () => requireManualInsertion("failed"));
  }
}

export const dictation = new DictationService();
