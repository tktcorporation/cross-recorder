import { expect, it } from "vitest";
import { MeetingWave } from "./meetingWave.js";

it("propagates an attack and a slower release between uneven meeting updates", () => {
  const wave = new MeetingWave();
  const bars = Array<number>(7).fill(0);
  expect(wave.advance(0, bars)).toBe(false);
  wave.push(10, 1);
  expect(wave.advance(10, bars)).toBe(true);
  wave.advance(35, bars);
  expect(bars.slice(0, 2)).toEqual([0.5, 0]);
  wave.advance(85, bars);
  expect(bars.slice(0, 3)).toEqual([1, 0.5, 0]);

  wave.push(117, 0);
  wave.advance(187, bars);
  expect(bars[0]).toBeCloseTo(0.5);
  expect(bars[2]).toBe(1);
  for (let time = 200; time <= 560; time += 40) {
    wave.push(time, 0);
    wave.advance(time, bars);
  }
  expect(wave.advance(561, bars)).toBe(false);
  expect(bars).toEqual(Array(7).fill(0));
});

it("decays stale input even after a long gap in animation frames", () => {
  const wave = new MeetingWave();
  const bars = Array<number>(7).fill(0);
  wave.push(0, 0.8);
  wave.push(135, 0.8);
  wave.advance(300, bars);
  expect(bars[0]).toBe(0.8);
  expect(wave.advance(425, bars)).toBe(true);
  expect(bars[0]).toBeCloseTo(0.4);
  expect(wave.advance(10_000, bars)).toBe(false);
  expect(bars).toEqual(Array(7).fill(0));
});
