import { transcriptTexts } from "./transcripts.js";
import type { RecordingMetadata, TrackKind } from "./types.js";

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

type MeetingTurn = { atMs: number; source: TrackKind; text: string };
const compact = (text: string) => text.replace(/\s+/gu, "");

/** Never guess timestamps for older recordings or hide text behind stale timing data. */
export function meetingTranscript(recording: RecordingMetadata) {
  const untimed = transcriptTexts(recording);
  if (untimed.mic === undefined && untimed.system === undefined && recording.transcription?.status === "done") {
    untimed.mic = recording.transcription.text;
  }
  const turns: MeetingTurn[] = [];
  for (const source of ["mic", "system"] as const) {
    const segments = recording.transcriptSegments?.[source];
    const text = untimed[source];
    if (!text || !Array.isArray(segments) || !segments.length ||
        !segments.every((s) => Number.isFinite(s?.atMs) && s.atMs >= 0 && typeof s.text === "string" && s.text.trim()) ||
        compact(segments.map((s) => s.text).join("")) !== compact(text)) continue;
    delete untimed[source];
    for (const segment of segments) turns.push({ ...segment, source });
  }
  turns.sort((a, b) => a.atMs - b.atMs);
  return { turns, untimed };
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

  const { turns, untimed } = meetingTranscript(recording);
  if (turns.length) lines.push("", "Transcript");
  for (const { atMs, source, text } of turns) {
    lines.push("", `[${timestamp(atMs)}] ${source === "mic" ? "Microphone" : "System audio"}`, text);
  }
  for (const source of ["mic", "system"] as const) {
    const text = untimed[source];
    if (text === undefined) continue;
    const label = source === "mic" ? "Microphone" : "System audio";
    lines.push("", `${label} transcript · Full recording`, text || "No speech detected.");
  }
  return lines.join("\n");
}
