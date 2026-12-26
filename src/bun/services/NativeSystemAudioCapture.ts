// src/bun/services/NativeSystemAudioCapture.ts
//
// Manages a native subprocess that captures system audio.
// プラットフォーム固有の差異（バイナリ名、エラーメッセージ等）は
// PlatformCaptureConfig に集約し、ビジネスロジックをプラットフォーム非依存に保つ。
//
// PCM data is read from stdout and written to the WAV file through the
// provided callback. Status/level/error messages arrive as JSON on stderr.

import type { AudioDevice, NativeMicrophone } from "../../shared/types.js";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  beginPcmReceipt,
  checkPcmReceipt,
  receivePcm,
  MIC_RECEIPT_POLICY,
  PCM_RECEIPT_POLICY,
  type PcmReceipt,
} from "./PcmReceipt.js";

type WriteChunkFn = (buffer: Buffer) => void;
type LevelCallback = (level: number) => void;
type ErrorCallback = (reason: string) => void;

// ---------------------------------------------------------------------------
// プラットフォーム定義
// ---------------------------------------------------------------------------

/**
 * プラットフォーム固有のキャプチャ設定。
 * 新しいプラットフォーム対応時はここに定義を追加するだけでよい。
 */
interface PlatformCaptureConfig {
  /** build/native 配下のバイナリ/スクリプトのファイル名 */
  binaryName: string;
  /** checkPermission 失敗時にユーザーに表示するガイダンス */
  permissionDeniedHint: string;
}

/**
 * プラットフォームごとのキャプチャ設定マップ。
 *
 * macOS: ScreenCaptureKit (Swift コンパイル済みバイナリ)
 * Linux: PipeWire/PulseAudio (シェルスクリプト)
 *
 * Windows は現在 WebView2 の getDisplayMedia で対応しており、
 * ネイティブキャプチャは未実装。対応時はここに追加する。
 */
const PLATFORM_CONFIGS: Partial<Record<NodeJS.Platform, PlatformCaptureConfig>> = {
  darwin: {
    binaryName: "capture-system-audio",
    permissionDeniedHint:
      "システム設定 > プライバシーとセキュリティ > 画面収録 で権限を許可してください。",
  },
  linux: {
    binaryName: "capture-system-audio.sh",
    permissionDeniedHint:
      "PipeWire (pw-cat) または PulseAudio (parec) がインストールされ、動作していることを確認してください。",
  },
};

// ---------------------------------------------------------------------------

interface ActiveCapture {
  process: ReturnType<typeof Bun.spawn>;
  microphone: boolean;
  sessionId: string;
  onLevel?: LevelCallback;
  onError?: ErrorCallback;
  onReceiveState?: (status: "gap" | "receiving") => void;
  receipt: PcmReceipt;
  receiptTimer?: ReturnType<typeof setInterval>;
  startupTimer?: ReturnType<typeof setTimeout>;
  cancelStartup?: () => void;
  errorReported: boolean;
  stdoutDone?: Promise<void>;
  draining?: boolean;
}

export class NativeSystemAudioCapture {
  private capture: ActiveCapture | null = null;

  /** 現在のプラットフォームに対応する設定を返す。未対応なら null。 */
  private static getPlatformConfig(): PlatformCaptureConfig | null {
    return PLATFORM_CONFIGS[process.platform] ?? null;
  }

  /**
   * キャプチャバイナリ/スクリプトのパスを探す。
   * 開発時は build/native、本番時はアプリバンドル内の native ディレクトリを探索する。
   */
  private static findBinaryPath(): string | null {
    const config = NativeSystemAudioCapture.getPlatformConfig();
    if (!config) return null;

    // Development: project root / build / native
    const devPath = path.join(process.cwd(), "build", "native", config.binaryName);
    if (fs.existsSync(devPath)) return devPath;

    // Production: relative to the bun entry (inside app bundle).
    // import.meta.dir is Bun-specific and undefined outside a Bun runtime
    // (e.g. this file transformed by Vite for a test run); path.resolve()
    // throws on an undefined argument, so guard it explicitly rather than
    // let that throw stand in for "binary not found".
    if (!import.meta.dir) return null;

    const prodPath = path.resolve(
      import.meta.dir,
      "..",
      "native",
      config.binaryName,
    );
    if (fs.existsSync(prodPath)) return prodPath;

    return null;
  }

  /** ネイティブシステム音声キャプチャがこのプラットフォームで利用可能か。 */
  static isAvailable(): boolean {
    return NativeSystemAudioCapture.findBinaryPath() !== null;
  }

  static async listMicrophones(): Promise<AudioDevice[]> {
    const binary = NativeSystemAudioCapture.findBinaryPath();
    if (process.platform !== "darwin" || !binary) return [];
    // An older helper must reject this probe, not start a capture.
    const proc = Bun.spawn([binary, "--mic", "--check", "--list-mics"], {
      stdout: "pipe", stderr: "ignore", timeout: 5000,
    });
    const output = await new Response(proc.stdout).text();
    if (await proc.exited !== 0) throw new Error("Microphone discovery failed.");
    const entries: unknown = JSON.parse(output);
    if (!Array.isArray(entries)) throw new Error("Invalid microphone list.");
    return entries.map((entry) => {
      if (typeof entry?.deviceId !== "string" || !entry.deviceId.startsWith("avf:") ||
          typeof entry.label !== "string" || typeof entry.isDefault !== "boolean") {
        throw new Error("Invalid microphone entry.");
      }
      return { deviceId: entry.deviceId, kind: "audioinput", label: entry.label, isDefault: entry.isDefault };
    });
  }

  /**
   * プリフライトチェック: キャプチャバイナリの起動可否と権限を確認する。
   * 失敗時の reason にはプラットフォーム適切なガイダンスが含まれる。
   */
  static async checkPermission(): Promise<{
    ok: boolean;
    reason?: string;
    hint?: string;
  }> {
    const config = NativeSystemAudioCapture.getPlatformConfig();
    const binaryPath = NativeSystemAudioCapture.findBinaryPath();
    if (!binaryPath || !config) {
      return { ok: false, reason: "Native capture binary not found" };
    }

    const proc = Bun.spawn([binaryPath, "--check"], {
      stdout: "ignore",
      stderr: "pipe",
    });

    const decoder = new TextDecoder();
    let stderr = "";
    const stderrReader = (proc.stderr as ReadableStream<Uint8Array>).getReader();
    const readStatus = async () => {
      for (;;) {
        const { value, done } = await stderrReader.read();
        if (done) break;
        stderr += decoder.decode(value, { stream: true });
      }
    };

    // Bound both exit and EOF below the 30s RPC timeout. A descendant may
    // inherit stderr and keep the pipe open after the helper exits.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("System audio permission check timed out. Try again."));
      }, 25_000);
    });
    try {
      await Promise.race([Promise.all([readStatus(), proc.exited]), timeout]);
    } catch (error) {
      if (proc.exitCode === null) proc.kill("SIGKILL");
      void stderrReader.cancel().catch(() => {
        /* The pipe may already have failed. */
      });
      throw error;
    } finally {
      clearTimeout(timer);
    }

    // Parse the last JSON line from stderr
    const lines = stderr.trim().split("\n");
    for (const line of lines.reverse()) {
      try {
        const msg = JSON.parse(line) as Record<string, unknown>;
        if (msg.check === "ok" && proc.exitCode === 0) return { ok: true };
        if (msg.check === "error") {
          return {
            ok: false,
            reason: String(msg.reason ?? "Unknown error"),
            hint: config.permissionDeniedHint,
          };
        }
      } catch {
        /* skip non-JSON */
      }
    }

    return {
      ok: false,
      reason: `Preflight check failed (exit code: ${proc.exitCode})`,
      hint: config.permissionDeniedHint,
    };
  }

  /** Whether a capture is currently running (optionally for a specific session). */
  isActive(sessionId?: string): boolean {
    if (!this.capture) return false;
    if (sessionId) return this.capture.sessionId === sessionId;
    return true;
  }

  isDraining(sessionId: string): boolean {
    return this.capture?.sessionId === sessionId && this.capture.draining === true;
  }

  /**
   * Start native system audio capture.
   *
   * @param sessionId  Recording session ID (used for bookkeeping)
   * @param sampleRate Sample rate in Hz (e.g. 48000)
   * @param writeChunk Called with raw PCM Int16LE buffers to write to the WAV file
   * @param onLevel    Called periodically with the RMS audio level (0..1)
   * @param onError    Called if the subprocess reports an error or crashes
   * @param onReceiveState Receipt gaps and recovery; system audio may pause during silence
   */
  async start(
    sessionId: string,
    sampleRate: number,
    writeChunk: WriteChunkFn,
    onLevel?: LevelCallback,
    onError?: ErrorCallback,
    onReceiveState?: (status: "gap" | "receiving") => void,
    microphone?: NativeMicrophone,
    beforePrompt?: Promise<void>,
  ): Promise<void> {
    if (this.capture) {
      throw new Error("Native system audio capture is already active");
    }

    const binaryPath = NativeSystemAudioCapture.findBinaryPath();
    if (!binaryPath) {
      throw new Error("Native system audio capture binary not found");
    }

    const args = [binaryPath, "--sample-rate", String(sampleRate), "--channels", microphone ? "1" : "2"];
    if (microphone) {
      if (process.platform !== "darwin") throw new Error("Native microphone capture requires macOS.");
      args.push("--mic");
      if (beforePrompt) args.push("--wait-before-prompt");
      if (microphone.deviceId !== undefined) {
        if (!/^avf:[a-f0-9]+$/.test(microphone.deviceId)) throw new Error("Select the microphone again.");
        args.push("--device-id", microphone.deviceId);
      } else if (microphone.label !== null) {
        if (!microphone.label?.trim() || microphone.label.includes("\0")) {
          throw new Error("Select the microphone again before recording.");
        }
        args.push("--device-label", microphone.label);
      }
    }
    const proc = Bun.spawn(args, {
      stdin: beforePrompt ? "pipe" : "ignore", stdout: "pipe", stderr: "pipe",
    });

    const capture: ActiveCapture = {
      process: proc, microphone: Boolean(microphone), sessionId, onLevel, onError, onReceiveState,
      receipt: { status: "ended" }, errorReported: false,
    };
    this.capture = capture;
    // An already authorized mic streams without waiting for this byte.
    // Only unblock a prompt in this session's still-live helper.
    if (beforePrompt && proc.stdin) {
      const input = proc.stdin;
      void beforePrompt.then(async () => {
        if (this.capture === capture && proc.exitCode === null) input.write(new Uint8Array([1]));
        await input.end();
      }).catch(() => {
        if (this.capture === capture && proc.exitCode === null) proc.kill("SIGKILL");
      });
    }
    const decoder = new TextDecoder();
    const stderrReader = (proc.stderr as ReadableStream<Uint8Array>).getReader();
    try {
      const firstMsg = await this.readNextMessage(capture, stderrReader, decoder, "");
      if (this.capture !== capture) throw new Error("Native capture startup was stopped");
      if (firstMsg.message.error) throw new Error(String(firstMsg.message.error));
      if (firstMsg.message.status !== "started") {
        throw new Error(`Unexpected native capture status: ${JSON.stringify(firstMsg.message)}`);
      }
      // A system-only helper can ignore unknown flags. Never write its output
      // into the microphone track or submit it for dictation.
      if (microphone && firstMsg.message.source !== "mic") {
        throw new Error("The installed audio helper does not support microphone capture.");
      }
      if (microphone?.deviceId && firstMsg.message.deviceId !== microphone.deviceId) {
        throw new Error("Could not verify the selected microphone. Choose a microphone again.");
      }
      capture.receipt = beginPcmReceipt(performance.now());
      const policy = microphone ? MIC_RECEIPT_POLICY : PCM_RECEIPT_POLICY;
      capture.receiptTimer = setInterval(() => {
        if (this.capture !== capture) return;
        this.updateReceipt(capture, checkPcmReceipt(capture.receipt, performance.now(), policy.gapAfterMs));
      }, policy.checkEveryMs);
      this.readStderrLoop(capture, stderrReader, decoder, firstMsg.remaining);
      capture.stdoutDone = this.readStdoutLoop(capture, (proc.stdout as ReadableStream<Uint8Array>).getReader(), writeChunk, sampleRate);
    } catch (err) {
      if (this.capture === capture) this.capture = null;
      this.endReceipt(capture);
      // A stalled AVFoundation startup can block the queue handling SIGTERM.
      // An unacknowledged microphone has no audio to flush.
      if (microphone) proc.kill("SIGKILL");
      else proc.kill();
      // Cancel only this producer's pending startup read; a replacement owns its own reader.
      try {
        await stderrReader.cancel();
      } catch (cancelError) {
        console.error("[NativeSystemAudioCapture] startup reader cancellation failed:", cancelError);
      }
      throw err;
    }
  }

  resetReceipt(sessionId: string): void {
    const capture = this.capture;
    if (capture?.sessionId === sessionId && capture.receipt.status !== "ended") {
      capture.receipt = beginPcmReceipt(performance.now());
    }
  }

  /** Stop any active capture, waiting for the subprocess to exit. */
  async stop(flush = false): Promise<void> {
    if (!this.capture) return;

    const capture = this.capture;
    const proc = capture.process;
    // The helper can still have samples queued when it receives SIGTERM.
    // Keep the reader attached until EOF only for a normal save. Revocation,
    // limits and cancellation must stop accepting bytes synchronously.
    capture.draining = flush && capture.stdoutDone !== undefined;
    if (!capture.draining) this.capture = null;
    if (capture.draining && capture.microphone) this.checkMicGap(capture, performance.now());
    this.endReceipt(capture);
    capture.cancelStartup?.();

    proc.kill("SIGTERM");

    // Wait for exit with a timeout
    const exitPromise = capture.draining ? Promise.all([proc.exited, capture.stdoutDone]) : proc.exited;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const timeoutPromise = new Promise<void>((resolve) => {
      stopTimer = setTimeout(() => {
        timedOut = true;
        resolve();
      }, 3000);
    });
    try {
      await Promise.race([exitPromise, timeoutPromise]);
    } finally {
      clearTimeout(stopTimer);
      if (this.capture === capture) this.capture = null;
    }

    if (proc.exitCode === null) {
      proc.kill("SIGKILL");
    }
    if (!capture.draining) return;
    if (timedOut) {
      this.reportStdoutFailure(capture, "Timed out saving the last audio samples.");
    } else if (capture.microphone && (proc.exitCode !== 0 || proc.signalCode)) {
      // The microphone helper exits cleanly after flushing its sample queue.
      // System audio producers may instead terminate directly on SIGTERM.
      this.reportStdoutFailure(capture, "Microphone stopped before all audio could be saved.");
    }
  }

  /** Convenience: stop only if there is an active capture (optionally for a session). */
  async stopIfActive(sessionId?: string, flush = false): Promise<void> {
    if (this.isActive(sessionId)) {
      await this.stop(flush);
    }
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private async readNextMessage(
    capture: ActiveCapture,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    decoder: TextDecoder,
    buffer: string,
  ): Promise<{ message: Record<string, unknown>; remaining: string }> {
    let buf = buffer;

    const timeout = new Promise<never>((_, reject) => {
      capture.cancelStartup = () => reject(new Error("Native capture startup was stopped"));
      capture.startupTimer = setTimeout(() => {
        reject(new Error("Timeout waiting for native capture process to start"));
      }, 10_000);
    });

    const read = async (): Promise<{
      message: Record<string, unknown>;
      remaining: string;
    }> => {
      for (;;) {
        if (this.capture !== capture) throw new Error("Native capture startup was stopped");
        const newlineIdx = buf.indexOf("\n");
        if (newlineIdx >= 0) {
          const line = buf.slice(0, newlineIdx).trim();
          buf = buf.slice(newlineIdx + 1);
          if (line) {
            try {
              return {
                message: JSON.parse(line) as Record<string, unknown>,
                remaining: buf,
              };
            } catch {
              /* skip non-JSON lines */
            }
          }
          continue;
        }

        const { value, done } = await reader.read();
        if (done) throw new Error("Native capture process exited unexpectedly");
        buf += decoder.decode(value, { stream: true });
      }
    };

    try {
      return await Promise.race([read(), timeout]);
    } finally {
      clearTimeout(capture.startupTimer);
      capture.startupTimer = undefined;
      capture.cancelStartup = undefined;
    }
  }

  /**
   * stderr からの JSON メッセージを処理する（エラー通知のみ）。
   * レベル報告は readStdoutLoop で PCM データから直接計算するため、
   * ネイティブバイナリ/スクリプト側での level 実装は不要。
   */
  private readStderrLoop(
    capture: ActiveCapture,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    decoder: TextDecoder,
    initialBuffer: string,
  ): void {
    let buffer = initialBuffer;

    // readNextMessage() が最初のメッセージを切り出した残りを initialBuffer
    // として渡してくる。1 回の reader.read() で複数行がまとめて届くと、
    // その残りには 2 行目以降がすでに含まれていることがある。この関数を
    // reader.read() の前に一度呼ばずにいると、その分の行はストリームが
    // 追加データ無しで閉じた場合（後続の read() が done:true を返して
    // ループを抜ける場合）に処理されないまま失われる。
    const processBufferedLines = (): void => {
      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);

        if (!line) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue; // skip non-JSON lines
        }
        // JSON.parse は "null" のような非オブジェクトの有効な JSON も
        // 受理する。msg.error への素朴なアクセスはその場合に投げ、
        // 外側の catch がループごと終了させてしまうため、オブジェクト
        // であることを確認してからプロパティへアクセスする。
        if (typeof parsed !== "object" || parsed === null) continue;
        const msg = parsed as Record<string, unknown>;
        if (typeof msg.error === "string") {
          try {
            if (this.capture === capture) {
              this.endReceipt(capture);
              capture.onError?.(msg.error);
              capture.errorReported = true;
            }
          } catch (err) {
            // onError（RPC 送信等）の失敗をここで飲み込まずループの外
            // まで伝播させると、以後このセッションでネイティブ側の
            // エラーが二度と通知されなくなる。失敗は記録しつつ、
            // 後続のメッセージ処理は継続する。fire-and-forget な
            // バックグラウンドループで、この失敗を意味のある形で
            // 返せる呼び出し元が存在しないため、error-handling.md
            // 原則 5（握りつぶさない）の例外としてログ止まりにする。
            console.error(
              "[NativeSystemAudioCapture] onError callback failed:",
              err,
            );
          }
        }
      }
    };

    void (async () => {
      try {
        processBufferedLines();
        for (;;) {
          const { value, done } = await reader.read();
          if (done || this.capture !== capture) break;

          buffer += decoder.decode(value, { stream: true });
          processBufferedLines();
        }
      } catch {
        /* stream closed */
      }
    })();
  }

  /**
   * stdout から PCM Int16LE データを読み、writeChunk に渡す。
   * 同時に RMS レベルを計算し、マイクは約40ms、システム音声は約100msごとに onLevel コールバックに報告する。
   *
   * レベル計算をここで行うことで、ネイティブバイナリ/スクリプト側は
   * 「PCM を stdout に出す」だけに専念でき、プラットフォーム間で一貫した
   * レベル報告が得られる。
   */
  private readStdoutLoop(
    capture: ActiveCapture,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    writeChunk: WriteChunkFn,
    sampleRate: number,
  ): Promise<void> {
    // A stopped reader may still wake after a later capture has started.
    // Bind callbacks to the producer that owns this reader.
    const levelReportInterval = Math.max(1, Math.floor(sampleRate / (capture.microphone ? 25 : 10)));
    let squareSum = 0;
    let sampleCount = 0;
    let levelWarningSent = false;
    const warnOnce = () => {
      if (levelWarningSent) return;
      levelWarningSent = true;
      try {
        console.warn("[NativeSystemAudioCapture] Level notification failed");
      } catch {
        // A closed log sink cannot report its own failure. Keep recording.
      }
    };

    return (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (this.capture !== capture) break;
          if (done) {
            if (!capture.draining) this.reportStdoutFailure(capture, "Native capture stdout ended unexpectedly");
            break;
          }
          const now = performance.now();
          if (capture.microphone) this.checkMicGap(capture, now);
          this.updateReceipt(capture, receivePcm(capture.receipt, value.byteLength, now));
          if (this.capture !== capture) break;

          writeChunk(Buffer.from(value));
          if (this.capture !== capture) break;
          if (capture.draining) continue;

          // PCM Int16LE のサンプルから RMS レベルを計算
          const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
          const numSamples = Math.floor(value.byteLength / 2);
          for (let i = 0; i < numSamples; i++) {
            const sample = view.getInt16(i * 2, true) / 32768;
            squareSum += sample * sample;
            sampleCount++;
          }

          if (sampleCount >= levelReportInterval) {
            const rms = Math.sqrt(squareSum / sampleCount);
            // rms * 2 で見やすい範囲にスケール（macOS Swift 実装と同じ）
            const level = Math.min(1, rms * 2);
            squareSum = 0;
            sampleCount = 0;
            // The meter may disappear while recording continues. Retry at the
            // next interval without treating a UI failure as a failed write.
            try {
              capture.onLevel?.(level);
            } catch {
              warnOnce();
            }
          }
        }
      } catch (err) {
        // stop() が既に this.capture を null にしていれば意図した停止なので
        // 無視する（オプショナルチェイニングで no-op になる）。それ以外は
        // writeChunk（ディスク書き込み・ヘッダーチェックポイント含む）や
        // ストリーム読み取りの想定外の失敗なので、握りつぶさず呼び出し元へ
        // 伝える。
        if (this.capture === capture) {
          this.reportStdoutFailure(capture, err instanceof Error ? err.message : String(err));
        }
      }
    })();
  }
  // A resumed sample or a save can arrive before the next timer tick.
  // Check before either can erase evidence of an interruption.
  private checkMicGap(capture: ActiveCapture, now: number): void {
    this.updateReceipt(capture, checkPcmReceipt(capture.receipt, now, MIC_RECEIPT_POLICY.gapAfterMs));
  }

  private endReceipt(capture: ActiveCapture): void {
    capture.receipt = { status: "ended" };
    clearInterval(capture.receiptTimer);
    capture.receiptTimer = undefined;
  }

  private updateReceipt(capture: ActiveCapture, next: PcmReceipt): void {
    const previous = capture.receipt.status;
    capture.receipt = next;
    if ((next.status === "gap" && previous !== "gap") ||
        (next.status === "receiving" && previous === "gap")) {
      try {
        capture.onReceiveState?.(next.status);
      } catch (err) {
        // Advisory notification failure must not terminate the PCM reader.
        console.error("[NativeSystemAudioCapture] onReceiveState callback failed:", err);
      }
    }
  }

  private reportStdoutFailure(capture: ActiveCapture, reason: string): void {
    this.endReceipt(capture);
    if (capture.errorReported) return;
    capture.errorReported = true;
    try {
      capture.onError?.(reason);
    } catch (err) {
      // The background reader has no caller to return notification failures to.
      console.error("[NativeSystemAudioCapture] onError callback failed:", err);
    }
  }

}
