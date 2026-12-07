import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { changeHomeworkDiscussion, readHomeworkDiscussion } from "../src/lib/homework-discussion-server";
import { changeWritingHomework, loadWritingHomework } from "../src/lib/homework-writing-server";
import { homeworkPendingReview } from "../src/lib/homework";
import { arrowHomeworkStatus } from "../src/lib/homework-arrow";
import { sendHomeworkReminder } from "../src/lib/homework-reminder";

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname), "Use isolated PostgreSQL");
  const tag = randomUUID();
  const teacher = await db.user.create({ data: {
    name: "Synthetic teacher", email: `${tag}-t@example.test`, role: "TEACHER", teacherProfile: { create: {} },
  } });
  const users = [teacher.id];
  try {
    const course = await db.course.create({ data: { teacherId: teacher.id, title: "Synthetic course" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Unit" } });
    const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Lesson" } });
    const group = await db.group.create({ data: { teacherId: teacher.id, title: "Synthetic group" } });
    const task = await db.task.create({ data: { templateId: template.id, type: "translate", section: "homework", title: "Translate",
      content: "Prompt A → A first sentence.\nPrompt B → A second sentence." } });
    const students = await Promise.all([0, 1].map(async (index) => {
      const pupil = await db.user.create({ data: { name: `Synthetic pupil ${index}`, email: `${tag}-${index}@example.test`, role: "STUDENT" } });
      users.push(pupil.id);
      const student = await db.student.create({ data: { userId: pupil.id, teacherId: teacher.id, name: pupil.name, status: "ACTIVE" } });
      const lesson = await db.lessonInstance.create({ data: { teacherId: teacher.id, studentId: student.id, groupId: group.id,
        slotId: tag, templateId: template.id, status: "DONE", startsAt: new Date(), finishedAt: new Date(),
        homework: { create: { taskIds: [task.id], manual: true } } } });
      const values = { "0": "A first sentence.", "1": index ? "A second sentence." : "A different sentence." };
      await db.answer.create({ data: { lessonInstanceId: lesson.id, studentId: student.id, taskId: task.id, status: "NEEDS_REVIEW",
        payload: { val: values, ...(index ? {} : { gnotes: { "1": "Earlier comment." } }) } } });
      return { pupil, lesson, values };
    }));
    const [a, b] = students;
    assert.equal(arrowHomeworkStatus(task, { val: b.values }), "AUTO_CHECKED");
    assert.equal(arrowHomeworkStatus(task, { val: a.values }), "NEEDS_REVIEW");
    assert.deepEqual((await homeworkPendingReview(teacher.id)).map(({ lesson }) => lesson.id), [a.lesson.id]);

    const target = { taskId: task.id, row: "1" };
    const first = { ...target, type: "send", id: randomUUID(), text: "Synthetic feedback. ".repeat(1_500).trim() } as const;
    const second = { ...target, type: "send", id: randomUUID(), text: "Two readings are possible.", correction: "A second sentence." } as const;
    assert.equal(await readHomeworkDiscussion(a.lesson.id, b.pupil, target), null);
    assert.deepEqual((await readHomeworkDiscussion(a.lesson.id, a.pupil, target))?.messages.map(({ text }) => text), ["Earlier comment."]);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, { ...first, row: "12" })).status, 404);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, first)).status, 200);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, first)).status, 200);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, second)).status, 200);
    let dialogue = await readHomeworkDiscussion(a.lesson.id, a.pupil, target);
    assert.equal(dialogue?.unread, 2);
    assert.equal(dialogue?.messages[1].text, first.text);
    assert.equal(dialogue?.messages[2].correction, second.correction);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, a.pupil, { ...target, type: "read", id: first.id })).status, 200);
    assert.equal((await readHomeworkDiscussion(a.lesson.id, a.pupil, target))?.unread, 1);
    const reply = { ...target, type: "send", id: randomUUID(), text: "Thank you." } as const;
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, a.pupil, reply)).status, 200);
    assert.equal((await changeHomeworkDiscussion(b.lesson.id, b.pupil, reply)).status, 403);
    assert.equal((await readHomeworkDiscussion(a.lesson.id, teacher, target))?.unread, 1);

    const mark = { ...target, type: "accept", answer: a.values["1"] } as const;
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, a.pupil, mark)).status, 403);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, { ...mark, answer: "Stale version." })).status, 409);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, mark)).status, 200);
    assert.equal((await homeworkPendingReview(teacher.id)).length, 0);
    for (const item of students) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const view = await loadWritingHomework(db, item.lesson.id, teacher);
        assert.equal((await changeWritingHomework(item.lesson.id, teacher, { type: "finish",
          version: view!.work.version, answerKey: view!.answerKey })).status, 200);
      }
      const notices = await db.notification.findMany({ where: { userId: item.pupil.id, kind: "feedback" } });
      assert.equal(notices.length, 1);
      assert.equal(notices[0].link, `/class/${item.lesson.id}?tab=homework`);
      assert.equal(notices[0].title.includes("Посмотри комментарии."), item === a);
    }
    dialogue = await readHomeworkDiscussion(a.lesson.id, a.pupil, target);
    assert.equal(dialogue?.messages.at(-1)?.text, "Thank you.");
    assert.equal((await readHomeworkDiscussion(b.lesson.id, b.pupil, target))?.messages.length, 0);

    const unfinished = await db.task.create({ data: { templateId: template.id, type: "transform", section: "homework", title: "Rewrite",
      content: "Prompt A | A → A first sentence.\nPrompt B | B" } });
    await db.homework.update({ where: { lessonInstanceId: a.lesson.id }, data: { taskIds: [task.id, unfinished.id] } });
    const student = await db.student.findUniqueOrThrow({ where: { userId: a.pupil.id } });
    await db.answer.create({ data: { lessonInstanceId: a.lesson.id, studentId: student.id, taskId: unfinished.id, status: "SUBMITTED",
      payload: { val: { "0": "A first sentence." } } } });
    assert.equal((await sendHomeworkReminder(a.lesson.id, a.pupil, unfinished.id)).status, 403);
    assert.equal((await sendHomeworkReminder(b.lesson.id, teacher, unfinished.id)).status, 404);
    assert.equal((await sendHomeworkReminder(a.lesson.id, teacher, task.id)).status, 409);
    const reminders = await Promise.all([sendHomeworkReminder(a.lesson.id, teacher, unfinished.id), sendHomeworkReminder(a.lesson.id, teacher, unfinished.id)]);
    assert.ok(reminders.every(({ status }) => status === 200));
    assert.equal(reminders.filter((result) => result.status === 200 && result.alreadySent).length, 1);
    const sent = await db.notification.findMany({ where: { userId: { in: [a.pupil.id, b.pupil.id] }, kind: "homework_reminder" }, include: { deliveries: true } });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].userId, a.pupil.id);
    assert.equal(sent[0].link, `/class/${a.lesson.id}?tab=homework&err=0#task-${unfinished.id}`);
    assert.equal(sent[0].deliveries.length, 0);
    console.log("Homework discussion and reminders: row verdict, long thread, group isolation, dashboard notices and concurrent sends OK");
  } finally {
    await db.lessonInstance.deleteMany({ where: { teacherId: teacher.id } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  }
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
