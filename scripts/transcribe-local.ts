import { stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { decodeCompactAudio } from "../src/bun/services/MacAudioCodec.js";
import { pretranscribeMeetingPart } from "../src/bun/services/NativeTranscription.js";
import { transcribeDictationWav } from "../src/bun/services/SpeechChunks.js";

async function main() {
  const [input, locale = "ja"] = process.argv.slice(2);
  const extension = extname(input ?? "").toLowerCase();
  if (!input || process.argv.length > 4 || ![".mp3", ".m4a", ".wav"].includes(extension)) {
    console.error("Usage: bun scripts/transcribe-local.ts <recording.mp3|recording.m4a|recording.wav> [language]");
    return 1;
  }
  if (process.platform !== "darwin") {
    console.error("Local speech recognition requires macOS 13 or later.");
    return 1;
  }

  const language = new Intl.Locale(locale).toString();
  const file = resolve(input);
  if (!(await stat(file)).isFile()) {
    console.error("Choose a local audio file.");
    return 1;
  }
  // Resolve the input before pinning native helper lookup to this checkout.
  process.chdir(resolve(import.meta.dir, ".."));
  const recognize = (wave: string) =>
    transcribeDictationWav(wave, language, part => pretranscribeMeetingPart(part, language));
  const result = extension === ".wav" ? await recognize(file) : await decodeCompactAudio(file, recognize);
  process.stdout.write(result.text + "\n");
  return result.incomplete ? 2 : 0;
}

process.exitCode = await main().catch(() => {
  // Decoder and speech errors can include the input path or recognized text.
  console.error("Local transcription failed. Check the audio, native build, language and Speech Recognition permission.");
  return 1;
});
