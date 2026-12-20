import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkFor } from "../src/lib/homework";
import { addDaysIso, isoDay, mondayOf, partsIn } from "../src/lib/time";
import { selfStudyMinutes, studyWeek } from "../src/lib/study/data";
import { homeworkTarget } from "../src/lib/study/homework-target";
import { changePlan, planSummaries, previewPlan, resolvePlanLink } from "../src/lib/study/planning";
import { freeTime } from "../src/lib/study/plan-time";
import { localInterval } from "../src/lib/study/weekly-plan";
import { queuePlanReminders } from "../src/lib/study/plan-reminders";
import { homeworkPlanFacts, readPlans } from "../src/lib/study/plan-store";

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && /(?:test|p2)/i.test(url.pathname));
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
  process.env.TELEGRAM_MOCK = "1";
  process.env.HOMEWORK_PLAN_REMINDERS = "on";
  const tag = randomUUID();
  const tz = "Europe/Moscow";
  const teacher = await db.user.create({ data: { name: "Teacher", email: tag+"@example.invalid", role: "TEACHER", teacherProfile: { create: {} } } });
  const user = await db.user.create({ data: { name: "Student", email: tag+"-s@example.invalid", role: "STUDENT", timezone: tz, notify: { quiet: [21, 7] } } });
  const other = await db.user.create({ data: { name: "Other", email: tag+"-x@example.invalid", role: "STUDENT" } });
  try {
    const date = addDaysIso(isoDay(new Date(), tz), 1);
    const at = (min: number) => new Date(localInterval(date, min, 10, tz).start);
    const dow = partsIn(at(600), tz).dow;
    const student = await db.student.create({ data: { name: "Student", userId: user.id, status: "ACTIVE",
      teacherId: teacher.id, wordDays: [dow], remindAt: "12:00" } });
    await db.student.create({ data: { name: "Other", userId: other.id, status: "ACTIVE", teacherId: teacher.id } });
    const studentId = student.id;
    const course = await db.course.create({ data: { title: "Test", teacherId: teacher.id } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Unit" } });
    const template = await db.lessonTemplate.create({ data: { title: "Homework", unitId: unit.id } });
    const tasks = await Promise.all([0,1].map(order => db.task.create({ data: { order, type: "transform", title: "Task"+order,
      templateId: template.id, section: "homework", content: "A → B" } })));
    const taskIds = tasks.map(t => t.id);
    const base = { teacherId: teacher.id, studentId, templateId: template.id };
    const lesson = await db.lessonInstance.create({ data: { ...base, status: "DONE", startsAt: new Date(Date.now()-86400e3),
      homework: { create: { taskIds, taskOrder: taskIds, manual: true, dueAt: at(480) } } } });
    const rows = () => homeworkFor({ studentId }, [lesson.id]);
    const [row] = await rows();
    const target = homeworkTarget(lesson.id, row.steps, row.actions[0]);
    const series = homeworkTarget(lesson.id, row.steps, row.actions[0], true);
    const count = () => db.studySlot.count({ where: { studentId, id: { startsWith: "hwp_" } } });
    const preview = await previewPlan(user.id, target, 10);
    assert.ok(preview?.status === "open" && preview.morning && preview.dueAt);
    assert.equal(await count(), 0);
    assert.equal(await db.delivery.count({ where: { userId: user.id } }), 0);
    const save = { action: "save", tz, time: preview.morning, target, optIn: true } as const;
    assert.equal((await changePlan(other.id, save)).ok, false);
    for (const invalid of ["9999-12-31", "2030-02-31", "invalid"]) {
      assert.equal((await changePlan(user.id, { ...save, time: { ...save.time, date: invalid } })).ok, false);
    }
    assert.equal((await changePlan(user.id, { ...save, tz: "Europe/London" })).ok, false);
    assert.equal((await changePlan(user.id, { ...save, target: { ...target, version: "stale" } })).ok, false);
    await db.lessonInstance.create({ data: { ...base, status: "PLANNED", startsAt: at(540), durationMin: 60 } });
    const recurring = await db.studySlot.create({ data: { studentId, kind: "reading", weekday: dow, from: date, startMin: 600, durMin: 30 } });
    for (const startMin of [540, 610, 720]) {
      const conflict = await changePlan(user.id, { ...save, time: { ...save.time, startMin } });
      assert.ok(!conflict.ok && conflict.error === "conflict" && conflict.alternative);
      if (startMin === 540) assert.equal(conflict.alternative.startMin, 630);
    }
    assert.equal(await count(), 0);
    const time = { ...save.time, date, startMin: 1200 };
    const both = await Promise.all([0, 1].map(() => changePlan(user.id, { ...save, time })));
    const first = both[0];
    assert.ok(first.ok && first.plan && both[1].ok && both[1].plan);
    assert.equal(first.plan.slotId, both[1].plan.slotId);
    assert.equal(await count(), 1);
    const id = first.plan.slotId;
    const previous = { slotId: id, version: 1 };
    const slot = await db.studySlot.findUniqueOrThrow({ where: { id } });
    assert.ok(!slot.repeat && !slot.remind && slot.kind === "homework" && slot.title === null);
    assert.equal(await resolvePlanLink(other.id, previous), undefined);
    assert.equal((await changePlan(other.id, { action: "cancel", previous })).ok, false);
    await db.user.update({ where: { id: user.id }, data: { telegramChatId: tag } });
    const reminder = (slot: string, version: number) => db.notification.findUniqueOrThrow({
      where: { dedupe: `study:${slot}:${version}` }, include: { deliveries: true },
    });
    const early = await db.answer.create({ data: {
      studentId, lessonInstanceId: lesson.id, taskId: taskIds[0], updatedAt: at(1170),
      payload: { val: { 0: "B" }, checked: true },
    } });
    await queuePlanReminders(at(1185));
    assert.equal(await db.notification.count({ where: { userId: user.id } }), 0);
    await db.answer.delete({ where: { id: early.id } });
    await queuePlanReminders(at(1185));
    assert.equal((await reminder(id, 1)).deliveries.length, 1);
    const moved = await changePlan(user.id, { ...save, previous, time: { ...time, startMin: 1260 } });
    assert.ok(moved.ok && moved.plan && moved.plan.version === 2 && moved.plan.slotId !== id);
    assert.equal((await reminder(id, 1)).deliveries[0].status, "cancelled");
    await queuePlanReminders(at(1245));
    const replacement = await reminder(moved.plan.slotId, 2);
    assert.equal(replacement.id, `plan:${id}:2:${+at(1260)}`);
    assert.equal(await resolvePlanLink(user.id, previous), undefined);
    assert.equal((await changePlan(user.id, { action: "cancel", previous })).ok, false);
    const ref = { slotId: moved.plan.slotId, version: 2 };
    const state = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { notify: true } });
    const facts = homeworkPlanFacts(state.notify, studentId);
    assert.deepEqual(homeworkPlanFacts(state.notify, "other"), []);
    assert.equal(facts.length, 1);
    assert.equal(facts[0].planId, id);
    assert.equal(facts[0].planVersion, 2);
    assert.equal(facts[0].start, +at(1260));
    assert.equal(facts[0].end, +at(1260 + time.durMin));
    assert.equal((await resolvePlanLink(user.id, ref))?.status, "open");
    assert.equal((await changePlan(user.id, { action: "mark", previous: ref, on: true })).ok, false);
    const batch = await changePlan(user.id, { ...save, time, target: series, optIn: false });
    assert.ok(batch.ok && batch.plan);
    await db.answer.create({ data: { studentId, lessonInstanceId: lesson.id, taskId: taskIds[0], payload: { val: { 0: "B" }, checked: true } } });
    assert.equal((await resolvePlanLink(user.id, ref))?.status, "done");
    const next = await resolvePlanLink(user.id, batch.plan);
    assert.ok(next?.status === "open" && next.step.id === taskIds[1]);
    assert.ok((await planSummaries(user.id, await rows())).some(p => p.status === "done"));
    assert.equal((await studyWeek(studentId, tz, mondayOf(date))).done, 0);
    await db.homework.update({ where: { lessonInstanceId: lesson.id }, data: { removedTaskIds: [taskIds[1]] } });
    assert.equal((await resolvePlanLink(user.id, batch.plan))?.status, "unavailable");
    assert.ok((await changePlan(user.id, { action: "detach", previous: batch.plan, kind: "reading", title: "" })).ok);
    // Simulate elapsed wall time without a system clock override.
    const past = addDaysIso(date, -2);
    await db.studySlot.update({ where: { id: ref.slotId }, data: { date: past, from: past } });
    assert.ok((await changePlan(user.id, { action: "mark", previous: ref, on: true })).ok);
    assert.equal(await selfStudyMinutes(studentId, past, date), 0);
    assert.equal(await db.answer.count({ where: { studentId } }), 1);
    assert.ok((await changePlan(user.id, { action: "mark", previous: ref, on: false })).ok);
    assert.ok((await changePlan(user.id, { action: "cancel", previous: ref })).ok);
    assert.equal(await count(), 0);
    const { notify } = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.deepEqual(readPlans(notify), {});
    assert.deepEqual((notify as { quiet: number[] }).quiet, [21,7]);
    assert.deepEqual(await db.studySlot.findUnique({ where: { id: recurring.id } }), recurring);
    assert.equal(freeTime({ date: "2031-03-30", startMin: 150, durMin: 10 }, "Europe/Berlin", 0, []), false);
    console.log("04-01…06, 04-10: calendar, conflicts, ownership, concurrency, moves, completion, withdrawal, DST OK");
  } finally {
    await db.user.deleteMany({ where: { id: { in: [teacher.id, user.id, other.id] } } });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => db.$disconnect());
