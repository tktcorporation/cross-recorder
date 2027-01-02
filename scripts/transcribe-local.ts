import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { supportedAudioExtension, transcribeLocalFile } from "../src/bun/services/LocalAudioFile.js";

async function main() {
  const [input, locale = "ja"] = process.argv.slice(2);
  if (!input || process.argv.length > 4 || !supportedAudioExtension(input)) {
    console.error("Usage: bun scripts/transcribe-local.ts <recording.mp3|recording.m4a|recording.wav> [language]");
    return 1;
  }
  if (process.platform !== "darwin") {
    console.error("Local speech recognition requires macOS 14 or later.");
    return 1;
  }

  const file = resolve(input);
  if (!(await stat(file)).isFile()) {
    console.error("Choose a local audio file.");
    return 1;
  }
  const result = await transcribeLocalFile(file, locale);
  process.stdout.write(result.text + "\n");
  return result.incomplete ? 2 : 0;
}

process.exitCode = await main().catch(() => {
  // Decoder and speech errors can include the input path or recognized text.
  console.error("Local transcription failed. Check the audio, native build, language and Speech Recognition permission.");
  return 1;
});
