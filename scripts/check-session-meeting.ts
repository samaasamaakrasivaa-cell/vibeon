import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { subscribe } from "../src/lib/live/bus";
import { meetingAvailable, readMeeting, transitionMeeting } from "../src/lib/live/meeting-server";
import { invalidateLessonSessions } from "../src/lib/live/lesson-session";
import { meetingVersion } from "../src/lib/live/session-meeting";

async function check() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1");
  assert.match(url.pathname, /^\/[a-z_]+test$/);
  assert.equal(url.search, "");
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert.equal(process.env.TELEGRAM_MOCK, "1");
  const suffix = randomUUID() + "@example.invalid";
  const teacher = await db.user.create({ data: {
    name: "Test", email: "teacher-" + suffix, role: "TEACHER", teacherProfile: { create: {} },
  } });
  const slotId = randomUUID();
  const unsub: (() => void)[] = [];
  try {
    const signals = [0, 0, 0];
    const startsAt = new Date(Date.now() + 420000);
    const group: { user: typeof teacher; lesson: import("@prisma/client").LessonInstance }[] = [];
    for (let i = 0; i < signals.length; i++) {
      const user = await db.user.create({ data: { name: "Test", role: "STUDENT", email: i + "-" + suffix } });
      const student = await db.student.create({ data: { name: "Test", userId: user.id, teacherId: teacher.id, status: "ACTIVE" } });
      const lesson = await db.lessonInstance.create({ data: {
        slotId, startsAt, teacherId: teacher.id, studentId: student.id, status: i === 2 ? "CANCELLED" : "PLANNED",
        live: { page: 4, hidden: ["stay"], privateField: i }, board: { pages: [[{ text: "Synthetic" }]] },
      } });
      group.push({ user, lesson });
      unsub.push(subscribe("practice:" + user.id, () => { signals[i]++; }));
    }
    const host = group[0].lesson;
    const overtime = {...host, status:"DONE", finishedAt:null, startsAt:new Date(Date.now() - (host.durationMin+5)*60000)};
    assert.equal(meetingAvailable(overtime),true);
    assert.equal(meetingAvailable({...overtime,finishedAt:new Date()}),false);
    assert.equal(meetingAvailable({...overtime,status:"CANCELLED"}),false);
    const initial = meetingVersion(readMeeting(host));
    assert.equal(await transitionMeeting(group[0].user, host, initial, "end"), null);
    assert.equal(await transitionMeeting({ ...teacher, id: randomUUID() }, host, initial, "end"), null);
    const results = await Promise.all([0, 1, 2].map(() => transitionMeeting(teacher, host, initial, "end")));
    assert.ok(results[0]?.endedAt);
    assert.deepEqual(results[0], results[1]);
    assert.deepEqual(signals, [1, 1, 0]);
    for (const { lesson } of group) {
      const current = await db.lessonInstance.findUniqueOrThrow({ where: { id: lesson.id } });
      const { lessonSession, ...live } = current.live as Record<string, unknown>;
      assert.equal(!!lessonSession, lesson.status === "PLANNED");
      assert.deepEqual({ ...current, live }, lesson);
    }
    const next = await transitionMeeting(teacher, host, initial, "next");
    assert.equal(next?.sequence, 1);
    assert.deepEqual(await transitionMeeting(teacher, host, initial, "next"), next);
    assert.equal(await transitionMeeting(teacher, host, initial, "end"), null);
    assert.ok(next);
    assert.ok((await transitionMeeting(teacher, host, next, "end"))?.endedAt);
    assert.deepEqual(signals, [3, 3, 0]);
    await db.$transaction(tx => invalidateLessonSessions(tx, group.map(g => g.lesson.id)));
    assert.equal(await transitionMeeting(teacher, host, initial, "end"), null);
    const moved = await db.lessonInstance.findUniqueOrThrow({ where: { id: host.id } });
    await db.lessonInstance.updateMany({ where: { slotId }, data: { status: "DONE" } });
    assert.equal(await transitionMeeting(teacher, host, readMeeting(moved), "end"), null);
    assert.deepEqual(signals, [3, 3, 0]);
    assert.equal(await db.notification.count({ where: { user: { email: { endsWith: suffix } } } }), 0);
  } finally {
    unsub.forEach(stop => stop());
    await db.lessonInstance.deleteMany({ where: { slotId, teacherId: teacher.id } });
    await db.user.deleteMany({ where: { email: { endsWith: suffix } } });
  }
}
check().then(() => console.log("Meeting isolation, concurrency and lifecycle passed"))
  .catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
