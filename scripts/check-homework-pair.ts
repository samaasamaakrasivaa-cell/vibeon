// Run only after migrating a disposable empty local PostgreSQL database.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { demoEmail } from "../src/lib/auth/cabinet";
import { homeworkBatchKey } from "../src/lib/class/homework-batches";
import { loadHomeworkEvidence, recordHomeworkActions, syncHomeworkSeries } from "../src/lib/homework-evidence";
import { lockShortAccount } from "../src/lib/homework-short-evidence";
import { changeWritingHomework } from "../src/lib/homework-writing-server";
import { observedHomeworkReport } from "../src/lib/roadmap/homework-report-source";
import { recordPlanHistory, recordShortHistory, recordShortOpening } from "../src/lib/study/homework-analytics";
import { decideSupport, supportCards } from "../src/lib/teacher/homework-support";

const birthday = new Date("1990-04-04");
const now = Date.now(), issued = new Date(now - 3600000), at = now - 600000;
const batch = issued.toISOString();

async function fixture() {
  const teacher = await db.user.create({ data: { name: "Synthetic", email: randomUUID()+"@example.invalid",
    role: "TEACHER", teacherProfile: { create: {} } } });
  const teacherId = teacher.id;
  const user = await db.user.create({ data: { name: "Demo", email: demoEmail(randomUUID()), role: "STUDENT", linkedUserId: teacherId } });
  const userId = user.id;
  const link = (enabled: boolean) => db.user.update({ where: { id: teacherId }, data: { linkedUserId: enabled ? userId : null } });
  await link(true);
  const student = await db.student.create({ data: { teacherId, userId, name: "Demo", status: "ACTIVE", birthday, price: 0, billRule: "manual" } });
  const studentId = student.id;
  const course = await db.course.create({ data: { teacherId, title: "Test" } });
  const unit = await db.unit.create({ data: { courseId: course.id, title: "Test" } });
  const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Test" } });
  const templateId = template.id;
  const task = await db.task.create({ data: { templateId, type: "gap", title: "Test", content: "Try [one]." } });
  const lesson = await db.lessonInstance.create({ data: { teacherId, studentId, templateId,
    startsAt: issued, homework: { create: { taskIds: [task.id] } },
    live: { [homeworkBatchKey]: [{ id: batch, issuedAt: batch, taskIds: [task.id] }] } } });
  const target = { lessonId: lesson.id, batch, taskId: task.id, version: JSON.stringify([[task.id,0,0]]) };
  const expose = (owner = userId) => db.$transaction(async tx => {
    const id = randomUUID();
    await recordShortHistory(tx, owner, studentId, lesson.id, { mode: "any", minutes: 5 }, id, target, at);
    return id;
  });
  const history = async () => {
    const { notify } = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { notify: true } });
    return (notify as {homeworkPlanMetricsV1?: {history?: Record<string, {openedAt?:number}>}}).homeworkPlanMetricsV1?.history ?? {};
  };
  const save = (exposure?: string) => db.$transaction(async tx => {
    const opened = { userId, exposure };
    await lockShortAccount(tx, opened, lesson.id, task.id);
    await recordHomeworkActions(tx, lesson.id, [{ exerciseId: task.id, action: "saved", at: at+20, filled: 1 }], opened);
  });
  const proof = () => loadHomeworkEvidence(db, teacher, [lesson.id]);
  const cards = () => supportCards(db, teacherId, [studentId]);
  async function resubmit() {
    const essay = await db.task.create({ data: { templateId, type: "essay", title: "Writing", section: "homework", content: "Try." } });
    const row = await db.lessonInstance.create({ data: { teacherId, studentId, templateId, status: "DONE",
      startsAt: new Date(), finishedAt: new Date(), homework: { create: { taskIds: [essay.id], manual: true } },
      answers: { create: [{ taskId: essay.id, studentId, payload: { text: "One" }, status: "NEEDS_REVIEW" }] } } });
    const feedback = { [essay.id]: { correct: false, note: "Revise", fields: { text: { text: "One", spans: [] } } } };
    assert.equal((await changeWritingHomework(row.id, teacher, { type: "return", version: 0, feedback, allowMissing: false })).status, 200);
    const revision = { type: "revision" as const, taskId: essay.id, values: { text: "Two" } };
    assert.equal((await changeWritingHomework(row.id, user, { ...revision, version: 1, submit: false })).status, 200);
    assert.equal((await cards()).size, 0);
    assert.equal((await changeWritingHomework(row.id, user, { ...revision, version: 2, submit: true })).status, 200);
    assert.equal((await cards()).size, 0);
    assert.equal((await changeWritingHomework(row.id, teacher, { type: "accept", version: 3, feedback: {} })).status, 200);
  }
  return { teacherId, userId, studentId, student, target, link, history, expose, save, proof, cards, resubmit };
}

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(url.protocol === "postgresql:" && ["localhost","127.0.0.1"].includes(url.hostname) &&
    url.pathname === "/p3_history_test" && !url.search);
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST && process.env.TELEGRAM_MOCK === "1" && process.env.AI_PROVIDER === "mock");
  assert.equal(await db.user.count(), 0);
  const a = await fixture(), b = await fixture();
  const mode = "pair:" + createHash("sha256").update(a.teacherId + ":" + a.studentId).digest("hex");
  process.env.HOMEWORK_CHEERS = mode;
  for (const invalid of ["off", "", mode.slice(0,-1), mode+" ", "pair:"+"0".repeat(64), "on"]) {
    process.env.HOMEWORK_P3_STUDY_HISTORY = invalid;
    await a.expose();
  }
  process.env.HOMEWORK_P3_STUDY_HISTORY = mode;
  await a.expose(b.userId);
  await db.user.update({where:{id:a.userId},data:{email:"not-demo@example.invalid"}});
  await a.expose();
  await db.user.update({where:{id:a.userId},data:{email:demoEmail(randomUUID()),telegramChatId:"synthetic"}});
  await a.expose();
  await db.user.update({where:{id:a.userId},data:{telegramChatId:null}});
  for (const date of [null, new Date(), birthday]) {
    await db.student.update({ where: { id:a.studentId }, data: {birthday: date} });
    if (date !== birthday) await a.expose();
  }
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${a.teacherId} FOR UPDATE`;
    await a.expose();
  });
  assert.deepEqual(await a.history(), {});
  for (const f of [a,b]) {
    await db.$transaction(tx => syncHomeworkSeries(tx, f.target.lessonId, issued));
    await db.$transaction(tx => recordPlanHistory(tx, f.userId, { studentId:f.studentId, target:f.target, savedAt: at-30000,
      start:at-10000, end:at+60000, planId:"hwp_test", version:1, optIn:false }, "hwp_slot", "scheduled", at-30000));
    await f.resubmit();
  }
  assert.equal((await b.cards()).size, 0);
  assert.equal((await b.proof()).issues[0]?.shortSessionActionsObserved, false);
  assert.equal((await a.proof()).issues[0]?.shortSessionActionsObserved, true);
  assert.equal((await loadHomeworkEvidence(db, {id:b.teacherId,role:"TEACHER"}, [a.target.lessonId])).issues.length, 0);
  await b.expose();
  assert.deepEqual(await b.history(), {});
  const id = await a.expose();
  const open = () => db.$transaction(tx => recordShortOpening(tx,a.userId,a.studentId,a.target,id,at+10));
  assert.equal(Object.keys(await a.history()).length,2);
  const card = (await a.cards()).get(a.studentId)!;
  assert.ok(card && !card.allowExternal);
  const grant = (external=false) => decideSupport(a.teacherId,a.studentId,card.id,{name:"Test",why:"Test",external});
  await a.link(false);
  await open();
  assert.equal((await a.history())["short:"+id]?.openedAt, undefined);
  assert.equal((await a.cards()).size, 0);
  await a.link(true);
  await open();
  await a.link(false);
  await a.save(id);
  assert.ok((await a.proof()).facts.some(f=>f.action==="saved"));
  assert.ok(!(await a.proof()).facts.some(f=>f.shortSessionId));
  await a.link(true);
  await a.save();
  assert.ok(!(await a.proof()).facts.some(f=>f.shortSessionId));
  await Promise.all([a.save(id),a.save(id)]);
  await a.save(id);
  assert.equal((await a.proof()).facts.filter(f=>f.shortSessionId).length,1);
  const report = await observedHomeworkReport(a.teacherId,[a.student],{from:+issued-1,to:now},{});
  assert.equal(report?.sessions?.productive,1);
  assert.equal(report?.sessions?.shown,1);
  assert.ok(await decideSupport(a.teacherId,a.studentId,card.id,"show"));
  assert.equal(await grant(true),null);
  assert.equal((await Promise.all([grant(),grant()])).filter(Boolean).length,1);
  process.env.HOMEWORK_CHEERS = "off";
  process.env.HOMEWORK_P3_STUDY_HISTORY = "off";
  await a.expose();
  assert.equal(Object.keys(await a.history()).length,2);
  assert.equal(await db.award.count({where:{studentId:a.studentId}}),1);
  assert.equal(await db.award.count({where:{studentId:b.studentId}}),0);
  assert.equal(await db.notification.count({where:{userId:a.userId,kind:"award"}}),1);
  assert.equal(await db.notification.count({where:{userId:b.userId,kind:"award"}}),0);
  assert.equal(await db.delivery.count(),0);
  console.log("Paired rehearsal passed: one private award, one plan, one productive session, no control data or deliveries");
}

main().catch(e => {
  console.error("Paired rehearsal failed", e instanceof Error ? e.name : "unknown",
    e instanceof Error ? e.stack?.match(/check-homework-pair\.ts:\d+/)?.[0] : "");
  process.exitCode = 1;
}).finally(() => db.$disconnect());
