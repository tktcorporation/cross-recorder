// Evaluate the same envelope at progressively older times on either side
// of the center. A missed frame never changes the wave's travel speed.
const spacingMs = 50;
const attackMs = 50;
const releaseMs = 140;
const staleMs = 220;

type Sample = { at: number; from: number; target: number };

export class MeetingWave {
  private samples: Sample[] = [];

  private levelAt(time: number) {
    const sample = this.samples.find(({ at }) => at <= time);
    if (!sample) return 0;
    const { at, from, target } = sample;
    const age = time - at;
    if (age >= staleMs) return target * Math.max(0, 1 - (age - staleMs) / releaseMs);
    const duration = target > from ? attackMs : releaseMs;
    return age >= duration ? target : from + (target - from) * age / duration;
  }

  push(time: number, target: number) {
    // Repeated silence must let the current release finish.
    if (target === 0 && !this.samples[0]?.target) return;
    this.samples.unshift({ at: time, from: this.levelAt(time), target });
  }

  // Keep the last transition preceding the oldest visible bar.
  advance(time: number, bars: number[]) {
    const oldest = time - (bars.length - 1) * spacingMs;
    const index = this.samples.findIndex(({ at }) => at <= oldest);
    if (index >= 0) this.samples.length = index + 1;
    for (let i = 0; i < bars.length; i++) bars[i] = this.levelAt(time - i * spacingMs);
    const latest = this.samples[0];
    const starting = latest && latest.target > 0 && time < latest.at + attackMs;
    return Boolean(starting) || bars.some(level => level > 0);
  }
}
