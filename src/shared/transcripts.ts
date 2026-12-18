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
