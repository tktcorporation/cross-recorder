import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };

// Hutch runs this module after assembling the runnable app but before sealing it.
if (process.platform === "darwin") {
  const dir = process.env.ELECTROBUN_BUILD_DIR;
  const name = process.env.ELECTROBUN_APP_NAME;
  const version = process.env.ELECTROBUN_APP_VERSION;
  const channel = process.env.ELECTROBUN_BUILD_ENV;
  if (!dir || !name || !version || !channel || !["dev", "canary", "stable"].includes(channel)) {
    throw new Error("Missing macOS bundle context from Electrobun");
  }
  const bundle = channel === "stable" ? name : `${name}-${channel}`;
  const contents = join(dir, `${bundle}.app`, "Contents");
  const plist = join(contents, "Info.plist");
  for (const [key, value] of Object.entries({
    CFBundleShortVersionString: version,
    LSMinimumSystemVersion: pkg.macosMinimumVersion,
    LSApplicationCategoryType: "public.app-category.productivity",
    NSMicrophoneUsageDescription: "Cross Recorder uses the microphone to record audio and take dictation.",
    NSScreenCaptureUsageDescription: "Cross Recorder captures system audio during recordings you start.",
    NSSpeechRecognitionUsageDescription: "Cross Recorder transcribes recordings and dictation with Apple Speech.",
  })) {
    // plutil -replace covers existing keys; -insert covers keys Hutch does not emit.
    const exists = spawnSync("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist], {
      stdio: "ignore",
    }).status === 0;
    execFileSync("/usr/bin/plutil", [exists ? "-replace" : "-insert", key, "-string", value, plist]);
  }

  // A separate foreground app can receive a real dictation paste.
  const timer = join(contents, "Helpers", "Paste Timer.app");
  const macOS = join(timer, "Contents", "MacOS");
  mkdirSync(macOS, { recursive: true });
  renameSync(join(contents, "Resources", "app", "native", "PasteTimer"), join(macOS, "PasteTimer"));
  execFileSync("/usr/bin/plutil", ["-convert", "xml1", "-o", join(timer, "Contents", "Info.plist"), "-"], {
    input: JSON.stringify({
      CFBundleName: "Paste Timer",
      CFBundleIdentifier: "dev.crossrecorder.app.paste-timer",
      CFBundleExecutable: "PasteTimer",
      CFBundlePackageType: "APPL",
      CFBundleVersion: version,
      CFBundleShortVersionString: version,
      CFBundleDevelopmentRegion: "en",
      CFBundleLocalizations: ["en", "ja"],
      LSMinimumSystemVersion: pkg.macosMinimumVersion,
    }),
  });
  // Hutch signs nested apps before their parent on Developer ID releases.
  if (process.env.CROSS_SIGN_MAC_RELEASE !== "1") {
    execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", timer]);
  }
}
