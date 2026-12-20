// Run only against a disposable migrated local database with TELEGRAM_MOCK=1.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkFor } from "../src/lib/homework";
import { autoTarget, currentDue, sameAttempt } from "../src/lib/homework-notices";
import { homeworkUrl } from "../src/lib/homework-progress";
import { deliverPending } from "../src/lib/notify";
import { tgMock, tgOutbox } from "../src/lib/notify/telegram";
import { homeworkTarget } from "../src/lib/study/homework-target";
import { cancelPlanReminders, claimPlanDelivery, PLAN_PENDING, plannedSteps, queuePlanReminders } from "../src/lib/study/plan-reminders";
import { studyReminders } from "../src/lib/study/remind";
import { writePlans, type HomeworkPlan } from "../src/lib/study/plan-store";

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && /(?:test|p2)/i.test(url.pathname));
  assert.ok(tgMock() && !process.env.SMTP_HOST && process.env.BILLING_SCHEDULER === "off");
  process.env.HOMEWORK_PLAN_REMINDERS = "on";
  const tag = randomUUID();
  const teacher = await db.user.create({ data: { name: "Teacher", email: tag+"@example.invalid", role: "TEACHER", teacherProfile: { create: {} } } });
  const user = await db.user.create({ data: { name: "Learner", email: tag+"-s@example.invalid", role: "STUDENT",
    timezone: "Europe/Moscow", telegramChatId: tag, notify: { quiet: null } } });
  try {
    const now = new Date("2031-02-01T20:50:00Z"); // 23:50 Moscow → 00:05 tomorrow.
    const student = await db.student.create({ data: { userId: user.id, teacherId: teacher.id, name: "Synthetic", status: "ACTIVE" } });
    const course = await db.course.create({ data: { title: "Test", teacherId: teacher.id } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Unit" } });
    const template = await db.lessonTemplate.create({ data: { title: "Homework", unitId: unit.id } });
    const task = await db.task.create({ data: { order: 0, type: "transform", title: "Synthetic", templateId: template.id,
      section: "homework", content: "A → X\nB → Y" } });
    const base = { teacherId: teacher.id, studentId: student.id, templateId: template.id };
    const lesson = await db.lessonInstance.create({ data: { ...base, status: "DONE", startsAt: new Date(+now-86400000),
      homework: { create: { taskIds: [task.id], manual: true } } } });
    const next = await db.lessonInstance.create({ data: { ...base, status: "PLANNED", startsAt: new Date(+now+3600000) } });
    const [row] = await homeworkFor({ studentId: student.id }, [lesson.id]);
    const target = homeworkTarget(lesson.id, row.steps, row.actions[0]);
    const plan: HomeworkPlan = { studentId: student.id, version: 1, optIn: true, savedAt: +now-60000, target };
    const slot = async () => (await db.studySlot.create({ data: { id: "hwp_"+randomUUID(), studentId: student.id, kind: "homework",
      date: "2031-02-02", from: "2031-02-02", repeat: false, remind: false, startMin: 5, durMin: 10 } })).id;
    let id = await slot();
    const save = async (delta: Partial<HomeworkPlan> = {}) => writePlans(db, user.id, { [id]: { ...plan, ...delta } });
    const delivery = () => db.delivery.findFirstOrThrow({ where: { userId: user.id, notification: { dedupe: `study:${id}:1` } },
      include: { notification: true } });
    const count = () => db.notification.count({ where: { userId: user.id } });
    const run = () => queuePlanReminders(now);
    await save({ optIn: false }); await run();
    await save({ studentId: "other" }); await run();
    await save({ savedAt: +now + 1000 }); await run();
    await save({ target: { ...target, version: "obsolete" } }); await run();
    await save(); await queuePlanReminders(new Date(+now-1));
    await db.user.update({ where: { id: user.id }, data: { timezone: "Europe/London" } }); await run();
    assert.equal(await count(), 0);
    const fresh = await db.user.update({ where: { id: user.id }, data: { timezone: user.timezone } });
    const skip = await plannedSteps([row], student.id, fresh, now);
    assert.ok(autoTarget([row], [], now));
    assert.equal(autoTarget([row], [], now, skip), undefined);
    const p1 = () => currentDue(user.id, homeworkUrl(lesson.id, row.actions[0]), `hw:${student.id}:${next.id}`, now);
    assert.equal(await p1(), undefined);
    const link = homeworkUrl(lesson.id, row.actions[0]);
    assert.equal(sameAttempt(link, lesson.id, { ...row.actions[0], batch: "other" }), false);
    assert.equal(sameAttempt(link, lesson.id, { ...row.actions[0], planVersion: 1 }), false);
    await Promise.all([run(), run()]);
    assert.equal(await count(), 1);
    const d = await delivery();
    assert.equal(d.status, PLAN_PENDING);
    assert.equal(d.notification?.link, `/student/return-homework?slot=${id}&v=1`);
    assert.ok(d.text.includes("00:05"));
    await db.$transaction(async tx => {
      await cancelPlanReminders(tx, user.id, id);
      await writePlans(tx, user.id, {});
      await tx.studySlot.delete({ where: { id } });
    });
    assert.ok(await p1());
    assert.equal((await delivery()).status, "cancelled");
    assert.equal(await claimPlanDelivery(d, now), undefined);
    id = await slot(); await save(); await run();
    const stale = await delivery();
    await save({ version: 2 });
    assert.equal(await claimPlanDelivery(stale, now), undefined);
    assert.equal((await delivery()).status, "cancelled");
    id = await slot(); await save(); await run();
    const changed = await delivery();
    await db.user.update({ where: { id: user.id }, data: { telegramChatId: null } });
    assert.equal(await claimPlanDelivery(changed, now), undefined);
    await db.user.update({ where: { id: user.id }, data: { telegramChatId: tag } });
    id = await slot(); await save(); await run();
    const disabled = await delivery();
    process.env.HOMEWORK_PLAN_REMINDERS = "off";
    assert.equal(await claimPlanDelivery(disabled, now), undefined);
    process.env.HOMEWORK_PLAN_REMINDERS = "on";
    id = await slot(); await save(); await run();
    const late = await delivery();
    assert.equal(await claimPlanDelivery(late, new Date(+now+900000)), undefined);
    id = await slot(); await save(); await run();
    const concurrent = await delivery();
    const claims = await Promise.all([claimPlanDelivery(concurrent, now), claimPlanDelivery(concurrent, now)]);
    assert.equal(claims.filter(Boolean).length, 1);
    await cancelPlanReminders(db, user.id, id);
    id = await slot(); await save(); await run();
    const answered = await delivery();
    const answer = await db.answer.create({ data: { lessonInstanceId: lesson.id, studentId: student.id, taskId: task.id,
      payload: { val: { 0: "X" }, checked: true } } });
    assert.equal(await claimPlanDelivery(answered, now), undefined);
    await run();
    assert.equal((await delivery()).notification?.link, null);
    await db.answer.delete({ where: { id: answer.id } });
    id = await slot(); await save(); await run();
    const withdrawn = await delivery();
    await db.homework.update({ where: { lessonInstanceId: lesson.id }, data: { removedTaskIds: [task.id] } });
    assert.equal(await claimPlanDelivery(withdrawn, now), undefined);
    await db.homework.update({ where: { lessonInstanceId: lesson.id }, data: { removedTaskIds: [] } });
    id = await slot();
    await db.user.update({ where: { id: user.id }, data: { notify: { quiet: [22, 8] } } });
    await save(); await run();
    const quiet = await db.notification.findUniqueOrThrow({ where: { dedupe: `study:${id}:1` }, include: { deliveries: true } });
    assert.equal(quiet.deliveries.length, 0);
    await db.user.update({ where: { id: user.id }, data: { notify: { quiet: null }, lang: "EN" } });
    assert.equal(tgOutbox.length, 0);
    id = await slot(); await save(); await run();
    assert.equal(await db.delivery.count({ where: { status: { in: [PLAN_PENDING, "pending"] }, userId: { not: user.id } } }), 0);
    await deliverPending(now); await deliverPending(now);
    assert.equal((await delivery()).status, "sent");
    assert.equal(tgOutbox.length, 1);
    assert.equal(tgOutbox[0].chatId, tag);
    assert.equal(tgOutbox[0].text, "Homework at 00:05 · 10 min");
    assert.ok(tgOutbox[0].url?.endsWith(`/student/return-homework?slot=${id}&v=1`));
    // Generic homework still uses the P1 path even with an explicit plan on the same lesson.
    await db.user.update({ where: { id: user.id }, data: { telegramChatId: null } });
    const general = await db.studySlot.create({ data: { studentId: student.id, kind: "homework", repeat: false,
      date: "2031-02-02", from: "2031-02-02", startMin: 120, durMin: 10, remind: true } });
    await studyReminders(new Date("2031-02-01T22:45:00Z"));
    const p1Slot = await db.notification.findUniqueOrThrow({ where: { dedupe: `study:${general.id}:2031-02-02` } });
    assert.equal(p1Slot.link, link);
    console.log("Plan reminders: midnight, ownership, P1, cancellation, recheck, dedupe and mock delivery passed");
  } finally { await db.user.deleteMany({ where: { id: { in: [teacher.id, user.id] } } }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => db.$disconnect());
