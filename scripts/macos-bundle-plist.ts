import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";

// Hutch runs this module after assembling the runnable app but before sealing it.
if (process.platform === "darwin") {
  const dir = process.env.ELECTROBUN_BUILD_DIR;
  const name = process.env.ELECTROBUN_APP_NAME;
  const channel = process.env.ELECTROBUN_BUILD_ENV;
  if (!dir || !name || !channel || !["dev", "canary", "stable"].includes(channel)) {
    throw new Error("Missing macOS bundle context from Electrobun");
  }
  const bundle = channel === "stable" ? name : `${name}-${channel}`;
  const plist = join(dir, `${bundle}.app`, "Contents", "Info.plist");
  for (const [key, message] of Object.entries({
    NSMicrophoneUsageDescription: "Cross Recorder uses the microphone to record audio and take dictation.",
    NSScreenCaptureUsageDescription: "Cross Recorder captures system audio during recordings you start.",
    NSSpeechRecognitionUsageDescription: "Cross Recorder transcribes recordings and dictation with Apple Speech.",
  })) {
    // plutil -replace covers existing keys; -insert covers keys Hutch does not emit.
    const exists = Bun.spawnSync(["/usr/bin/plutil", "-extract", key, "raw", "-o", "-", plist], {
      stdout: "ignore",
      stderr: "ignore",
    }).exitCode === 0;
    execFileSync("/usr/bin/plutil", [exists ? "-replace" : "-insert", key, "-string", message, plist]);
  }
}
