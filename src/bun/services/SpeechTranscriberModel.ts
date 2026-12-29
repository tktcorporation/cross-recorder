import { dictationModelLocale } from "../../shared/fileTranscription.js";
import type { SpeechTranscriberStatus } from "../../shared/types.js";
import { speechTranscriberHelper } from "./NativeTranscription.js";

type Action = "status" | "install";

// Query the same executable that will transcribe the audio. Asset availability
// in a different process (e.g. the installer) need not match the recognizer.
async function modelCommand(action: Action, locale: string): Promise<SpeechTranscriberStatus> {
  const deadline = AbortSignal.timeout(action === "install" ? 10 * 60_000 : 8_000);
  const binary = await speechTranscriberHelper(deadline);
  if (deadline.aborted) return "error";
  if (!binary) return "unsupported";
  const flag = action === "install" ? "--install-speech-transcriber" : "--check-speech-transcriber";
  const task = Bun.spawn([binary, flag, "--language", locale], {
    stdin: "ignore", stdout: "pipe", stderr: "ignore",
    signal: deadline, killSignal: "SIGKILL", maxBuffer: 64,
  });
  const [code, output] = await Promise.all([task.exited, new Response(task.stdout).text()]);
  if (deadline.aborted || code !== 0) return "error";
  const status = output.trim();
  switch (status) {
    case "ready": case "download": case "downloading": case "unsupported": return status;
    default: return "error";
  }
}

// Downloads can outlast both the settings view and its RPC timeout. Only an
// explicit install action may start one. A status check never retries it.
let installation: { locale: string; status: "downloading" | "error" } | undefined;

export const speechTranscriberModel = {
  async status(language: unknown): Promise<SpeechTranscriberStatus> {
    const locale = dictationModelLocale(language);
    if (!locale) return "unsupported";
    if (installation?.locale === locale) {
      const { status } = installation;
      // Show a failed download once. Retry checks the on-disk model again.
      if (status === "error") installation = undefined;
      return status;
    }
    return modelCommand("status", locale).catch(() => "error" as const);
  },
  async install(language: unknown): Promise<SpeechTranscriberStatus> {
    const locale = dictationModelLocale(language);
    if (!locale || process.platform !== "darwin") return "unsupported";
    if (installation?.status === "downloading") return installation.locale === locale ? "downloading" : "error";
    installation = { locale, status: "downloading" };
    void modelCommand("install", locale).catch(() => "error" as const).then(status => {
      installation = status === "ready" || status === "downloading" ? undefined : { locale, status: "error" };
    });
    return "downloading";
  },
};
