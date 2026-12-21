import { describe, it, expect } from "vitest";
import { exportTracks, encodeMp3, bytesToBase64, type PcmSource } from "./AudioExporter.js";

/** テスト用の PCM 音源を生成する (AudioBuffer 非依存)。 */
function makeSource(channels: Float32Array[], sampleRate = 48000): PcmSource {
  return {
    sampleRate,
    numberOfChannels: channels.length,
    length: channels[0]?.length ?? 0,
    getChannelData: (ch) => channels[ch]!,
  };
}

describe("exportTracks", () => {
  it("rejects legacy WAV downloads before mixing", async () => {
    // @ts-expect-error Older clients could request WAV.
    await expect(exportTracks([], "wav")).rejects.toThrow("Only MP3");
  });
});

describe("encodeMp3", () => {
  it("produces a non-empty MP3 byte stream with a valid frame sync", () => {
    // 1 秒分のサイン波 (mono) をエンコードして MP3 として成立することを確認
    const sampleRate = 48000;
    const samples = new Float32Array(sampleRate);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.5;
    }
    const mp3 = encodeMp3(makeSource([samples], sampleRate), 192);

    expect(mp3.byteLength).toBeGreaterThan(0);
    // MPEG フレーム同期語: 11 bit すべて 1 (0xFF, 上位 3 bit)
    expect(mp3[0]).toBe(0xff);
    expect(mp3[1]! & 0xe0).toBe(0xe0);
  });
});

describe("bytesToBase64", () => {
  it("round-trips through atob", () => {
    const bytes = new Uint8Array([0, 1, 2, 253, 254, 255]);
    const b64 = bytesToBase64(bytes);
    const decoded = atob(b64);
    expect(decoded.length).toBe(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      expect(decoded.charCodeAt(i)).toBe(bytes[i]);
    }
  });

  it("handles arrays larger than the 32KB chunk boundary", () => {
    const bytes = new Uint8Array(0x8000 + 100);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
    const decoded = atob(bytesToBase64(bytes));
    expect(decoded.length).toBe(bytes.length);
    expect(decoded.charCodeAt(bytes.length - 1)).toBe((bytes.length - 1) % 256);
  });
});
