import { expect, it } from "vitest";
import { dictationCueWave } from "./DictationCue.js";

it.each([
  ["start", 140, 330, 415],
  ["complete", 200, 392, 294],
] as const)("renders a quiet, faded %s cue with two distinct pitches", (cue, ms, first, last) => {
  const wav = dictationCueWave(cue);
  const rate = wav.readUInt32LE(24);
  const pcm = wav.subarray(44);
  expect(wav.readUInt32LE(40)).toBe(pcm.length);
  expect(pcm.length).toBe(2 * ms * rate / 1000);
  const samples = Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2));
  expect(samples[0]).toBe(0);
  expect(samples.at(-1)).toBe(0);
  expect(Math.max(...samples.map(Math.abs)) / 32767).toBeCloseTo(0.085, 2);

  // Measure pitch from rising zero crossings outside the crossfade.
  function pitch(start: number, end: number) {
    const window = samples.slice(start * samples.length, end * samples.length);
    const crossings = window.flatMap((value, i) =>
      value > 0 && (window[i - 1] ?? 1) <= 0 ? [i] : []);
    return rate * (crossings.length - 1) / ((crossings.at(-1) ?? 0) - (crossings[0] ?? 0));
  }
  expect(pitch(0.05, 0.39)).toBeCloseTo(first, 0);
  expect(pitch(0.57, 0.9)).toBeCloseTo(last, 0);
});
