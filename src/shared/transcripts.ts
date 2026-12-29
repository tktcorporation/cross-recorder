import type { RecordingMetadata, TrackKind } from "./types.js";

/** Include the last successful transcript from libraries saved before per-track storage. */
export function transcriptTexts(recording: RecordingMetadata): Partial<Record<TrackKind, string>> {
  const texts = { ...recording.transcripts };
  const latest = recording.transcription;
  if (latest?.status === "done" && latest.text !== undefined) {
    // Older clients selected the microphone first, then the first available track.
    const track = latest.trackKind ??
      recording.tracks?.find((item) => item.trackKind === "mic")?.trackKind ??
      recording.tracks?.[0]?.trackKind;
    if (track) texts[track] = latest.text;
  }
  return texts;
}

/** A partial dictation may have no repair plan, or may have lost audio before recognition. */
export function hasPartialMic(recording: RecordingMetadata, pendingIncomplete?: boolean) {
  if (recording.meeting) return false;
  if (recording.incompleteAudio && recording.tracks?.length === 1 &&
      recording.tracks[0]?.trackKind === "mic" && transcriptTexts(recording).mic?.trim()) return true;
  return pendingIncomplete ?? (recording.transcription?.incomplete === true || Boolean(recording.meetingRepairs?.mic));
}
