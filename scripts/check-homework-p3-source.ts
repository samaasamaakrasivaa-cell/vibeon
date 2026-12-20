import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkHour as hour } from "../src/lib/roadmap/homework-completion";
import { homeworkObservationKey } from "../src/lib/roadmap/homework-observation";
import { observedHomeworkReport } from "../src/lib/roadmap/homework-report-source";
import { confirmedShortSession, purgeHomeworkStudyHistory, readHomeworkStudyHistory, recordPlanHistory,
  recordShortHistory, recordShortOpening } from "../src/lib/study/homework-analytics";

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && /p3.*test/.test(url.pathname));
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
  process.env.HOMEWORK_P3_STUDY_HISTORY = "on";
  const tag = randomUUID();
  const teacher = await db.user.create({ data: { name: "Test", email: tag + "t@example.invalid", role: "TEACHER", teacherProfile: { create: {} } } });
  const foreign = await db.user.create({ data: { name: "Other", email: tag + "f@example.invalid", role: "TEACHER", teacherProfile: { create: {} } } });
  const user = await db.user.create({ data: { name: "Test", email: tag + "s@example.invalid", role: "STUDENT" } });
  try {
    const student = await db.student.create({ data: { teacherId: teacher.id, userId: user.id, name: "Test", status: "ACTIVE" } });
    const outside = await db.student.create({ data: { teacherId: foreign.id, name: "Other", status: "ACTIVE" } });
    const begin = Date.now() - 96 * hour;
    const at = (hours: number) => begin + hours * hour;
    const exercise = { id: "gap-01", generation: 0, priority: "required" as const, format: "gap", tracked: true, planVersion: 0 };
    const issued = { seriesId: "issue", version: 1, reason: "issued", issuedAt: at(1), dueAt: at(12), categoriesEnabled: true,
      observed: true, shortSessionActionsObserved: true, exercises: [exercise] };
    const fact = { seriesId: "issue", version: 1, exerciseId: exercise.id, generation: 0, attempt: 1, cycle: 1, at: at(5) };
    const exposureId = randomUUID();
    const checked = { ...fact, id: "1", action: "checked", shortSessionId: "short:" + exposureId };
    const completion = { ...fact, id: "2", action: "completed", filled: 2, skipped: 1 };
    const lesson = await db.lessonInstance.create({ data: { teacherId: teacher.id, studentId: student.id, status: "DONE",
      startsAt: new Date(begin) } });
    const closed = { lessonId: lesson.id, teacherId: teacher.id, studentId: student.id, editions: [issued], facts: [checked, completion] };
    await db.lessonInstance.update({ where: { id: lesson.id }, data: { live: { [homeworkObservationKey]: closed } } });
    await db.lessonInstance.create({ data: { teacherId: foreign.id, studentId: outside.id, status: "DONE",
      startsAt: new Date(begin), live: { [homeworkObservationKey]: closed } } });
    await db.lessonInstance.create({ data: { teacherId: teacher.id, studentId: student.id, status: "DONE",
      startsAt: new Date(begin), live: { [homeworkObservationKey]: { editions: closed.editions } } } });
    await db.lessonInstance.create({ data: { teacherId: teacher.id, studentId: student.id, status: "DONE",
      startsAt: new Date(begin), live: { [homeworkObservationKey]: { ...closed, facts: [] } } } });
    const target = { lessonId: lesson.id, batch: "issue", taskId: exercise.id,
      version: JSON.stringify([[exercise.id, exercise.generation, exercise.planVersion]]) };
    const period = { from: begin, to: at(96) };

    const plan = { studentId: student.id, target, savedAt: at(2), start: at(5), end: at(6),
      planId: "hwp_stable", version: 1, optIn: false };
    await db.$transaction(async tx => {
      await recordPlanHistory(tx, user.id, plan, "hwp_old", "scheduled", at(2));
      const moved = { ...plan, version: 2, savedAt: at(3), start: at(72), end: at(73) };
      await recordPlanHistory(tx, user.id, moved, "hwp_new", "scheduled", at(3));
      await recordPlanHistory(tx, user.id, moved, "hwp_new", "cancelled", at(60));
    });
    await Promise.all([0, 1].map(() => recordShortHistory(db, user.id, student.id, lesson.id,
      { minutes: 10, mode: "written" }, exposureId, target, at(5) - 60_000)));
    assert.equal(await confirmedShortSession(db, user.id, student.id, target, exposureId, at(5)), undefined);
    await recordShortOpening(db, user.id, student.id, target, exposureId, at(5) - 30_000);
    assert.equal(await confirmedShortSession(db, user.id, student.id, target, exposureId, at(5)), "short:" + exposureId);
    assert.equal(await confirmedShortSession(db, user.id, student.id, { ...target, version: "stale" }, exposureId, at(5)), undefined);
    assert.equal(await confirmedShortSession(db, user.id, student.id, target, exposureId, at(6)), undefined);
    await recordShortHistory(db, user.id, student.id, lesson.id,
      { minutes: 5, mode: "silent" }, randomUUID(), null, at(4));
    const report = await observedHomeworkReport(teacher.id, [student, outside], period, {});
    assert.equal(report?.completion?.timely, 1);
    assert.deepEqual(report?.completion?.progress, {
      total: 1, notStarted: 0, inProgress: 0, completed: 1, full: 0, withSkips: 1,
      unknownFullness: 0, returnOpportunities: 0, returned: 0,
    });
    assert.equal(report?.plans?.cancelled, 1);
    assert.equal(report?.plans?.inSlot, 0);
    const historical = await observedHomeworkReport(teacher.id, [student], { from: begin, to: at(48) }, {});
    assert.equal(historical?.plans?.inSlot, 0);
    assert.equal(historical?.plans?.cancelled, 0);
    assert.equal(report?.sessions?.shown, 2);
    assert.equal(report?.sessions?.productive, 1);
    assert.equal(report?.sessions?.completed48h, 1);
    assert.equal((await observedHomeworkReport(teacher.id, [outside], period, {}))?.completion, null);
    assert.equal((await observedHomeworkReport(foreign.id, [student], period, {}))?.completion, null);
    const now = at(96);
    const boundary = now - 90 * 24 * hour;
    const exactId = randomUUID();
    const expiredId = randomUUID();
    await recordShortHistory(db, user.id, student.id, lesson.id, { minutes: 5, mode: "silent" }, exactId, null, boundary);
    await recordShortHistory(db, user.id, student.id, lesson.id, { minutes: 5, mode: "silent" }, expiredId, null, boundary - 1);
    await db.$executeRaw`UPDATE "User" SET notify = jsonb_set(notify, '{homeworkPlanMetricsV1,history,broken}',
      '{"kind":"plan","at":"damaged","savedAt":123}'::jsonb) WHERE id = ${user.id}`;
    const beforeCleanup = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { notify: true } });
    const oldReport = readHomeworkStudyHistory(beforeCleanup.notify, student.id, boundary - hour, boundary + hour, now);
    assert.deepEqual(oldReport.map(entry => entry.id), ["short:" + exactId]);
    assert.equal(await purgeHomeworkStudyHistory(db, at(96)), 1);
    const updated = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { notify: true } });
    assert.equal(readHomeworkStudyHistory(updated.notify, student.id, begin, at(96)).length, 4);
    assert.equal(await purgeHomeworkStudyHistory(db, at(96)), 0);
    assert.equal(await purgeHomeworkStudyHistory(db, at(96) + 1), 1);
    console.log("P3 PostgreSQL · authorized snapshots, first check with blanks, session dedupe, cancelled version, separate teacher");
  } finally {
    await db.user.deleteMany({ where: { id: { in: [teacher.id, foreign.id, user.id] } } });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
