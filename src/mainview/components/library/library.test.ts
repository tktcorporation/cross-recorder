import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { searchDetails } from "./search.js";
import { RecordingCard } from "./RecordingCard.js";
import type { RecordingMetadata } from "@shared/types.js";
import { groupEntries, libraryEntry, libraryFilters } from "./library.js";

vi.mock("../../rpc.js", () => ({ rpc: { request: {} } }));

const recording: RecordingMetadata = {
  id: "one",
  createdAt: "2026-03-01T00:15:00",
  durationMs: 1000,
  fileName: "2026-03-01-00-15-00",
  filePath: "/private/one",
  fileSizeBytes: 42,
  tracks: [],
  config: {
    sampleRate: 48000,
    channels: 1,
    bitDepth: 16,
    micEnabled: true,
    systemAudioEnabled: false,
    micDeviceId: null,
  },
};
it("shows an interruption even after saving only the audio and reopening Library", () => {
  const audio: RecordingMetadata = {
    ...recording,
    incompleteAudio: true,
    tracks: [{ trackKind: "mic", channels: 1, fileName: "mic.wav", filePath: "/private/mic.wav", fileSizeBytes: 42 }],
  };
  for (const isExpanded of [false, true]) {
    const html = renderToStaticMarkup(createElement(RecordingCard, {
      entry: libraryEntry(audio), query: "", isExpanded, onToggleExpand: vi.fn(),
    }));
    expect(html).toContain("Incomplete audio");
    expect(html).not.toContain("Partial transcript");
  }
});

const meeting = {
  startedAtMs: 0,
  notes: [
    { atMs: 100, text: "Bookmark" },
    { atMs: 200, text: "  …\n  Launch schedule  \nFollow up" },
  ],
};

it.each([
  ["Meeting", "Copy minutes", libraryEntry({ ...recording, meeting })],
  ["Dictation", "Copy formatted", libraryEntry(recording, "Delivered")],
  ["Recording", "Copy transcript", libraryEntry({ ...recording, transcripts: { mic: "Speech" } })],
  [
    "Dictation", "Copy latest transcript",
    libraryEntry({ ...recording, micRetranscribed: true, transcripts: { mic: "Retry" } }, "Delivered"),
  ],
] as const)("labels the collapsed %s row and its single %s icon", (kind, label, entry) => {
  const html = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: false, onToggleExpand: vi.fn(),
  }));
  expect(html).toContain(`title="${kind}"`);
  expect(html).toContain(`class="sr-only">${kind}</span>`);
  expect(html).toContain(`aria-label="${label}"`);
  expect(html).toContain(`title="${label}"`);
  expect(html).not.toContain(`>${label}<`);
  expect(html).toContain('role="status"');
  expect(html.match(/<button /g)).toHaveLength(2);
});

it("uses typed notes before transcripts and keeps bookmarks in minutes", () => {
  const row = libraryEntry({ ...recording, meeting, transcripts: { mic: "Hello" } });
  expect(row.title).toBe("Launch schedule");
  expect(row.copy?.()).toContain("Bookmark");
  expect(row.copy?.()).toContain("Hello");
});

it("skips bookmark-only titles, then falls back to the local date", () => {
  const item = { ...recording, meeting: { ...meeting, notes: meeting.notes.slice(0, 1) } };
  expect(libraryEntry({ ...item, transcripts: { system: "Launch" } }).title).toBe("Launch");
  expect(libraryEntry(item).title).toBe("Meeting · Mar 1, 2026");
  expect(libraryEntry(recording).title).toBe("Recording · Mar 1, 2026");
  expect(libraryEntry(recording).copy).toBeUndefined();
});

it("searches normalized notes and both transcripts locally, including legacy text", () => {
  const row = libraryEntry({
    ...recording,
    meeting,
    transcription: { status: "done", trackKind: "system", text: "Ｔｅｓｔ" },
    transcripts: { mic: "見積もり" },
  });
  expect(groupEntries([row], "Meetings", "test 見積もり follow").size).toBe(1);
  expect(groupEntries([row], "Recordings", "launch").size).toBe(0);
  expect(groupEntries([row], "All", "private").size).toBe(0);
  expect(groupEntries([libraryEntry(recording)], "Recordings", "Recording").size).toBe(1);
  const legacy = libraryEntry({ ...recording, transcription: { status: "done", text: "Old" } });
  expect(legacy.copy?.()).toBe("Old");
});

it("keeps the legacy title and copy when the saved tracks contain only whitespace", () => {
  const row = libraryEntry({
    ...recording, tracks: [], transcripts: { mic: "", system: "  " },
    transcription: { status: "done", text: "Older voice" },
  });
  expect(row.title).toBe("Older voice");
  expect(row.copy?.()).toBe("Older voice");
  expect(groupEntries([row], "All", "older").size).toBe(1);
});

it("keeps sources separate when copying after a failed retry", () => {
  const row = libraryEntry({
    ...recording,
    transcripts: { mic: "Question", system: "Reply" },
    transcription: { status: "error" },
  });
  expect(row.copy?.()).toBe("Microphone\nQuestion\n\nSystem audio\nReply");
});

it("does not turn a silent system track into an empty microphone transcript", () => {
  const row = libraryEntry({
    ...recording, transcription: { status: "done", trackKind: "system", text: "" },
  });
  expect(row.byTrack).toEqual({ system: "" });
  expect(row.copy).toBeUndefined();
});

it("groups by calendar day across month boundaries and handles invalid dates", () => {
  const rows = [recording.createdAt, "2026-02-28T23:59:00", "2026-02-25T22:00:00", "bad"].map(
    (createdAt) => libraryEntry({ ...recording, createdAt }),
  );
  const grouped = groupEntries(rows, "All", "", new Date(recording.createdAt));
  expect([...grouped.keys()]).toEqual(["Today", "Yesterday", "Feb 25, 2026", "Unknown date"]);
});

it("prefers exact formatted dictation while retaining original speech for search", () => {
  const raw = "えっと、ぎっとはぶ で確認";
  const formatted = "GitHubで確認。\n次の予定は１４時。";
  const source = { ...recording, transcripts: { mic: raw } };
  const row = libraryEntry(source, formatted);
  expect(row.title).toBe("GitHubで確認。");
  expect(row.copy?.()).toBe(formatted);
  expect(row.transcripts).toEqual([raw]);
  expect(groupEntries([row], "Dictations", "ぎっとはぶ 14時").size).toBe(1);
  expect(groupEntries([row], "Recordings", "").size).toBe(0);
  expect(libraryEntry(source).copy?.()).toBe(raw);
  expect(libraryEntry(source).kind).toBe("Recordings");
});

it("offers only distinct types, excluding meetings and blanks from dictation", () => {
  const rows = [
    libraryEntry(recording, "   "),
    libraryEntry({ ...recording, meeting }, "ignored"),
    libraryEntry(recording, "Bookmark"),
  ];
  expect(libraryFilters(rows)).toEqual(["All", "Dictations", "Meetings", "Recordings"]);
  expect(libraryFilters(rows.slice(2))).toEqual(["All"]);
  expect(rows[1]?.copy?.()).toContain("Launch schedule");
  expect(rows[2]?.title).toBe("Bookmark");
  expect(rows[2]?.copy?.()).toBe("Bookmark");
  expect(groupEntries(rows, "Dictations", "ignored").size).toBe(0);
});

it.each(["Updated speech", ""])("separates delivered text from a new transcript of %j", (text) => {
  const entry = libraryEntry({
    ...recording,
    transcripts: { mic: "Earlier speech" },
    transcription: { status: "done", trackKind: "mic", text },
  }, "Delivered wording");
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  expect(entry.copy?.()).toBe("Delivered wording");
  expect(entry.search).not.toContain("earlier speech");
  expect(card).toContain('title="Copy"');
  expect(card).toContain("Latest transcript");
  expect(card).not.toContain("Copy original");
  expect(card).toContain(text || "No speech detected.");
  expect(card.includes("Copy latest transcript")).toBe(Boolean(text));
});

it.each([
  { transcripts: { mic: "Delivered" } },
  { transcription: { status: "done" as const, text: "Delivered" } },
])("offers one copy action when the displayed transcript matches the dictation", (source) => {
  const entry = libraryEntry({ ...recording, ...source }, "Delivered");
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  expect(card).toContain('title="Copy"');
  expect(card).toContain("Latest transcript");
  expect(card).not.toContain("Copy latest transcript");
  expect(card).not.toContain("Formatted text");
});

it.each([true, false])("labels distinct formatted text according to persistence (%s)", (saved) => {
  const entry = libraryEntry({
    ...recording, transcripts: { mic: "Delivered " },
    formattedDictation: saved ? "Delivered" : undefined,
  }, saved ? undefined : "Delivered");
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  expect(card).not.toContain("Formatted text");
  expect(card.includes("This session only")).toBe(!saved);
  expect(card).toContain('title="Copy"');
  expect(card).toContain('title="Copy latest transcript"');
});

it("keeps the formatted text and copy action without a playable transcript", () => {
  const entry = libraryEntry({ ...recording, audioStorage: "expired" }, "Delivered");
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  expect(card).toContain("This session only");
  expect(card).toContain('title="Copy"');
  expect(card).not.toContain("Copy latest transcript");
});

it("puts the latest microphone retry first and retains the original formatted result", () => {
  const mic = "東京駅から図書館へ。最後は青い空です。";
  const formatted = "最後は青い空でした。";
  const entry = libraryEntry({
    ...recording, micRetranscribed: true, transcripts: { mic, system: "Speaker" },
  }, formatted);
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  expect(entry.kind).toBe("Dictations");
  expect(entry.title).toBe(mic);
  expect(entry.copy?.()).toBe(mic);
  expect(entry.search).toContain(formatted);
  expect(searchDetails(entry, "青い空").transcript).toBe(mic);
  expect(searchDetails(entry, "でした").formatted).toBe(formatted);
  expect(card.indexOf("Latest transcript")).toBeLessThan(card.indexOf(formatted));
  expect(card).toContain("Copy formatted");
  expect(card).toContain("<details");
  expect(card.match(/title="Copy"/g)).toHaveLength(1);
  expect(card).toContain("System audio transcript");
});

it("combines local calendar dates and relative days with words across midnight", () => {
  const today = new Date(2026, 2, 1, 0, 30);
  const entries = [today, new Date(2026, 1, 28, 23, 59)].map((date, index) =>
    libraryEntry({ ...recording, id: String(index), createdAt: date.toISOString(), transcripts: { mic: "議題" } }),
  );
  expect([...groupEntries(entries, "All", "today 議題", today).keys()]).toEqual(["Today"]);
  expect([...groupEntries(entries, "All", "議題 yesterday", today).keys()]).toEqual(["Yesterday"]);
  expect([...groupEntries(entries, "All", "2026-02-28 議題", today).keys()]).toEqual(["Yesterday"]);
});

it.each(["mic", "system"] as const)("offers local dictionary corrections only for microphone transcripts (%s)", (source) => {
  const item = {
    ...recording,
    tracks: [{ trackKind: source, channels: 1, filePath: "/sample.wav", fileSizeBytes: 42, fileName: "sample.wav" }],
    transcripts: { [source]: "ぎっとはぶで共有" },
  };
  for (const formatted of source === "mic" ? [undefined, "GitHubで共有"] : [undefined]) {
    const entry = libraryEntry(item, formatted);
    const html = renderToStaticMarkup(createElement(RecordingCard, {
      entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
    }));
    expect(html).toContain("ぎっとはぶで共有");
    expect(html.includes("Select a phrase")).toBe(source === "mic");
    expect(html.includes("<textarea")).toBe(source === "mic");
  }
});


it("names expanded recording actions and keeps file details in the folder tooltip", () => {
  const entry = libraryEntry({ ...recording, fileSizeBytes: 1024 });
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  expect(card).toContain('aria-label="Play"');
  expect(card).toContain('aria-label="More actions"');
  const [main, overflow] = card.split('hidden="" role="group" aria-label="More recording actions"');
  expect(main).toContain('aria-expanded="false"');
  expect(main).toContain('aria-controls=');
  expect(overflow).toBeDefined();
  // A desktop download is available even before the player finishes loading.
  expect(card).toContain("Loading audio");
  expect(overflow?.split("</button>")[0]).not.toMatch(/ disabled=/);
  for (const label of ["Download MP3", "Open recording folder", "Delete recording"]) {
    expect(main).not.toContain(label);
    expect(overflow).toContain(label);
  }
  expect(card).not.toContain("WAV");
  expect(card).toContain(`title="Open recording folder · ${recording.fileName} · 1.0 KB"`);
  expect(card).not.toContain(`>${recording.fileName}`);
});

it("keeps expired meetings and formatted dictation searchable and copyable", () => {
  const row: RecordingMetadata = { ...recording,
    audioStorage: "expired", fileSizeBytes: 0,
    meeting: { startedAtMs: Date.parse("2026-12-20T05:00:00Z"), notes: [{ atMs: 42, text: "Synthetic kept note" }] },
    transcripts: { mic: "Synthetic transcript remains" },
  };
  const entry = libraryEntry(row);
  expect(entry.kind).toBe("Meetings");
  expect(entry.search).toContain("synthetic transcript remains");
  expect(entry.search).toContain("synthetic kept note");
  expect(entry.copy?.()).toContain("Synthetic transcript remains");
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  expect(card.match(/Audio expired/g)).toHaveLength(1);
  expect(card).toContain("Transcripts and notes are still available.");
  expect(card).not.toContain("Download MP3");
  expect(card).toContain("Open recording folder");
  const dictation = libraryEntry({ ...recording, audioStorage: "expired", formattedDictation: "Exact formatted text." });
  expect(dictation.formatted).toBe("Exact formatted text.");
  expect(dictation.copy?.()).toContain("Exact formatted text.");
});

it.each([false, true])("retains full multiline dictation without a visible title duplicate (retry %s)", (retry) => {
  const text = "明日の朝、確認します。\n" + "長いメモ".repeat(40);
  const entry = libraryEntry({
    ...recording,
    formattedDictation: retry ? "Earlier" : text,
    transcripts: { mic: retry ? text : "Original" },
    micRetranscribed: retry ? true : undefined,
  });
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  expect(card).toContain(`class="sr-only" title="${entry.title}"`);
  expect(card).toContain(text);
  expect(card.match(/title="Copy"/g)).toHaveLength(1);
  expect(card.indexOf(text)).toBeLessThan(card.indexOf('title="Copy"'));
  expect(card).not.toContain('aria-label="Playback"');
  expect(card).not.toContain('Back 5 seconds');
  expect(card).not.toContain('Forward 5 seconds');
  expect(card).not.toContain('role="slider"');
  expect(card).toContain('aria-label="Play"');
  expect(entry.copy?.()).toBe(text);
});

it.each([0, 5000])("keeps a meeting start jump only for a mid-recording switch at %d ms", (startedAtMs) => {
  const entry = libraryEntry({ ...recording, meeting: { ...meeting, startedAtMs } });
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  expect(card.includes("Meeting mode from")).toBe(startedAtMs > 0);
  expect(card.includes('aria-label="Jump to 0:05"')).toBe(startedAtMs > 0);
  expect(card).toContain("Copy minutes");
});

it.each([
  [{}, "all", "Transcribe"],
  [{ mic: "Hello" }, "system", "Transcribe"],
  [{ system: "Hello" }, "mic", "Transcribe"],
  [{ mic: "Hello", system: "Reply" }, "all", "Transcribe again"],
] as const)("selects the appropriate transcription scope for %j", (transcripts, source, action) => {
  const tracks = (["mic", "system"] as const).map((trackKind) => ({
    trackKind, channels: 1, filePath: "/sample.wav", fileSizeBytes: 42, fileName: "sample.wav",
  }));
  const entry = libraryEntry({ ...recording, meeting, tracks, transcripts });
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  expect(card).toContain(`value="${source}" selected=""`);
  expect(card.includes("Both sources")).toBe(source === "all");
  expect(card).toContain(`>${action}<`);
  expect(card).toContain("Microphone");
  expect(card).toContain("System audio");
});

it("keeps dictation copy and retry together ahead of the secondary transcript", () => {
  const entry = libraryEntry({
    ...recording,
    tracks: [{ trackKind: "mic", channels: 1, filePath: "/sample.wav", fileSizeBytes: 42, fileName: "sample.wav" }],
    formattedDictation: "Rehearsal at noon.",
    transcripts: { mic: "Rehearsal at twelve" },
  });
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "twelve", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  expect(card).toContain('title="Copy"');
  expect(card).toContain("Transcribe again");
  expect(card.indexOf('title="Copy"')).toBeLessThan(card.indexOf("Transcribe again"));
  expect(card.indexOf("Transcribe again")).toBeLessThan(card.indexOf("<details"));
  expect(card).toContain('<details open=""');
  expect(card).toContain("Rehearsal at twelve");
  expect(card).not.toContain("Both sources");
});

it("puts notes and both transcripts before meeting playback and copy actions", () => {
  const entry = libraryEntry({ ...recording, meeting, transcripts: { mic: "Question", system: "Reply" } });
  const card = renderToStaticMarkup(createElement(RecordingCard, {
    entry, query: "", isExpanded: true, onToggleExpand: vi.fn(),
  }));
  const playback = card.indexOf('aria-label="Playback"');
  expect(playback).toBeGreaterThan(0);
  for (const field of ["Bookmark", "Question", "Reply", "Copy mic transcript", "Copy system transcript"]) {
    expect(card).toContain(field);
    expect(card.indexOf(field)).toBeLessThan(playback);
  }
  expect(card.indexOf("Copy minutes")).toBeGreaterThan(playback);
  expect(card).toContain('aria-label="Forward 5 seconds"');
});

it("reads, searches and copies one partial mic transcript while leaving raw speech and other sources intact", () => {
  const mark = "[00:02–00:11 未認識]";
  const before = "東京駅から";
  const after = "図書館へ。";
  const raw = before + mark + after;
  const joined = before + "\n" + after;
  const item: RecordingMetadata = {
    ...recording, durationMs: 15_000,
    transcripts: { mic: raw }, transcription: { status: "done", trackKind: "mic", text: raw, incomplete: true },
    transcriptSegments: { mic: [
      { atMs: 0, text: before }, { atMs: 2000, text: mark }, { atMs: 11000, text: after },
    ] },
    meetingRepairs: { mic: {
      language: "ja", source: { dev: 1, ino: 2, size: 30044, mtimeMs: 0, ctimeMs: 0 },
      plan: { rate: 1000, channels: 1, frames: 15000, gaps: [
        { startFrame: 2000, endFrame: 11000, textOffset: before.length, segmentIndex: 1 },
      ] },
    } },
  };
  const entry = libraryEntry(item);
  expect(entry.copy?.()).toBe(joined);
  expect(entry.title).toBe(before);
  expect(groupEntries([entry], "All", "駅から 図書").size).toBe(1);
  expect(groupEntries([entry], "All", "駅から図書").size).toBe(0);
  expect(groupEntries([entry], "All", "未認識").size).toBe(0);
  expect(searchDetails(entry, "駅から 図書").transcript).toBe(joined);
  for (const isExpanded of [false, true]) {
    const render = (partialNoticeShown: boolean) => renderToStaticMarkup(createElement(RecordingCard, {
      entry, query: "", isExpanded, onToggleExpand: vi.fn(), partialNoticeShown,
    }));
    const html = render(false);
    expect(html).toContain(isExpanded ? joined : before);
    expect(html).not.toContain(mark);
    expect(html.match(/Partial transcript/g)).toHaveLength(1);
    expect(html.includes("Gap 00:02–00:11")).toBe(isExpanded);
    const withNotice = render(true);
    expect(withNotice).not.toContain("Partial transcript");
    expect(withNotice.includes("Gap 00:02–00:11")).toBe(isExpanded);
  }
  expect(item.transcripts?.mic).toBe(raw);
  expect(item.transcription?.text).toBe(raw);
  expect(libraryEntry({ ...item, transcripts: { mic: raw, system: mark } }).copy?.())
    .toBe(`Microphone\n${joined}\n\nSystem audio\n${mark}`);
  expect(libraryEntry({ ...item, meeting }).copy?.()).toContain(mark);
  expect(libraryEntry({ ...item, transcriptSegments: undefined }).copy?.()).toBe(raw);
  expect(libraryEntry({ ...item, meetingRepairs: undefined }).copy?.()).toBe(raw);
});
