import { lstat } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import { fileSpeechLanguage } from "../../shared/fileTranscription.js";
import { readPartialTranscript } from "../../shared/transcriptGaps.js";
import { decodeCompactAudio } from "./MacAudioCodec.js";
import { FileSpeechError, localFileRecognizer } from "./NativeTranscription.js";
import { NoSpeechError, SpeechSectionError, transcribeDictationWav } from "./SpeechChunks.js";

export class LocalFileError extends Error {
  constructor(readonly code: "unsupported" | "language" | "recognition" | "access" | "no-speech" | "decode") {
    super(code);
  }
}

export function supportedAudioExtension(file: string) {
  return [".mp3", ".m4a", ".wav"].includes(extname(file).toLowerCase());
}

export async function transcribeLocalFile(
  absolutePath: string, language: string,
): Promise<{ text: string; incomplete: boolean }> {
  if (process.platform !== "darwin" || !supportedAudioExtension(absolutePath)) throw new LocalFileError("unsupported");
  const choice = fileSpeechLanguage(language);
  if (!choice) throw new LocalFileError("language");
  // Give bare codes a normal regional model (ja-JP, en-US, hi-IN), preserving explicit script/region choices.
  const region = !choice.includes("-") && new Intl.Locale(choice).maximize().region;
  const locale = region ? `${choice}-${region}` : choice;
  if (!isAbsolute(absolutePath) || !(await lstat(absolutePath).catch(() => undefined))?.isFile()) {
    throw new LocalFileError("access");
  }
  try {
    const recognize = await localFileRecognizer(locale);
    const run = (wave: string) => transcribeDictationWav(wave, locale, recognize);
    const { text, incomplete, plan, segments } = extname(absolutePath).toLowerCase() === ".wav"
      ? await run(absolutePath)
      : await decodeCompactAudio(absolutePath, run);
    const reading = incomplete && plan && readPartialTranscript(text, segments, plan, locale);
    if (reading) {
      return { text: `${reading.text}\n\n${reading.label} · ${reading.ranges.join(", ")}`, incomplete };
    }
    return { text, incomplete };
  } catch (error) {
    // Only classified errors leave this boundary. Decoder diagnostics may contain the input path.
    if (error instanceof FileSpeechError) throw new LocalFileError(error.code);
    if (error instanceof SpeechSectionError) throw new LocalFileError("recognition");
    if (error instanceof NoSpeechError) throw new LocalFileError("no-speech");
    throw new LocalFileError("decode");
  }
}
