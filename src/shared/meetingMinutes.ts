import { transcriptTexts } from "./transcripts.js";
import type { RecordingMetadata } from "./types.js";

/** Note offsets and the switch to meeting mode both use the original recording clock. */
export function meetingPosition(atMs: number, durationSeconds: number): number | null {
  if (!Number.isFinite(atMs) || atMs < 0 ||
      !Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  return Math.min(1, atMs / (durationSeconds * 1000));
}

function timestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, "0")).join(":");
}

/** A local export of what the user wrote and explicitly transcribed. */
export function formatMeetingMinutes(recording: RecordingMetadata): string {
  const { meeting } = recording;
  if (!meeting) return "";
  const date = new Date(recording.createdAt);
  const lines = [
    "Meeting minutes",
    `Recorded · ${Number.isFinite(date.getTime()) ? date.toLocaleString() : "—"}`,
    `Recording duration · ${timestamp(recording.durationMs)}`,
    `Meeting mode started at ${timestamp(meeting.startedAtMs)}`,
    "",
    "Notes",
  ];
  if (!meeting.notes.length) lines.push("No notes taken.");
  for (const note of meeting.notes) {
    lines.push(`[${timestamp(note.atMs)}] ${note.text}`);
  }

  // Transcription is per track and covers the full recording, including any
  // audio before the switch to meeting mode. Keep sources separate.
  const texts = transcriptTexts(recording);
  for (const source of ["mic", "system"] as const) {
    const text = texts[source];
    if (text === undefined) continue;
    const label = source === "mic" ? "Microphone" : "System audio";
    lines.push("", `${label} transcript · Full recording`, text || "No speech detected.");
  }
  return lines.join("\n");
}
