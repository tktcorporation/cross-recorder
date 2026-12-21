export type DictationCue = "start" | "complete";

export const CUE_SAMPLE_RATE = 24_000;

export function dictationCueSamples(cue: DictationCue) {
  const [first, last, duration] = cue === "start"
    ? [330, 415, 0.14] as const
    : [392, 294, 0.20] as const;
  // Overlap two softly struck notes and let the second ring a little longer.
  function note(time: number, frequency: number, length: number) {
    if (time <= 0 || time >= length) return 0;
    const fade = Math.min(time / 0.014, (length - time) / (length - 0.014));
    const envelope = Math.sin(fade * Math.PI / 2) ** 2;
    return 0.085 * envelope * Math.sin(2 * Math.PI * frequency * time);
  }
  const samples = new Float32Array(Math.round(duration * CUE_SAMPLE_RATE));
  for (let i = 0; i < samples.length; i++) {
    const time = i / CUE_SAMPLE_RATE;
    samples[i] = note(time, first, duration * 0.56)
      + note(time - duration * 0.40, last, duration * 0.60);
  }
  return samples;
}
