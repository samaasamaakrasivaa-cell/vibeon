import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { changeWritingHomework } from "../src/lib/homework-writing-server";
import { momentsFor } from "../src/lib/teacher/moments";
import { decideSupport, homeworkSupportFacts, supportCards } from "../src/lib/teacher/homework-support";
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
    async function accept({ student, user }: typeof a, slotId: string, changed = true) {
      const lesson = await db.lessonInstance.create({
        data: { teacherId: teacher.id, studentId: student.id, groupId: group.id, slotId, templateId: template.id,
          startsAt: new Date(), status: "DONE", finishedAt: new Date(), homework: { create: { taskIds: [task.id], manual: true } },
          answers: { create: [{ taskId: task.id, studentId: student.id, payload: { text: "One" }, status: "NEEDS_REVIEW" }] } },
      });
      const feedback = { [task.id]: { correct: false, note: "Revise", fields: { text: { text: "One", spans: [] } } } };
      assert.equal((await changeWritingHomework(lesson.id, teacher, { type: "return", version: 0, feedback, allowMissing: false })).status, 200);
      const visible = async () => (await cards(student.id)).get(student.id)?.lessonId === lesson.id;
      assert.equal(await visible(), false);
      const revision = { type: "revision" as const, taskId: task.id, values: { text: changed ? "Two" : "One" } };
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
    const c = await pupil(2);
    await accept(c, randomUUID());
    const pending = (await cards(c.student.id)).get(c.student.id)!;
    assert.ok(await decideSupport(teacher.id, c.student.id, pending.id, "show"));
    process.env.HOMEWORK_CHEERS = "off";
    assert.equal((await cards(c.student.id)).size, 0);
    assert.equal(await decideSupport(teacher.id, c.student.id, pending.id, { name: "Synthetic", why: "Private", external: true }), null);
    assert.equal((await supportCards(db, teacher.id, ids)).size, 0);
    const awards = await db.award.findMany({ where: { teacherId: teacher.id } });
    assert.equal(awards.length, 1);
    assert.ok(awards[0].kind === "cheer" && !awards[0].pinned && !awards[0].onMain);
    console.log("P3 rules, group isolation, publication, limits, decisions and duplicate requests OK");
  } finally {
    await db.lessonInstance.deleteMany({ where: { teacherId: teacher.id } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.$disconnect();
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
