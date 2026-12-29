// No database, browser, external requests or real identities.
import assert from "node:assert/strict";
import { join, leave, confirmed, activeElsewhere, confirmStream } from "../src/lib/live/bus";
import { announce, invitationId, receipt } from "../src/lib/live/delivery";
import { roomReport } from "../src/components/class/roomReport";
import { expiredRoomCommand } from "../src/lib/class/room-recovery";

const original = Date.now;
let now = original();
Date.now = () => now;
try {
  const a = "class:test",
    actor = "alice";
  join(a, actor, "trace1");
  assert.deepEqual(confirmed(a), []);
  assert.equal(confirmStream("class:other", actor, "trace1"), false);
  assert.equal(confirmStream(a, "bob", "trace1"), false);
  assert.equal(confirmStream(a, actor, "trace1"), true);
  assert.equal(activeElsewhere("test", actor), false);
  assert.equal(activeElsewhere("older", actor), true);
  assert.deepEqual(confirmed(a), [actor]);
  join(a, actor, "trace2");
  confirmStream(a, actor, "trace2");
  leave(a, actor, "trace1");
  assert.equal(confirmStream(a, actor, "trace1"), false);
  assert.deepEqual(confirmed(a), [actor]);
  now += 14_001;
  assert.deepEqual(confirmed(a), []);
  leave(a, actor, "trace2");
  const report = roomReport();
  report.bind("012345678abc");
  assert.ok(report.trace());
  now += 27_001;
  assert.equal(report.trace(), "");
  report.hearing();
  assert.ok(report.trace());
  report.drop();
  assert.equal(report.trace(), "");
  const lesson = {
    id: "host",
    teacherId: "test",
    student: { userId: actor, teacherId: "test" },
    startsAt: new Date(now),
    durationMin: 60,
    status: "PLANNED",
  };
  const acc = {
    role: "teacher",
    host: lesson,
    slot: [lesson, { ...lesson, id: "foreign", student: { userId: "bob", teacherId: "other" } }],
  } as unknown as Parameters<typeof announce>[0];
  assert.equal(announce(acc, now, "exercise")?.total, 1);
  assert.equal(invitationId("bob"), undefined);
  const first = invitationId(actor);
  assert.ok(first);
  now++;
  announce(acc, now, "exercise");
  assert.notEqual(invitationId(actor), first);
  assert.equal(receipt("host")?.delivered, 0);
  now += 60_001;
  assert.equal(invitationId(actor), undefined);
  assert.equal(receipt("host"), undefined);
  assert.equal(expiredRoomCommand(now - 60_001, now), true);
  lesson.status = "DONE";
  assert.equal(announce(acc, now, "exercise"), undefined);
  lesson.status = "PLANNED";
  now += 90 * 60_000;
  assert.equal(announce(acc, now, "exercise"), undefined);
  console.log("Room membership, expiry, multiple sockets, scope, supersession and stale session PASS");
} finally {
  Date.now = original;
}
