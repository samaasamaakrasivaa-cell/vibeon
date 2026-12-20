import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkBatchKey, recordHomeworkIssue } from "../src/lib/class/homework-batches";
import { publicClassState } from "../src/lib/class/public-state";
import { loadHomeworkEvidence, recordHomeworkActions, syncHomeworkSeries } from "../src/lib/homework-evidence";
import { homeworkObservationKey, validateHomeworkEvidence } from "../src/lib/roadmap/homework-observation";
import { observedHomeworkReport } from "../src/lib/roadmap/homework-report-source";

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/p3_local_test");
  assert.equal(url.search, "");
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
  const teacher = await db.user.create({ data: { name: "Synthetic", email: randomUUID() + "@example.invalid",
    role: "TEACHER", teacherProfile: { create: {} } } });
  const teacherId = teacher.id;
  let accountId: string | undefined;
  const day = 86400000;
  const start = Date.parse("2026-11-02T12:00:00Z");
  const at = (days: number) => new Date(start + days * day);
  try {
    const student = await db.student.create({ data: { teacherId, name: "Test", status: "ACTIVE", level: "B1+", timezone: "UTC" } });
    const studentId = student.id;
    const course = await db.course.create({ data: { teacherId, title: "Course" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Unit" } });
    const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Lesson" } });
    const templateId = template.id;
    const task = await db.task.create({ data: { templateId, type: "gap", order: 1, section: "homework", title: "Gap", content: "Try [more]" } });
    const taskIds = [task.id];
    const read = async (id: string) => validateHomeworkEvidence(await loadHomeworkEvidence(db, teacher, [id])).issues;
    async function issue(days: number, mode: "fresh" | "legacy" | "inherited" = "fresh") {
      const time = at(days);
      const batches = recordHomeworkIssue([], [], taskIds, time, time.toISOString().slice(0, 10));
      return db.$transaction(async tx => {
        const lesson = await tx.lessonInstance.create({ data: { teacherId, studentId, templateId, startsAt: at(days - 1),
          status: "DONE", homework: { create: { taskIds, dueAt: at(days + 2) } }, live: { [homeworkBatchKey]: batches } } });
        if (mode === "inherited") await tx.answer.create({ data: { lessonInstanceId: lesson.id, studentId, taskId: task.id, payload: { value: "old" } } });
        await syncHomeworkSeries(tx, lesson.id, mode === "legacy" ? undefined : time);
        await syncHomeworkSeries(tx, lesson.id, time);
        if (mode === "fresh") await recordHomeworkActions(tx, lesson.id, [
          { exerciseId: task.id, action: "started", at: +at(days + 1) },
          { exerciseId: task.id, action: "completed", at: +at(days + 1), filled: 1, skipped: 0 },
        ]);
        return lesson.id;
      });
    }

    const other = await db.student.create({ data: { teacherId, name: "Other", status: "ACTIVE", level: "C1" } });
    // No trial, missed, scheduled, future, old or other learner's lessons in the count.
    await db.lessonInstance.createMany({ data: [
      { teacherId, studentId, startsAt: at(-29), status: "DONE" },
      { teacherId, studentId, startsAt: at(-3), status: "DONE", isTrial: true },
      { teacherId, studentId, startsAt: at(-2), status: "MISSED" },
      { teacherId, studentId, startsAt: at(-2), status: "PLANNED" },
      { teacherId, studentId, startsAt: at(45), status: "DONE" },
      { teacherId, studentId: other.id, startsAt: at(-2), status: "DONE" },
      { teacherId, studentId, startsAt: at(-4), status: "DONE" },
      { teacherId, studentId, startsAt: at(-5), status: "DONE" },
    ] });
    const first = await issue(0);
    const second = await issue(7);
    const [original] = await read(first);
    assert.equal((await read(first)).length, 1);
    assert.ok(original.observed && original.comparison);
    assert.deepEqual((await read(second))[0].comparison, original.comparison);
    assert.deepEqual(original.comparison, { level: "B1+", frequency: "done28d:1-4", calendar: "mon-fri", variant: "standard-v1" });
    assert.deepEqual((await loadHomeworkEvidence(db, teacher, [first], other.id)).issues, []);
    const window = (days: number) => ({ from: at(days).toISOString(), to: at(days + 7).toISOString(), variant: original.comparison!.variant });
    // Two synthetic windows in the same mode test matching, not an intervention effect.
    process.env.HOMEWORK_ANALYTICS_PILOT = JSON.stringify({ before: window(0), after: window(7) });
    const report = await observedHomeworkReport(teacherId, [student], { from: start, to: +at(14) }, {});
    assert.equal(report?.comparison?.before.timely, 1);
    assert.equal(report?.comparison?.after.timely, 1);
    assert.equal(report?.comparison?.uptake.opportunityMissing, 1);
    delete process.env.HOMEWORK_ANALYTICS_PILOT;
    for (const mode of ["legacy", "inherited"] as const) {
      const [row] = await read(await issue(14, mode));
      assert.equal(row.observed, false);
      assert.equal(row.comparison, undefined);
    }
    await db.student.update({ where: { id: studentId }, data: { level: "B2" } });
    await db.$transaction(async tx => {
      await tx.homework.update({ where: { lessonInstanceId: first }, data: { dueAt: at(17) } });
      await syncHomeworkSeries(tx, first);
    });
    const editions = await read(first);
    assert.equal(editions.length, 2);
    assert.deepEqual(editions[0], original);
    assert.deepEqual(editions[1].comparison, original.comparison);
    assert.deepEqual((await read(await issue(21)))[0].comparison, {
      level: "B2", frequency: "done28d:5-8", calendar: "mon-fri", variant: "standard-v1",
    });
    // Friday noon UTC is Saturday in this student's calendar.
    await db.student.update({ where: { id: studentId }, data: { timezone: "Pacific/Auckland" } });
    assert.equal((await read(await issue(25)))[0].comparison?.calendar, "sat-sun");
    await db.student.update({ where: { id: studentId }, data: { timezone: "Invalid/Zone" } });
    assert.equal((await read(await issue(26)))[0].comparison, undefined);
    await db.student.update({ where: { id: studentId }, data: { level: "private free text", timezone: "UTC" } });
    const unknown = await issue(27);
    assert.equal((await read(unknown))[0].comparison, undefined);
    await db.student.update({ where: { id: studentId }, data: { level: "C1" } });
    await db.$transaction(async tx => {
      await tx.homework.update({ where: { lessonInstanceId: unknown }, data: { dueAt: at(34) } });
      await syncHomeworkSeries(tx, unknown);
    });
    assert.deepEqual((await read(unknown)).map(row => row.comparison), [undefined, undefined]);
    // The linked account drives the student's calendar even when the teacher's profile differs.
    const account = await db.user.create({ data: { name: "Learner", email: randomUUID() + "@example.invalid",
      role: "STUDENT", timezone: "Pacific/Auckland" } });
    accountId = account.id;
    await db.student.update({ where: { id: studentId }, data: { userId: account.id, timezone: "UTC" } });
    const linked = await issue(32); // Friday at 12:00 UTC, Saturday in Auckland.
    const [weekend] = await read(linked);
    assert.equal(weekend.comparison?.calendar, "sat-sun");
    await db.user.update({ where: { id: account.id }, data: { timezone: "UTC" } });
    await db.student.update({ where: { id: studentId }, data: { timezone: "Pacific/Auckland" } });
    assert.equal((await read(await issue(39)))[0].comparison?.calendar, "mon-fri");
    await db.$transaction(async tx => {
      await tx.homework.update({ where: { lessonInstanceId: linked }, data: { dueAt: at(42) } });
      await syncHomeworkSeries(tx, linked);
    });
    assert.deepEqual((await read(linked)).map(row => row.comparison), [weekend.comparison, weekend.comparison]);
    await db.user.update({ where: { id: account.id }, data: { timezone: "Invalid/Zone" } });
    const [invalidZone] = await read(await issue(46));
    assert.ok(invalidZone.observed);
    assert.equal(invalidZone.comparison, undefined);
    await db.student.update({ where: { id: studentId }, data: { userId: null } });
    assert.equal((await read(await issue(53)))[0].comparison?.calendar, "sat-sun");
    assert.equal((await read(linked))[0].comparison?.calendar, "sat-sun");
    const raw = await db.lessonInstance.findUniqueOrThrow({ where: { id: first }, select: { live: true } });
    assert.ok(!(homeworkObservationKey in publicClassState(raw.live)));
    console.log("Homework comparison: fresh, retry, two report windows, no inferred use, legacy, inherited, changed profile and deadline, privacy OK");
  } finally {
    await db.user.delete({ where: { id: teacherId } });
    if (accountId) await db.user.delete({ where: { id: accountId } });
  }
}
main().finally(() => db.$disconnect());
