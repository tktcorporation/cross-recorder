import { CUE_SAMPLE_RATE, dictationCueSamples, type DictationCue } from "../../shared/dictationCue.js";

async function play(cue: DictationCue) {
  const context = new AudioContext();
  // Autoplay restrictions can leave resume() pending until a later user gesture.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ready = await Promise.race([
      context.resume().then(() => context.state === "running"),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 100); }),
    ]);
    clearTimeout(timer);
    if (!ready) return;
    const samples = dictationCueSamples(cue);
    const buffer = context.createBuffer(1, samples.length, CUE_SAMPLE_RATE);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    await new Promise<void>((resolve) => {
      source.onended = () => resolve();
      timer = setTimeout(resolve, 500);
      source.start();
    });
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}

export function playDictationCue(cue: DictationCue): void {
  void play(cue).catch(() => console.warn("Could not play dictation cue"));
}
