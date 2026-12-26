import type { Prisma } from "@prisma/client";
import { supportLinks, recordSupportComparison } from "../src/lib/teacher/support-comparison";
import { homeworkComparisonUrl } from "../src/lib/class/homework-comparison";
import { milestoneId, milestones, milestonesKey } from "../src/lib/homework-milestones";
import { homeworkAttempt } from "../src/lib/homework-attempt";
import assert from "node:assert/strict";
import { demoEmail } from "../src/lib/auth/cabinet";
import { createHash, randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { changeWritingHomework } from "../src/lib/homework-writing-server";
import { momentsFor } from "../src/lib/teacher/moments";
import { homeworkFor } from "../src/lib/homework";
import { supportId, decideSupport, homeworkSupportFacts, supportCards } from "../src/lib/teacher/homework-support";
import { supportReason, supportWeek } from "../src/lib/teacher/homework-support-rules";

async function main() {
  const minimum = { prioritiesVerified: true, firstSubmission: true, required: 2, filled: 2, removed: false, excluded: false };
  assert.equal(supportReason({ minimum }), null);
  assert.equal(supportReason({ minimum }, false), "minimum");
  for (const invalid of [{ removed: true }, { excluded: true }, { prioritiesVerified: false }, { filled: 1 }, { firstSubmission: false }]) {
    assert.equal(supportReason({ minimum: { ...minimum, ...invalid } }, false), null);
  }
  const time = Date.parse("2026-12-01T22:30Z");
  const resumed = { startedAt: time, resumedAt: time + 7200000, completedAt: time + 7300000, timezone: "UTC" };
  assert.equal(supportReason({ ...resumed, minimum }, false), "resumed");
  assert.equal(supportReason({ ...resumed, timezone: "Europe/Moscow" }, false), null);
  const all = { ...resumed, revisionAccepted: true, changedFragment: true, teacherConfirmedAdvice: true, minimum };
  assert.equal(supportReason(all, false), "feedbackApplied");
  assert.equal(supportReason(all), "revisionAccepted");
  assert.equal(supportReason({ ...all, teacherConfirmedAdvice: false }, false), "revisionAccepted");
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(process.env.DATABASE_URL!).hostname));
  process.env.HOMEWORK_CHEERS = "on";
  const tag = randomUUID();
  const teacher = await db.user.create({ data: { name: "Synthetic teacher", email: tag+"@example.test", role: "TEACHER", teacherProfile: { create: {} } } });
  const userIds = [teacher.id];
  try {
    const course = await db.course.create({ data: { teacherId: teacher.id, title: "Synthetic writing" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Synthetic unit" } });
    const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Synthetic lesson" } });
    const group = await db.group.create({ data: { teacherId: teacher.id, title: "Synthetic group" } });
    const task = await db.task.create({ data: { templateId: template.id, type: "essay", title: "Writing", section: "homework", content: "Write a sentence." } });
    const birthday = new Date("1990-04-04");
    async function pupil(index: number) {
      const user = await db.user.create({ data: { name: "Synthetic pupil " + index, email: tag+"-"+index+"@example.test", role: "STUDENT", lang: index ? "EN" : "RU" } });
      userIds.push(user.id);
      const student = await db.student.create({ data: { userId: user.id, teacherId: teacher.id, name: user.name, status: "ACTIVE", birthday } });
      return { user, student };
    }
    const a = await pupil(0), b = await pupil(1);
    const cards = (sid: string) => supportCards(db, teacher.id, [sid]);
    async function accept({ student, user }: typeof a, slotId: string, changed = true, exercise = task) {
      const key = exercise.type === "essay" ? "text" : "0";
      const payload: Prisma.InputJsonObject = key === "text" ? { text: "One" } :
        { val: { 0: "One" }, ...(exercise.type === "mark" ? { sel: { 0: 2 } } : {}) };
      const lesson = await db.lessonInstance.create({
        data: { teacherId: teacher.id, studentId: student.id, groupId: group.id, slotId, templateId: template.id,
          startsAt: new Date(), status: "DONE", finishedAt: new Date(), homework: { create: { taskIds: [exercise.id], manual: true } },
          answers: { create: [{ taskId: exercise.id, studentId: student.id, payload, status: "NEEDS_REVIEW" }] } },
      });
      const feedback = { [exercise.id]: { correct: false, note: "Revise", fields: { [key]: { text: "One", spans: [] } } } };
      assert.equal((await changeWritingHomework(lesson.id, teacher, { type: "return", version: 0, feedback, allowMissing: false })).status, 200);
      const visible = async () => (await cards(student.id)).get(student.id)?.lessonId === lesson.id;
      assert.equal(await visible(), false);
      const revision = { type: "revision" as const, taskId: exercise.id, values: { [key]: changed ? "Two" : "One" } };
      assert.equal((await changeWritingHomework(lesson.id, user, { ...revision, version: 1, submit: false })).status, 200);
      assert.equal(await visible(), false);
      assert.equal((await changeWritingHomework(lesson.id, user, { ...revision, version: 2, submit: true })).status, 200);
      assert.equal(await visible(), false);
      assert.equal((await changeWritingHomework(lesson.id, teacher, { type: "accept", version: 3, feedback: {} })).status, 200);
      return lesson;
    }
    await accept(a, randomUUID(), false);
    assert.equal((await cards(a.student.id)).size, 0);
    const lesson = await accept(a, tag);
    await accept(b, tag);
    const ids = [a.student.id, b.student.id];
    const both = await supportCards(db, teacher.id, ids);
    assert.equal(both.size, 2);
    const ca = both.get(ids[0])!, cb = both.get(ids[1])!;
    assert.notEqual(ca.id, cb.id);
    assert.equal(cb.lang, "EN");
    assert.equal((await supportCards(db, teacher.id, ids, Date.now()+supportWeek)).size, 0);
    for (const value of [null, new Date()]) {
      await db.student.update({ where: { id: ids[0] }, data: { birthday: value } });
      assert.equal((await cards(ids[0])).size, 0);
    }
    await db.student.update({ where: { id: ids[0] }, data: { birthday } });
    await db.task.update({ where: { id: task.id }, data: { options: { exam: true } } });
    assert.equal((await supportCards(db, teacher.id, ids)).size, 0);
    await db.task.update({ where: { id: task.id }, data: { options: {} } });
    assert.equal(await decideSupport(teacher.id, ids[1], ca.id, "show"), null);
    assert.equal(await decideSupport(b.user.id, ids[0], ca.id, "show"), null);
    for (const card of [ca, cb]) {
      const sid = card === ca ? ids[0] : ids[1];
      assert.ok(await decideSupport(teacher.id, sid, card.id, "show"));
      assert.ok(await decideSupport(teacher.id, sid, card.id, "later"));
      for (const profile of [undefined, sid]) {
        const rows = await momentsFor(teacher.id, "UTC", profile);
        assert.equal(rows.filter(row => row.id === card.id && row.support?.later).length, 1);
        if (profile) assert.ok(rows.every(row => row.studentId === profile));
      }
    }
    assert.ok(await decideSupport(teacher.id, ids[1], cb.id, "hide"));
    await accept(b, randomUUID());
    assert.equal((await cards(ids[1])).size, 0);
    // A later result is still eligible after the cooldown. The hidden one stays closed.
    await db.studentEvent.update({ where: { id: cb.id }, data: { createdAt: new Date(Date.now() - supportWeek - 1000) } });
    const another = (await cards(ids[1])).get(ids[1]);
    assert.ok(another && another.id !== cb.id);
    assert.ok((await homeworkSupportFacts(teacher.id, ids[1]))[0].hiddenAt);
    const countNotices = () => db.notification.count({ where: { userId: { in: userIds }, kind: "award" } });
    assert.equal(await countNotices(), 0);
    const give = () => decideSupport(teacher.id, ids[0], ca.id, { name: "Synthetic", why: "Private", external: false });
    const source = { lessonInstanceId: lesson.id, taskId: task.id };
    await db.answer.updateMany({ where: source, data: { shownToStudent: false } });
    assert.equal(await give(), null);
    await db.answer.updateMany({ where: source, data: { shownToStudent: true } });
    assert.equal((await Promise.all([give(), give()])).filter(Boolean).length, 1);
    assert.equal(await give(), null);
    assert.equal(await countNotices(), 1);
    assert.equal(await db.delivery.count({ where: { userId: { in: userIds } } }), 0);
    assert.equal(await db.awardTemplate.count({ where: { teacherId: teacher.id } }), 0);
    assert.equal((await cards(ids[0])).size, 0);
    const facts = await homeworkSupportFacts(teacher.id, ids[0]);
    assert.equal(facts.length, 1);
    assert.ok(facts[0].confirmedAt);
    assert.ok(!JSON.stringify(facts).includes("Private"));
    assert.equal((await supportLinks(b.user, [ca])).size, 0);
    assert.equal((await supportLinks(teacher, [ca])).size, 0);
    assert.equal((await supportLinks(a.user, [ca])).get(ca.id), homeworkComparisonUrl(lesson.id, task.id, 0));
    await db.homework.updateMany({ where: { lessonInstanceId: lesson.id }, data: { manual: false } });
    await db.task.update({ where: { id: task.id }, data: { hidden: true } });
    assert.equal((await supportLinks(a.user, [ca])).size, 0);
    await db.task.update({ where: { id: task.id }, data: { hidden: false } });
    const otherTeacher = await db.user.create({ data: { name: "Other", email: tag+"-other@example.test", role: "TEACHER", teacherProfile: { create: {} } } });
    userIds.push(otherTeacher.id);
    await db.student.update({ where: { id: ids[0] }, data: { teacherId: otherTeacher.id } });
    assert.equal((await supportLinks(a.user, [ca])).size, 0);
    await db.student.update({ where: { id: ids[0] }, data: { teacherId: teacher.id } });
    const host = await db.lessonInstance.findFirstOrThrow({ where: { teacherId: teacher.id, slotId: tag }, orderBy: { id: "asc" } });
    const restore = host.live as Prisma.InputJsonObject;
    await db.lessonInstance.update({ where: { id: host.id }, data: { live: { ...restore, timer: { left: 10 } } } });
    assert.equal((await supportLinks(a.user, [ca])).size, 0);
    await recordSupportComparison(a.user, ca);
    await db.lessonInstance.update({ where: { id: host.id }, data: { live: restore } });
    assert.equal((await supportLinks(a.user, [ca])).size, 1);
    await recordSupportComparison(b.user, ca);
    await recordSupportComparison(a.user, { ...ca, generation: 1 });
    assert.equal((await homeworkSupportFacts(teacher.id, ids[0]))[0].comparisonOpenedAt, undefined);
    await recordSupportComparison(a.user, ca);
    const opened = (await homeworkSupportFacts(teacher.id, ids[0]))[0].comparisonOpenedAt;
    assert.ok(opened);
    await recordSupportComparison(a.user, ca);
    assert.equal((await homeworkSupportFacts(teacher.id, ids[0]))[0].comparisonOpenedAt, opened);
    await db.homework.updateMany({ where: { lessonInstanceId: lesson.id }, data: { removedTaskIds: [task.id] } });
    assert.equal((await supportLinks(a.user, [ca])).size, 0);
    const audio = await pupil(3);
    const speech = await db.task.create({ data: { templateId: template.id, type: "record", title: "Record", section: "homework", content: "Read a sentence." } });
    const instance = await db.lessonInstance.create({ data: { teacherId: teacher.id, studentId: audio.student.id,
      templateId: template.id, startsAt: new Date(), status: "DONE", finishedAt: new Date(),
      homework: { create: { taskIds: [speech.id], manual: true } } } });
    const file = (letter: string) => "/api/class/" + instance.id + "/recording/" + letter.repeat(24) + ".webm";
    const prior = { recording: file("a"), review: { ok: false, at: new Date(Date.now()-10000).toISOString() }, at: new Date(Date.now()-5000).toISOString() };
    await db.lessonInstance.update({ where: { id: instance.id }, data: { live: {
      homeworkWritingV1: { version: 1, exercises: {}, previousRecordings: { [speech.id]: [prior] } },
    } } });
    const recorded = await db.answer.create({ data: { lessonInstanceId: instance.id, studentId: audio.student.id,
      taskId: speech.id, status: "DRAFT", payload: { recording: file("b"), hwDraft: true } } });
    assert.equal((await cards(audio.student.id)).size, 0);
    assert.ok(await homeworkAttempt(instance.id, audio.user, { type: "hwSubmit", generation: 0, taskId: speech.id, value: file("b") }));
    assert.equal((await cards(audio.student.id)).size, 0);
    await db.answer.update({ where: { id: recorded.id }, data: { status: "REVIEWED", teacherReview: { ok: true, at: new Date().toISOString() } } });
    // Upload alone also updates lastAction. Do not infer a resubmission from this or an earlier cycle.
    const submitted = (await db.lessonInstance.findUniqueOrThrow({ where: { id: instance.id } })).live as Prisma.InputJsonObject;
    const speechKey = milestoneId(speech.id, 0);
    const marks = milestones(submitted)[speechKey];
    assert.ok(marks.resubmitted && marks.resubmitted === marks.lastAction);
    for (const resubmitted of [undefined, Date.parse(prior.at) - 1, Date.now() + 60_000]) {
      const live = { ...submitted, [milestonesKey]: { [speechKey]: { ...marks, resubmitted } } };
      await db.lessonInstance.update({ where: { id: instance.id }, data: { live } });
      assert.equal((await cards(audio.student.id)).size, 0, "Speaking needs explicit resubmission in the current revision");
    }
    await db.lessonInstance.update({ where: { id: instance.id }, data: { live: submitted } });
    const ac = (await cards(audio.student.id)).get(audio.student.id);
    assert.ok(ac);
    assert.ok(await decideSupport(teacher.id, audio.student.id, ac.id, "show"));
    assert.ok(await decideSupport(teacher.id, audio.student.id, ac.id, { name: "Synthetic", why: "Private", external: false }));
    assert.equal((await supportLinks(audio.user, [ac])).get(ac.id), homeworkComparisonUrl(instance.id, speech.id, 0));
    await db.answer.update({ where: { id: recorded.id }, data: { payload: { recording: file("a") } } });
    assert.equal((await supportLinks(audio.user, [ac])).size, 0);
    const c = await pupil(2);
    await accept(c, randomUUID());
    const pending = (await cards(c.student.id)).get(c.student.id)!;
    assert.ok(await decideSupport(teacher.id, c.student.id, pending.id, "show"));
    process.env.HOMEWORK_CHEERS = "off";
    assert.equal((await cards(c.student.id)).size, 0);
    assert.equal(await decideSupport(teacher.id, c.student.id, pending.id, { name: "Synthetic", why: "Private", external: true }), null);
    assert.equal((await supportCards(db, teacher.id, ids)).size, 0);
    const awards = await db.award.findMany({ where: { teacherId: teacher.id } });
    assert.equal(awards.length, 2);
    assert.ok(awards[0].kind === "cheer" && !awards[0].pinned && !awards[0].onMain);
    // A legacy translation can look reviewed in the timeline without a published teacher decision.
    const arrow = await db.task.create({ data: { templateId: template.id, type: "translate", title: "Translate",
      section: "homework", content: "Раз → One" } });
    const returnedAt = new Date(Date.now() - 5000).toISOString();
    const legacy = await db.lessonInstance.create({ data: { teacherId: teacher.id, studentId: ids[0],
      templateId: template.id, startsAt: new Date(), status: "DONE", finishedAt: new Date(),
      live: { homeworkWritingV1: { version: 3, acceptedRows: { [arrow.id]: { 0: "Uno" } }, exercises: {
        [arrow.id]: { state: "accepted", attempts: [{ returnedAt, feedback: { correct: false, fields: {} }, values: { 0: "Oen" } }] },
      } } }, homework: { create: { taskIds: [arrow.id], manual: true } },
      answers: { create: [{ studentId: ids[0], taskId: arrow.id, status: "NEEDS_REVIEW", payload: { val: { 0: "Uno" } } }] } } });
    const target = { lessonId: legacy.id, taskId: arrow.id, generation: 0 };
    const key = { id: supportId(legacy.id, ids[0], arrow.id, 0, returnedAt), studentId: ids[0], teacherId: teacher.id };
    await db.studentEvent.create({ data: { ...key, doneAt: new Date(), day: returnedAt.slice(0, 10),
      text: JSON.stringify({ ...target, later: false, confirmedAt: Date.now() }) } });
    await db.award.create({ data: { ...key, name: "Synthetic", kind: "cheer", icon: "heart", color: "rose" } });
    const [display] = await homeworkFor({ studentId: ids[0] }, [legacy.id]);
    assert.equal(display.lesson.answers[0].status, "REVIEWED");
    assert.equal(display.lesson.answers[0].teacherReview, null);
    assert.equal((await supportLinks(a.user, [key])).size, 0);
    await recordSupportComparison(a.user, target);
    assert.equal((await homeworkSupportFacts(teacher.id, ids[0])).find(f => f.id === key.id)?.comparisonOpenedAt, undefined);
    // Only the configured, mutually linked demo can see or act on a suggestion.
    const sid = c.student.id;
    const mode = "pair:" + createHash("sha256").update(teacher.id + ":" + sid).digest("hex");
    const grant = (external = false) => decideSupport(teacher.id, sid, pending.id, { name: "Synthetic", why: "Private", external });
    const linkTeacher = (linkedUserId: string | null) => db.user.update({ where: { id: teacher.id }, data: { linkedUserId } });
    await linkTeacher(c.user.id);
    await db.user.update({ where: { id: c.user.id }, data: { linkedUserId: teacher.id } });
    process.env.HOMEWORK_CHEERS = mode;
    assert.equal((await cards(sid)).size, 0, "a linked non-demo account is not eligible");
    assert.equal(await grant(), null);
    await db.user.update({ where: { id: c.user.id }, data: { email: demoEmail(tag) } });
    for (const invalid of ["", "off", "pair:", mode.slice(0, -1), mode + " ", "pair:" + "0".repeat(64)]) {
      process.env.HOMEWORK_CHEERS = invalid;
      assert.equal((await cards(sid)).size, 0);
      assert.equal(await grant(), null);
    }
    process.env.HOMEWORK_CHEERS = mode;
    const scoped = await supportCards(db, teacher.id, [ids[1], sid]);
    assert.deepEqual([...scoped.keys()], [sid]);
    assert.equal(scoped.get(sid)?.allowExternal, false);
    assert.equal((await cards(ids[1])).size, 0);
    for (const action of ["show", "later", "hide"] as const) {
      assert.equal(await decideSupport(teacher.id, ids[1], another.id, action), null);
    }
    assert.equal(await decideSupport(otherTeacher.id, sid, pending.id, "show"), null);
    assert.ok(await decideSupport(teacher.id, sid, pending.id, "show"));
    assert.ok(await decideSupport(teacher.id, sid, pending.id, "later"));
    await linkTeacher(null);
    assert.equal((await cards(sid)).size, 0);
    assert.equal(await grant(), null, "link was removed after preview");
    await linkTeacher(c.user.id);
    assert.equal(await grant(true), null, "external delivery is forbidden even on a direct request");
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${c.user.id} FOR UPDATE`;
      assert.equal(await grant(), null, "skip a busy account rather than grant across a possible unlink");
    });
    const result = await Promise.all([grant(), grant()]);
    assert.equal(result.filter(Boolean).length, 1);
    assert.ok(result.every(r => !r?.notice));
    process.env.HOMEWORK_CHEERS = "off";
    assert.equal(await db.award.count({ where: { id: pending.id, studentId: sid } }), 1);
    assert.equal(await db.notification.count({ where: { userId: c.user.id, kind: "award" } }), 1);
    assert.equal(await db.delivery.count({ where: { userId: c.user.id } }), 0);
    assert.equal((await supportLinks(c.user, [pending])).size, 1);
    assert.equal((await supportLinks(b.user, [pending])).size, 0);
    process.env.HOMEWORK_CHEERS = "on";
    // Material slots use the same return/resubmit/accept path as other written work.
    for (const [index, type] of ["text", "video", "audio", "link", "mark", "vocab", "wordset"].entries()) {
      const learner = await pupil(10 + index);
      const sid = learner.student.id;
      const material = await db.task.create({ data: { templateId: template.id, type, title: type,
        section: "homework", content: "Read a sentence.", options: { answer: true } } });
      const revised = await accept(learner, randomUUID(), true, material);
      const card = (await cards(sid)).get(sid);
      assert.ok(card, type);
      assert.equal(card.lessonId, revised.id, type);
      assert.ok(await decideSupport(teacher.id, sid, card.id, "show"));
      const grant = () => decideSupport(teacher.id, sid, card.id, { name: "Synthetic", why: "Private", external: false });
      await db.task.update({ where: { id: material.id }, data: { options: { answer: false } } });
      assert.equal((await cards(sid)).size, 0, type);
      assert.equal(await grant(), null, type);
      await db.task.update({ where: { id: material.id }, data: { options: { answer: true } } });
      assert.ok(await grant(), type);
      assert.equal((await supportLinks(learner.user, [card])).get(card.id), homeworkComparisonUrl(revised.id, material.id, 0), type);
      assert.equal((await supportLinks(a.user, [card])).size, 0, type);
    }
    assert.equal(await db.delivery.count({ where: { userId: { in: userIds } } }), 0);
    console.log("P3 material revisions, stale grants and private comparison links OK");
    console.log("P3 isolated demo, stale link, in-app only and disabled mode OK");
    console.log("P3 rules, group isolation, publication, limits, decisions and duplicate requests OK");
  } finally {
    await db.lessonInstance.deleteMany({ where: { teacherId: teacher.id } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.$disconnect();
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
