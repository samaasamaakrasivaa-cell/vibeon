// Run only against a disposable migrated local database with TELEGRAM_MOCK=1.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkFor } from "../src/lib/homework";
import { autoTarget, currentDue, sameAttempt } from "../src/lib/homework-notices";
import { homeworkUrl } from "../src/lib/homework-progress";
import { deliverPlan } from "../src/lib/notify/plan-delivery";
import { deliverPending } from "../src/lib/notify";
import { tgMock, tgOutbox } from "../src/lib/notify/telegram";
import { homeworkTarget } from "../src/lib/study/homework-target";
import { cancelPlanReminders, claimPlanDelivery, PLAN_PENDING, plannedSteps, queuePlanReminders } from "../src/lib/study/plan-reminders";
import { studyReminders } from "../src/lib/study/remind";
import { writePlans, type HomeworkPlan } from "../src/lib/study/plan-store";

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && /(?:test|p2)/i.test(url.pathname));
  const mailpit = process.env.SMTP_HOST === "127.0.0.1" && !process.env.SMTP_USER && !process.env.SMTP_PASS;
  assert.ok(tgMock() && (!process.env.SMTP_HOST || mailpit) && process.env.BILLING_SCHEDULER === "off");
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
    // 01-01. Confirmed self-check with a skipped item before the reminder window.
    const completed = await db.answer.create({ data: { lessonInstanceId: lesson.id, studentId: student.id, taskId: task.id,
      payload: { val: { 0: "X" }, checked: true } } });
    await db.user.update({ where: { id: user.id }, data: { timezone: user.timezone } });
    await run();
    assert.equal(await count(), 0);
    await db.answer.delete({ where: { id: completed.id } });
    const fresh = await db.user.update({ where: { id: user.id }, data: { timezone: user.timezone } });
    const skip = await plannedSteps([row], student.id, fresh, now);
    const distant = await plannedSteps([row], student.id, fresh, new Date(+now - 86400000));
    assert.equal(distant.size, 0);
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
    const oldZone = await delivery();
    await db.user.update({ where: { id: user.id }, data: { timezone: "Europe/London" } });
    assert.equal(await claimPlanDelivery(oldZone, now), undefined);
    const london = new Date(+now + 3 * 3600000);
    await queuePlanReminders(london);
    const movedZone = await delivery();
    assert.equal(movedZone.id, oldZone.id);
    assert.notEqual(movedZone.notificationId, oldZone.notificationId);
    assert.equal(await claimPlanDelivery(oldZone, london), undefined);
    assert.ok(await claimPlanDelivery(movedZone, london));
    await db.user.update({ where: { id: user.id }, data: { timezone: user.timezone } });
    id = await slot(); await save(); await run();
    const muted = await delivery();
    await db.user.update({ where: { id: user.id }, data: { notify: { quiet: null, tg: { lessons: false } } } });
    await save();
    assert.equal(await claimPlanDelivery(muted, now), undefined);
    assert.equal((await delivery()).error, "route_unavailable");
    await db.user.update({ where: { id: user.id }, data: { notify: { quiet: null } } });
    id = await slot(); await save(); await run();
    const race = await delivery();
    let sends = 0;
    const provider = async () => { sends++; };
    await Promise.all([deliverPlan(race, () => now, provider), deliverPlan(race, () => now, provider)]);
    assert.equal(sends, 1);
    assert.equal((await delivery()).status, "sent");
    id = await slot(); await save(); await run();
    const ambiguous = await delivery();
    await deliverPlan(ambiguous, () => now, async () => { throw new Error("timeout"); });
    assert.equal((await delivery()).status, "unknown");
    await db.user.update({ where: { id: user.id }, data: { timezone: "Europe/London" } });
    await queuePlanReminders(london);
    assert.equal((await delivery()).notificationId, ambiguous.notificationId);
    assert.equal((await delivery()).status, "unknown");
    await db.user.update({ where: { id: user.id }, data: { timezone: user.timezone } });
    await deliverPlan(ambiguous, () => new Date(+now + 360000), provider);
    assert.equal(sends, 1);
    id = await slot(); await save(); await run();
    const rejected = await delivery();
    await deliverPlan(rejected, () => now, async () => { throw new Error("Telegram sendMessage: Too Many Requests"); });
    assert.equal((await delivery()).status, PLAN_PENDING);
    await save({ optIn: false });
    await deliverPlan(await delivery(), () => new Date(+now + 60000), provider);
    assert.equal((await delivery()).status, "cancelled");
    assert.equal(sends, 1);
    id = await slot(); await save(); await run();
    const log = await db.studyLog.create({ data: { slotId: id, studentId: student.id, day: "2031-02-02", status: "done" } });
    assert.equal(await claimPlanDelivery(await delivery(), now), undefined);
    await db.studyLog.delete({ where: { id: log.id } });
    id = await slot(); await save(); await run();
    const filled = await db.answer.create({ data: { lessonInstanceId: lesson.id, studentId: student.id, taskId: task.id,
      payload: { val: { 0: "X", 1: "Y" } } } });
    await deliverPlan(await delivery(), () => now, provider);
    assert.match((await delivery()).text, /Проверить/);
    await db.answer.delete({ where: { id: filled.id } });
    id = await slot(); await save(); await run();
    const concurrent = await delivery();
    const claims = await Promise.all([claimPlanDelivery(concurrent, now), claimPlanDelivery(concurrent, now)]);
    assert.equal(claims.filter(Boolean).length, 1);
    await deliverPending(new Date(+now + 301000));
    assert.equal((await delivery()).status, "unknown");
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
    if (mailpit) {
      await db.user.update({ where: { id: user.id }, data: { notify: { quiet: null, email: { lessons: true } } } });
      id = await slot(); await save();
      await Promise.all([run(), run()]);
      await deliverPending(now);
      await deliverPending(now);
      const sent = await db.delivery.findMany({ where: { notification: { dedupe: `study:${id}:1` } }, orderBy: { channel: "asc" } });
      assert.deepEqual(sent.map(d => [d.channel, d.status]), [["email", "sent"], ["telegram", "sent"]]);
      assert.equal(tgOutbox.length, 2);
      await db.user.update({ where: { id: user.id }, data: { notify: { quiet: null } } });
    }
    // The local time 02:30 occurs twice at the end of DST. Only one instant is selected.
    id = await slot();
    await db.studySlot.update({ where: { id }, data: { date: "2031-10-26", from: "2031-10-26", startMin: 150 } });
    await db.user.update({ where: { id: user.id }, data: { timezone: "Europe/Berlin" } });
    await save();
    const beforeFold = await count();
    await queuePlanReminders(new Date("2031-10-26T00:15:00Z"));
    await queuePlanReminders(new Date("2031-10-26T01:15:00Z"));
    assert.equal(await count(), beforeFold + 1);
    await db.user.update({ where: { id: user.id }, data: { timezone: user.timezone } });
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
