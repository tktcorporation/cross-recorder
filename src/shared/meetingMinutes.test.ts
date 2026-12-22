import { describe, expect, it } from "vitest";
import { formatMeetingMinutes, meetingPosition } from "./meetingMinutes.js";
import type { RecordingMetadata } from "./types.js";

const recording: RecordingMetadata = {
  id: "meeting",
  fileName: "session",
  filePath: "/private/session",
  createdAt: "2026-01-13T12:00:00Z",
  tracks: [],
  config: {
    sampleRate: 48000, channels: 2, bitDepth: 16,
    micEnabled: true, systemAudioEnabled: true, micDeviceId: null,
  },
  fileSizeBytes: 0,
  durationMs: 3723000,
  meeting: {
    startedAtMs: 30500,
    notes: [
      { atMs: 61100, text: "確認する\n次の議題" },
      { atMs: 3610900, text: "Review" },
    ],
  },
};

describe("meeting minutes", () => {
  it("keeps full recording offsets, date and multi-line notes without leaking file paths", () => {
    const result = formatMeetingMinutes(recording);
    expect(result).toContain(new Date(recording.createdAt).toLocaleString());
    expect(result).toContain("Recording duration · 01:02:03");
    expect(result).toContain("Meeting mode started at 00:00:30");
    expect(result).toContain("[00:01:01] 確認する\n次の議題\n[01:00:10] Review");
    expect(result).not.toContain(recording.filePath);
    expect(result).not.toContain("transcript");
  });

  it("labels each source separately, including a legacy transcript", () => {
    const result = formatMeetingMinutes({
      ...recording,
      transcription: { status: "done", trackKind: "mic", text: "Question" },
      transcripts: { system: "Reply" },
    });
    expect(result).toContain("Microphone transcript · Full recording\nQuestion");
    expect(result).toContain("System audio transcript · Full recording\nReply");
  });

  it("interleaves both sources on the original clock without repeating their full texts", () => {
    const result = formatMeetingMinutes({
      ...recording,
      transcripts: { mic: "質問です。\n了解です。", system: "回答です。" },
      transcriptSegments: {
        mic: [{ atMs: 3000, text: "質問です。" }, { atMs: 3610000, text: "了解です。" }],
        system: [{ atMs: 66000, text: "回答です。" }],
      },
    });
    expect(result).toContain("[00:00:03] Microphone\n質問です。\n\n[00:01:06] System audio\n回答です。\n\n[01:00:10] Microphone\n了解です。");
    expect(result.match(/です。/g)).toHaveLength(3);
  });

  it("falls back per track when timing data is absent, invalid or stale", () => {
    for (const system of [undefined, [{ atMs: -1, text: "Reply" }], [{ atMs: 0, text: "Earlier" }]]) {
      const result = formatMeetingMinutes({
        ...recording,
        transcripts: { mic: "Question", system: "Reply" },
        transcriptSegments: { mic: [{ atMs: 1000, text: "Question" }], system },
      });
      expect(result).toContain("[00:00:01] Microphone\nQuestion");
      expect(result).toContain("System audio transcript · Full recording\nReply");
      expect(result).not.toContain("Earlier");
    }
  });
  it("retains legacy text with no track details", () => {
    const result = formatMeetingMinutes({ ...recording, transcription: { status: "done", text: "Original text" } });
    expect(result).toContain("Original text");
  });

  it("distinguishes no notes, silence, and ordinary recordings", () => {
    const result = formatMeetingMinutes({
      ...recording, meeting: { startedAtMs: 0, notes: [] }, transcripts: { mic: "" },
    });
    expect(result).toContain("No notes taken.");
    expect(result).toContain("No speech detected.");
    expect(formatMeetingMinutes({ ...recording, meeting: undefined })).toBe("");
  });
});

describe("meetingPosition", () => {
  it("converts original offsets to normalized player progress and clamps overrun", () => {
    expect(meetingPosition(7500, 30)).toBe(0.25);
    expect(meetingPosition(30190, 30)).toBe(1);
    expect(meetingPosition(0, 30)).toBe(0);
  });

  it("does not seek until the track has loaded or for invalid offsets", () => {
    expect(meetingPosition(10, 0)).toBeNull();
    expect(meetingPosition(-1, 3)).toBeNull();
    expect(meetingPosition(NaN, 3)).toBeNull();
  });
});
