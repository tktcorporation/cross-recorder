import { formatMeetingMinutes } from "@shared/meetingMinutes.js";
import { readPartialTranscript } from "@shared/transcriptGaps.js";
import { transcriptTexts } from "@shared/transcripts.js";
import type { LibraryRecording } from "../../stores/recordingStore.js";

const dayFormat = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const timeFormat = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });
const categories = ["Dictations", "Meetings", "Recordings"] as const;
type Category = (typeof categories)[number];
export type LibraryFilter = "All" | Category;

export function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
}

function firstLine(text: string) {
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "Bookmark") continue;
    if (/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(line)) return line.trim();
  }
}

export function libraryEntry(recording: LibraryRecording, sessionText?: string) {
  const date = new Date(recording.createdAt);
  const valid = Number.isFinite(date.getTime());
  const day = valid ? dayFormat.format(date) : "Unknown date";
  const calendarDate = valid
    ? [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-")
    : "";
  const time = valid ? timeFormat.format(date) : "—";
  const { meeting } = recording;
  // Persist the wording actually delivered; do not regenerate from the current dictionary.
  const delivered = sessionText ?? recording.formattedDictation;
  const formatted = !meeting && delivered?.trim() ? delivered : undefined;
  const kind: Category = meeting ? "Meetings" : formatted ? "Dictations" : "Recordings";
  const notes = meeting?.notes.map((note) => note.text) ?? [];
  const byTrack = transcriptTexts(recording);
  // A legacy recording may have a transcript without any track metadata.
  const legacy = recording.transcription?.status === "done" ? recording.transcription.text : undefined;
  if (byTrack.mic === undefined && byTrack.system === undefined && legacy !== undefined) {
    byTrack.mic = legacy;
  }
  const repair = !meeting && recording.meetingRepairs?.mic;
  const reading = repair && byTrack.mic
    ? readPartialTranscript(byTrack.mic, recording.transcriptSegments?.mic, repair.plan, repair.language)
    : undefined;
  if (reading) byTrack.mic = reading.text;
  const { mic, system } = byTrack;
  const transcripts = [mic, system].filter((text): text is string => Boolean(text?.trim()));
  if (!transcripts.length && legacy?.trim()) transcripts.push(legacy);
  const content = [...notes, ...transcripts];
  const retry = formatted && recording.micRetranscribed && mic?.trim() ? mic : undefined;
  const line = (retry ?? formatted)?.trim().split(/\r?\n/, 1)[0]?.trim() || content.map(firstLine).find(Boolean);
  const title = line
    ? line.length > 100
      ? line.slice(0, 100).replace(/[\uD800-\uDBFF]$/, "") + "…"
      : line
    : [meeting ? "Meeting" : "Recording", valid && day].filter(Boolean).join(" · ");

  const single = transcripts[0];
  const primary = retry ?? formatted;
  const copy = primary
    ? () => primary
    : meeting
    ? () => formatMeetingMinutes(recording)
    : transcripts.length === 2
    ? () => `Microphone\n${mic}\n\nSystem audio\n${system}`
    : single
    ? () => single
    : undefined;

  return {
    recording,
    kind,
    formatted,
    retry,
    byTrack,
    unrecognized: reading?.ranges,
    transcripts,
    title,
    time,
    day,
    copy,
    search: normalize([title, day, calendarDate, time, recording.fileName, formatted, ...content].join("\n")),
    timestamp: valid ? date.getTime() : -Infinity,
  };
}

export type LibraryEntry = ReturnType<typeof libraryEntry>;

export function libraryFilters(entries: LibraryEntry[]): LibraryFilter[] {
  const present = new Set(entries.map((entry) => entry.kind));
  return present.size > 1 ? ["All", ...categories.filter((kind) => present.has(kind))] : ["All"];
}

export function groupEntries(
  entries: LibraryEntry[],
  filter: LibraryFilter,
  query: string,
  today = new Date(),
) {
  const groups = new Map<string, LibraryEntry[]>();
  const terms = normalize(query).split(" ");
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const current = dayFormat.format(today);
  const previous = dayFormat.format(yesterday);
  for (const entry of entries) {
    if (filter !== "All" && filter !== entry.kind) continue;
    const label =
      entry.day === current ? "Today" : entry.day === previous ? "Yesterday" : entry.day;
    if (!terms.every((term) => entry.search.includes(term) || term === label.toLowerCase())) continue;
    const group = groups.get(label);
    if (group) group.push(entry);
    else groups.set(label, [entry]);
  }
  return groups;
}
