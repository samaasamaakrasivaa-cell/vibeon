import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkFor } from "../src/lib/homework";
import { recordHomeworkActions, syncHomeworkSeries, loadHomeworkEvidence } from "../src/lib/homework-evidence";
import { homeworkUrl } from "../src/lib/homework-progress";
import { markActivity, milestonesKey } from "../src/lib/homework-milestones";
import { confirmedHomeworkActivity, observedHomeworkReport } from "../src/lib/roadmap/homework-report-source";
import { recordPlanHistory } from "../src/lib/study/homework-analytics";
import { cancelPlanReminders } from "../src/lib/study/plan-reminders";
import { writePlans } from "../src/lib/study/plan-store";

type ReminderScenario = { changedAt: number; exact: boolean; removed: boolean; retainedPlanVersion?: number };

async function checkReminder({ changedAt, exact, removed, retainedPlanVersion }: ReminderScenario) {
  const teacher = await db.user.create({data: {name: "Synthetic", email: randomUUID() + "@example.invalid", role: "TEACHER", teacherProfile: {create: {}}}});
  const learner = await db.user.create({data: {name: "Synthetic", email: randomUUID() + "@example.invalid", role: "STUDENT"}});
  try {
    const student = await db.student.create({data: {teacherId: teacher.id, userId: learner.id, name: "Synthetic", status: "ACTIVE"}});
    const course = await db.course.create({data: {teacherId: teacher.id, title: "Synthetic"}});
    const unit = await db.unit.create({data: {courseId: course.id, title: "Synthetic"}});
    const template = await db.lessonTemplate.create({data: {unitId: unit.id, title: "Synthetic"}});
    const task = await db.task.create({data: {templateId: template.id, type: "gap", order: 0, title: "Synthetic", section: "homework", content: "Use [this]."}});
    const hour = 3_600_000;
    const to = Date.now();
    const begin = to - 120 * hour;
    const at = (offset: number) => new Date(begin + offset * hour);
    const assignment = at(0);
    const batch = assignment.toISOString();
    const live = {homeworkBatchesV1: [{id: batch, issuedAt: batch, taskIds: [task.id]}]};
    const lesson = await db.lessonInstance.create({data: {teacherId: teacher.id, studentId: student.id, templateId: template.id,
      startsAt: assignment, status: "DONE", live, homework: {create: {taskIds: [task.id], manual: true, dueAt: at(84)}}}});
    await db.$transaction(tx => syncHomeworkSeries(tx, lesson.id, assignment));
    const rows = () => homeworkFor({teacherId: teacher.id, studentId: student.id}, [lesson.id]);
    const original = (await rows())[0].steps.find(step => step.id === task.id)!;
    assert.equal(original.planVersion, 0);
    assert.equal(original.batch, batch);
    const originalLink = homeworkUrl(lesson.id, original);
    const slot = "hwp_" + randomUUID();
    const plan = retainedPlanVersion !== undefined ? {
      planId: slot, studentId: student.id, version: 1, optIn: true, savedAt: +at(1), start: +at(3), end: +at(4),
      target: { lessonId: lesson.id, taskId: task.id, batch, version: JSON.stringify([[task.id, original.generation, original.planVersion]]) },
    } : null;
    if (plan) await db.$transaction(async tx => {
      await writePlans(tx, learner.id, { [slot]: plan });
      if (retainedPlanVersion) await recordPlanHistory(tx, learner.id, { ...plan, version: retainedPlanVersion }, slot, "scheduled", +at(1));
    });
    const link = plan ? `/student/return-homework?slot=${slot}&v=1` : exact ? originalLink : originalLink.replace("&planVersion=0", "");
    const kind = plan ? "homework" : "hw_due";
    const dedupe = plan ? `study:${slot}:1` : undefined;
    // A write to a disposable DB models a completed transport. No sender is invoked.
    const notice = await db.notification.create({data: {userId: learner.id, kind, dedupe, title: "Synthetic", link, createdAt: at(2),
      deliveries: {create: [{userId: learner.id, channel: "email", to: "nobody@example.invalid", text: "Synthetic",
        link: "https://example.invalid" + link, status: "sent", sentAt: at(2), createdAt: at(2)},
        {userId: learner.id, channel: "telegram", to: "synthetic", text: "Synthetic", status: "sent", sentAt: at(3), createdAt: at(2)}]}}});
    await db.$transaction(tx => recordHomeworkActions(tx, lesson.id, [
      {exerciseId: task.id, action: "started", at: +at(3)},
      {exerciseId: task.id, action: "completed", at: +at(4), filled: 1, skipped: 0},
    ]));
    const period = {from: begin, to};
    async function readReport() {
      const activity = await confirmedHomeworkActivity(teacher.id, [student], await rows(), period, {});
      const observed = await observedHomeworkReport(teacher.id, [student], period, {}, activity.deliveries);
      return { delivered: observed?.reminderCounts.deliveredReminders, completed: observed?.reminders?.completed, unavailable: observed?.reminders?.unavailable };
    }
    const empty = {delivered: null, completed: undefined, unavailable: undefined};
    assert.deepEqual(await readReport(), exact ? {delivered: 1, completed: 1, unavailable: 0} : empty);
    if (plan) {
      await db.$transaction(async tx => {
        await cancelPlanReminders(tx, learner.id, slot);
        if (retainedPlanVersion) await recordPlanHistory(tx, learner.id, { ...plan, version: retainedPlanVersion }, slot, "cancelled", +at(60));
        await writePlans(tx, learner.id, {});
      });
      const retired = await db.notification.findUniqueOrThrow({where: {id: notice.id}, include: {deliveries: true}});
      assert.equal(retired.link, null);
      assert(retired.deliveries.every(delivery => delivery.status === "sent"));
    }
    await db.$transaction(async tx => {
      const recorded = (await tx.lessonInstance.findUniqueOrThrow({where: {id: lesson.id}, select: {live: true}})).live as Record<string, never>;
      await tx.lessonInstance.update({where: {id: lesson.id}, data: {live: {
        ...recorded, [milestonesKey]: markActivity(recorded, [task.id], ["returned"], undefined, +at(changedAt)),
      }}});
      if (removed) await tx.homework.update({where: {lessonInstanceId: lesson.id}, data: {taskIds: []}});
      await syncHomeworkSeries(tx, lesson.id, at(changedAt));
    });
    const after = (await rows())[0]?.steps.find(step => step.id === task.id);
    assert.equal(after?.planVersion, removed ? undefined : 1);
    const source = await loadHomeworkEvidence(db, teacher, [lesson.id]);
    assert.deepEqual(source.issues.map(issue => issue.exercises[0]?.planVersion), [0, removed ? undefined : 1]);
    assert.equal(source.facts.filter(fact => fact.action === "completed").length, 1);
    await db.notification.updateMany({where: {userId: learner.id, kind: "hw_due"}, data: {kind: "hw_retired"}});
    const result = await readReport();
    const interrupted = changedAt <= 50;
    const known = exact && (!plan || retainedPlanVersion === plan.version);
    assert.deepEqual(result, known ? { delivered: 1, completed: interrupted ? 0 : 1, unavailable: interrupted ? 1 : 0 } : empty);
  } finally {
    await db.user.deleteMany({where: {id: {in: [teacher.id, learner.id]}}});
  }
}
async function main() {
  const database = new URL(process.env.DATABASE_URL!);
  assert.equal(database.hostname, "127.0.0.1");
  assert.equal(database.pathname, "/p3_local_test");
  assert.equal(database.search, "");
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
  await checkReminder({ changedAt: 60, exact: true, removed: false });
  await checkReminder({ changedAt: 9, exact: true, removed: false });
  await checkReminder({ changedAt: 60, exact: false, removed: false });
  await checkReminder({ changedAt: 60, exact: true, removed: true });
  process.env.HOMEWORK_P3_STUDY_HISTORY = "on";
  await checkReminder({ changedAt: 60, exact: true, removed: false, retainedPlanVersion: 1 });
  await checkReminder({ changedAt: 9, exact: true, removed: false, retainedPlanVersion: 1 });
  await checkReminder({ changedAt: 60, exact: true, removed: false, retainedPlanVersion: 0 });
  await checkReminder({ changedAt: 60, exact: true, removed: false, retainedPlanVersion: 2 });
  console.log("P3 reminders: exact historical delivery, two channels, complete and interrupted windows, removed work, exact personal plan, legacy uncertainty");
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
