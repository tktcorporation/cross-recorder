// WebAudio の Int16LE PCM から全チャンネルの RMS を求め、メーター用に 2 倍する。
export function pcmLevel(buffer: Buffer): number {
  const sampleCount = Math.floor(buffer.length / 2);
  if (sampleCount === 0) return 0;

  let squareSum = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sample = buffer.readInt16LE(i * 2) / 32768;
    squareSum += sample * sample;
  }
  return Math.min(1, Math.sqrt(squareSum / sampleCount) * 2);
}
