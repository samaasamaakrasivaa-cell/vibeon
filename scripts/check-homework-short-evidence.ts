import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { recordHomeworkActions, loadHomeworkEvidence, syncHomeworkSeries } from "../src/lib/homework-evidence";
import { recordShortHistory, recordShortOpening, purgeHomeworkStudyHistory } from "../src/lib/study/homework-analytics";
import { observedHomeworkReport } from "../src/lib/roadmap/homework-report-source";
import { lockShortAccount } from "../src/lib/homework-short-evidence";
import { homeworkBatchKey } from "../src/lib/class/homework-batches";

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1");
  assert.match(url.pathname, /^\/p3_\w*test$/);
  assert.equal(url.search, "");
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  process.env.HOMEWORK_P3_STUDY_HISTORY = "on";
  const teacher = await db.user.create({ data: { name: "Synthetic", email: randomUUID()+"@example.invalid",
    role: "TEACHER", teacherProfile: { create: {} } } });
  const user = await db.user.create({ data: { name: "Test", email: randomUUID()+"@example.invalid", role: "STUDENT" } });
  try {
    const teacherId = teacher.id, userId = user.id;
    const pupil = await db.student.create({ data: { teacherId, userId, name: "Test", status: "ACTIVE" } });
    const course = await db.course.create({ data: { teacherId, title: "Test" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Test" } });
    const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Test" } });
    const task = await db.task.create({ data: { templateId: template.id, type: "gap", title: "Test", content: "Try [one]." } });
    const now = Date.now(), at = new Date(now - 3600000);
    const batch = at.toISOString();
    const lesson = await db.lessonInstance.create({ data: { teacherId, studentId: pupil.id, templateId: template.id,
      startsAt: at, homework: { create: { taskIds: [task.id] } },
      live: { [homeworkBatchKey]: [{ id: batch, issuedAt: batch, taskIds: [task.id] }] } } });
    await db.$transaction(tx => syncHomeworkSeries(tx, lesson.id, at));
    const target = { lessonId: lesson.id, batch, taskId: task.id, version: JSON.stringify([[task.id,0,0]]) };
    const displayedAt = now - 600000;
    const show = async (version = target.version) => {
      const id = randomUUID();
      await recordShortHistory(db, userId, pupil.id, lesson.id, { mode: "any", minutes: 5 }, id, { ...target, version }, displayedAt);
      return id;
    };
    const open = async (id: string, version = target.version) =>
      recordShortOpening(db, userId, pupil.id, { ...target, version }, id, displayedAt+10);
    const save = (exposure?: string, when = displayedAt+20, owner = userId) => db.$transaction(tx =>
      recordHomeworkActions(tx, lesson.id, [{ exerciseId: task.id, action: "saved", at: when, filled: 1 }],
        { userId: owner, exposure }));
    const proof = () => loadHomeworkEvidence(db, teacher, [lesson.id]);
    const links = async () => (await proof()).facts.map(f => f.shortSessionId).filter(Boolean);
    const first = await show();
    // The reminder holds the account and still needs a shared lesson lock. In the
    // opposite order, the optional analytics update must never block an answer.
    const busy = await show();
    await open(busy);
    await db.$transaction(async reminder => {
      await reminder.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      await db.$transaction(async writer => {
        await writer.$executeRaw`SET LOCAL lock_timeout = '700ms'`;
        await writer.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lesson.id} FOR UPDATE`;
        await writer.answer.create({ data: { lessonInstanceId: lesson.id, taskId: task.id,
          studentId: pupil.id, payload: { val: { 0: "one" } } } });
        await recordHomeworkActions(writer, lesson.id, [
          { exerciseId: task.id, action: "saved", at: displayedAt + 15, filled: 1 },
        ], { userId, exposure: busy });
      });
      await reminder.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lesson.id} FOR SHARE`;
    });
    const answer = await db.answer.findFirstOrThrow({ where: { lessonInstanceId: lesson.id, taskId: task.id, studentId: pupil.id } });
    assert.deepEqual(answer.payload, { val: { 0: "one" } });
    assert.deepEqual((await proof()).facts.map(f => f.action), ["saved"]);
    assert.deepEqual(await links(), []);
    await save(first); // no opening
    await open(first);
    await save(); // ordinary tab
    await save(first, displayedAt+25, teacher.id);
    const stale = await show("old");
    await open(stale,"old");
    await save(stale);
    assert.deepEqual(await links(), []);
    assert.ok((await proof()).facts.length > 0);
    // Production ordering: two retries may wait for the reminder, but neither
    // should hold the lesson while waiting, or lose credit for the first save.
    let locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const reminder = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      locked();
      await new Promise(resolve => setTimeout(resolve, 200));
      await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lesson.id} FOR SHARE`;
    });
    const retry = async () => {
      await ready;
      await db.$transaction(async tx => {
        const opened = { userId, exposure: busy };
        await lockShortAccount(tx, opened, lesson.id, task.id);
        await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lesson.id} FOR UPDATE`;
        await tx.answer.update({ where: { id: answer.id }, data: { payload: { val: { 0: "two" } } } });
        await recordHomeworkActions(tx, lesson.id, [
          { exerciseId: task.id, action: "saved", at: displayedAt + 30, filled: 1 },
        ], opened);
      });
    };
    await Promise.all([reminder, retry(), retry()]);
    assert.deepEqual((await db.answer.findUniqueOrThrow({ where: { id: answer.id } })).payload, { val: { 0: "two" } });
    assert.deepEqual(await links(), ["short:"+busy]);
    const off = await show();
    await open(off);
    process.env.HOMEWORK_P3_STUDY_HISTORY = "off";
    await save(off, displayedAt+35);
    process.env.HOMEWORK_P3_STUDY_HISTORY = "on";
    const late = await show();
    await open(late);
    await save(late, displayedAt+300001);
    process.env.HOMEWORK_P3_STUDY_HISTORY = "off";
    assert.deepEqual(await links(), ["short:"+busy]);
    const report = await observedHomeworkReport(teacherId, [{ id:pupil.id, userId }], { from: +at-1, to: now }, {});
    assert.equal(report?.sessions?.productive, 1);
    const raw = await db.lessonInstance.findUniqueOrThrow({ where:{id:lesson.id} });
    assert.ok(!JSON.stringify(raw.live).includes(busy));
    const count = (await proof()).facts.length;
    await purgeHomeworkStudyHistory(db, now + 90 * 86400000);
    assert.deepEqual(await links(), []);
    assert.equal((await proof()).facts.length, count);
    console.log("Short practice: concurrent reminder and answer, owner, opening, ordinary tab, version, expiry, replay, disabled writes, report and cleanup passed");
  } finally {
    await db.user.deleteMany({ where: { id: { in: [teacher.id, user.id] } } });
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>db.$disconnect());
