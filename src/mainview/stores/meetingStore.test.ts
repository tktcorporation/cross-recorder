import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useMeetingStore } from "./meetingStore.js";
import { useRecordingStore } from "./recordingStore.js";

const meeting = useMeetingStore.getState;
const recorder = useRecordingStore.getState;
const at = (ms: number) => recorder().updateStatus(ms, 0);

describe("meeting note timestamps", () => {
  beforeEach(() => {
    recorder().setSessionState({ type: "recording", sessionId: "clip", activeTracks: ["mic"], startTime: 0 });
    meeting().continueRecordingAsMeeting();
  });
  afterEach(() => {
    meeting().clearMeetingAndRestoreVoice();
    recorder().reset();
  });

  it("uses first non-whitespace input and keeps bookmarks in time order", () => {
    at(100);
    meeting().setDraft("  ");
    at(1250.9);
    meeting().setDraft("  決");
    at(3000);
    meeting().mark();
    at(4000);
    meeting().mark();
    at(8000);
    meeting().setDraft("  決定事項 ");
    meeting().addNote(meeting().draft);
    expect(meeting().meeting?.notes).toEqual([
      { atMs: 1250, text: "決定事項" },
      { atMs: 3000, text: "Bookmark" },
      { atMs: 4000, text: "Bookmark" },
    ]);
    expect(meeting()).toMatchObject({ draft: "", draftAtMs: null });
  });

  it("clears the anchor on whitespace, then snapshots without mutating the draft", () => {
    at(100);
    meeting().setDraft("discard");
    at(3000);
    meeting().setDraft("　");
    expect(meeting().draftAtMs).toBeNull();
    at(4000);
    meeting().setDraft(" keep ");
    at(6000);
    meeting().mark();
    at(12000);
    recorder().setSessionState({ type: "stopping", sessionId: "clip" });
    const snapshot = meeting().snapshot();
    expect(snapshot?.notes).toEqual([
      { atMs: 4000, text: "keep" },
      { atMs: 6000, text: "Bookmark" },
    ]);
    expect(meeting().snapshot()).toEqual(snapshot);
    expect(meeting()).toMatchObject({ draft: " keep ", draftAtMs: 4000 });
    expect(meeting().meeting?.notes).toHaveLength(1);
  });

  it("keeps equal timestamps in insertion order and preserves a zero anchor", () => {
    meeting().addNote("first");
    meeting().setDraft("last");
    meeting().mark();
    meeting().mark();
    at(3000);
    meeting().addNote(meeting().draft);
    expect(meeting().meeting?.notes).toEqual([
      { atMs: 0, text: "first" },
      { atMs: 0, text: "Bookmark" },
      { atMs: 0, text: "Bookmark" },
      { atMs: 0, text: "last" },
    ]);
  });
});

it("dismisses only the selected recovery snapshot when two meetings have identical notes", () => {
  const first = { startedAtMs: 0, notes: [{ atMs: 200, text: "Bookmark" }] };
  const second = structuredClone(first);
  meeting().keepUnsavedMeeting(first);
  meeting().keepUnsavedMeeting(second);
  meeting().dismissUnsavedMeeting(first);
  expect(meeting().unsavedMeetings).toHaveLength(1);
  expect(meeting().unsavedMeetings[0]).toBe(second);
  meeting().dismissUnsavedMeeting(second);
});
