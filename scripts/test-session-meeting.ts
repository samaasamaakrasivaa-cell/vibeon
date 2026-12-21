import assert from "node:assert/strict";
import test from "node:test";
import { changeMeeting, meetingVersion, type SessionMeeting } from "../src/lib/live/session-meeting";

const initial: SessionMeeting = { startsAt:100, revision:null, sequence:0, startedAt:null, endedAt:null };

test("the first meeting can end without an explicit start and a retry is idempotent", () => {
  const end = changeMeeting(initial, meetingVersion(initial), "end", 150);
  assert.equal(end.status, "updated");
  if (end.status !== "updated") return;
  assert.equal(end.session.endedAt, 150);
  assert.deepEqual(changeMeeting(end.session, meetingVersion(initial), "end", 180), {
    status:"unchanged", session:end.session,
  });
  assert.equal(changeMeeting(end.session, meetingVersion(initial), "start", 180).status, "stale");
});

test("rescheduling back to the same time invalidates earlier commands", () => {
  const moved = { ...initial, revision:"new-occurrence" };
  assert.equal(changeMeeting(moved, meetingVersion(initial), "start", 80).status, "stale");
  assert.equal(changeMeeting(moved, meetingVersion(initial), "end", 150).status, "stale");
});

test("explicit restart creates a new meeting and old end commands lose authority", () => {
  const ended = { ...initial, endedAt:150 };
  assert.equal(changeMeeting(initial, meetingVersion(initial), "next", 125).status, "stale");
  const reopen = changeMeeting(ended, meetingVersion(initial), "next", 200);
  assert.equal(reopen.status, "updated");
  if (reopen.status !== "updated") return;
  assert.deepEqual(reopen.session, { ...initial, sequence:1, startedAt:200 });
  assert.equal(changeMeeting(reopen.session, meetingVersion(initial), "next", 250).status, "unchanged");
  assert.equal(changeMeeting(reopen.session, meetingVersion(initial), "end", 250).status, "stale");
  const end = changeMeeting(reopen.session, meetingVersion(reopen.session), "end", 300);
  assert.equal(end.status, "updated");
  if (end.status === "updated") assert.equal(end.session.endedAt, 300);
});
