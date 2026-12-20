import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkTimeline } from "../src/lib/homework";
import { homeworkAttempt } from "../src/lib/homework-attempt";
import { changeHomeworkDiscussion, readHomeworkDiscussion } from "../src/lib/homework-discussion-server";
import { activity } from "../src/lib/homework-milestones";
import { readWritingWork } from "../src/lib/homework-writing";
import { hasLessonHelp, type TopicWork } from "../src/lib/class/lesson-discussion";
import { assignmentTopics, changeLessonDiscussion, lessonQueue, lessonTopic, topicCommand } from "../src/lib/class/lesson-discussion-server";
import { discussionContext } from "../src/lib/class/lesson-discussion-context";

async function check() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && !url.searchParams.has("host"), "Use isolated PostgreSQL");
  const tag = randomUUID();
  const teacher = await db.user.create({ data: {
    role: "TEACHER", name: "Synthetic T", email: tag + "@example.test", teacherProfile: { create: {} },
  } });
  const users = [teacher.id];
  try {
    const course = await db.course.create({ data: { teacherId: teacher.id, title: "Test course" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Test unit" } });
    const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Source" } });
    const next = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Next" } });
    const group = await db.group.create({ data: { teacherId: teacher.id, title: "Test group" } });
    const addTask = (type: string, content: string) => db.task.create({ data: {
      templateId: template.id, type, title: type, content, section: "homework", options: { teacherKey: "PRIVATE_KEY" },
    } });
    const translate = await addTask("translate", "Prompt A → A\nPrompt B → B");
    const gap = await addTask("gap", "Read [this] or [that].");
    const speech = await addTask("record", "Describe the picture.");
    const tasks = [translate.id, gap.id, speech.id];
    const date = (delta: number) => new Date(Date.now() + delta * 86_400_000);
    const student = async (label: string) => {
      const pupil = await db.user.create({ data: { role: "STUDENT", name: label, email: tag + label + "@example.test" } });
      users.push(pupil.id);
      const record = await db.student.create({ data: { userId: pupil.id, teacherId: teacher.id, name: label, status: "ACTIVE",
        groups: { create: { groupId: group.id } }, privateNote: "PRIVATE_NOTE" } });
      const base = { teacherId: teacher.id, studentId: record.id, groupId: group.id };
      const lesson = await db.lessonInstance.create({ data: { ...base, slotId: tag, status: "DONE", startsAt: date(-1),
        templateId: template.id, live: { homeworkBatchesV1: [{ id: tag, taskIds: [translate.id] }] }, homework: { create: { taskIds: tasks, manual: true } } } });
      return { pupil, record, lesson, base };
    };
    const a = await student("A"), b = await student("B");
    const id = a.lesson.id;
    const target = { taskId: translate.id, row: "1" };
    const ask = { type: "help", id: randomUUID(), taskId: translate.id, item: 2, generation: 0, text: "Question?" } as const;
    const goal = { type: "goal" as const, id: randomUUID(), taskIds: tasks.slice(0, 2), text: "Discuss the two phrases.",
      generations: { [translate.id]: 0, [gap.id]: 0 }, goalVersions: { [translate.id]: 0, [gap.id]: 0 } };
    assert(!topicCommand.safeParse({ ...ask, item: -1 }).success);
    assert(!topicCommand.safeParse({ ...goal, text: "" }).success);
    assert(!topicCommand.safeParse({ ...ask, text: "X".repeat(241) }).success);
    assert.equal((await changeLessonDiscussion(id, b.pupil, ask)).status, 404);
    assert.equal((await changeLessonDiscussion(id, a.pupil, goal)).status, 403);
    assert.equal((await changeLessonDiscussion(id, teacher, ask)).status, 403);
    assert.equal((await changeLessonDiscussion(id, teacher, { ...goal, generations: { ...goal.generations, [gap.id]: 1 } })).status, 409);
    assert.deepEqual((await assignmentTopics(id, a.pupil))?.goals, {});
    assert.equal((await changeLessonDiscussion(id, teacher, goal)).status, 200);
    assert.equal((await changeLessonDiscussion(id, teacher, goal)).status, 200);
    const stale = { ...goal, id: randomUUID(), text: "Stale edit", goalVersions: { [translate.id]: 1, [gap.id]: 0 } };
    assert.equal((await changeLessonDiscussion(id, teacher, stale)).status, 409);
    assert.deepEqual((await assignmentTopics(id,teacher))?.goalVersions, { [translate.id]: 1, [gap.id]: 1 });
    assert.equal((await changeLessonDiscussion(id, a.pupil, { ...ask, generation: 1 })).status, 409);
    assert.equal((await changeLessonDiscussion(id, a.pupil, { ...ask, item: 5 })).status, 400);
    const sends = await Promise.all([1, 2].map(() => changeLessonDiscussion(id, a.pupil, ask)));
    assert.equal(sends.filter(r => "changed" in r).length, 1);
    assert.equal((await changeLessonDiscussion(id, a.pupil, { ...ask, text: "Different" })).status, 409);
    const live = async () => (await db.lessonInstance.findUniqueOrThrow({ where: { id } })).live;
    assert.ok(hasLessonHelp(readWritingWork(await live()), translate.id));
    assert.ok(activity(await live(), translate.id, 0).help);
    assert.ok((await homeworkTimeline(a.base))[0]?.steps.find(step => step.id === translate.id)?.help);
    const saved = async () => (readWritingWork(await live()) as TopicWork).lessonDiscussionV1!;
    const asked = (await saved()).find(t => t.request === ask.id)!;
    assert.equal(asked.batch, tag);
    assert.equal(asked.resolvedAt, undefined);
    const gapContext = discussionContext(id, gap, readWritingWork(await live()), undefined, 0);
    assert.equal(gapContext?.prompt, "Read (1) ___ or (2) ___.");
    assert.equal(await db.answer.count({ where: { lessonInstanceId: id } }), 0);
    assert.equal((await readHomeworkDiscussion(id, teacher, target))?.messages.length, 1);
    assert.equal(await readHomeworkDiscussion(id, b.pupil, target), null);
    assert.equal(await assignmentTopics(id, b.pupil), null);
    assert.deepEqual((await assignmentTopics(b.lesson.id, b.pupil))?.goals, {});
    assert.deepEqual((await assignmentTopics(id, a.pupil))?.goals, { [translate.id]: goal.text, [gap.id]: goal.text });
    assert.equal((await changeHomeworkDiscussion(id, teacher, { ...target, type: "send", id: randomUUID(), text: "Hint" })).status, 200);
    const book = { type: "hwBookmark" as const, taskId: translate.id, generation: 0, on: true };
    assert.ok(await homeworkAttempt(id, a.pupil, book));
    const mark = { type: "help" as const, id: randomUUID(), taskId: gap.id, item: 2, generation: 0 };
    assert.equal((await changeLessonDiscussion(id, a.pupil, mark)).status, 200);

    const later = (scope: typeof a.base, day: number) => db.lessonInstance.create({ data: {
      ...scope, slotId: tag + day, templateId: next.id, startsAt: date(day),
    } });
    const first = await later(a.base, 1);
    const second = await later(a.base, 2);
    const secondB = await later(b.base, 2);
    const individual = await db.lessonInstance.create({ data: {
      teacherId: teacher.id, studentId: a.record.id, startsAt: date(1), templateId: next.id,
    } });
    const queue = async (lesson: string) => (await lessonQueue(lesson, teacher))!.items;
    assert.equal((await queue(first.id)).length, 4);
    assert.equal((await queue(second.id)).length, 0);
    assert.equal((await queue(individual.id)).length, 0);
    assert.equal(await lessonQueue(second.id, b.pupil), null);
    await db.lessonInstance.update({ where: { id: first.id }, data: { movedFrom: first.startsAt, startsAt: date(3) } });
    assert.equal((await queue(secondB.id)).length, 4);
    assert.equal((await queue(first.id)).length, 0);
    await db.lessonInstance.update({ where: { id: first.id }, data: { status: "CANCELLED" } });
    assert.equal(await lessonQueue(first.id, teacher), null);
    const question = (await queue(second.id)).find(t => t.text === ask.text)!;
    const detail = await lessonTopic(id, teacher, question.id);
    assert.equal(detail?.context.prompt, "Prompt B");
    assert.equal(detail?.context.answer, "");
    assert.equal(detail?.context.comment, "Hint");
    assert.equal(await lessonTopic(id, a.pupil, question.id), null);
    assert.equal(await lessonTopic(b.lesson.id, teacher, question.id), null);
    assert.equal(await lessonTopic(id, { id: "another-teacher", role: "TEACHER" }, question.id), null);
    const resolve = { type: "resolve" as const, id: question.id };
    assert.equal((await changeLessonDiscussion(id, a.pupil, resolve)).status, 403);
    const closes = await Promise.all([1, 2].map(() => changeLessonDiscussion(id, teacher, resolve)));
    assert.equal(closes.filter(r => "changed" in r).length, 1);
    const closed = (await saved()).find(t => t.id === question.id)!;
    assert.ok(closed.resolvedAt && closed.resolvedAt <= Date.now());
    assert.equal(closed.context, undefined);
    assert.equal((await changeLessonDiscussion(id, teacher, resolve)).status, 200);
    assert.equal((await saved()).find(t => t.id === question.id)?.resolvedAt, closed.resolvedAt);
    assert.equal((await queue(second.id)).length, 3);
    assert.equal(await lessonTopic(id, teacher, question.id), null);
    assert.deepEqual((await assignmentTopics(id, a.pupil))?.resolved, [translate.id]);
    assert.ok(!hasLessonHelp(readWritingWork(await live()), translate.id));
    assert.ok(readWritingWork(await live()).bookmarks?.includes(translate.id));
    assert.equal(await db.answer.count({ where: { lessonInstanceId: id } }), 0);
    assert.equal(await db.award.count({ where: { studentId: a.record.id } }), 0);

    const record = (key: string) => `/api/class/${id}/recording/${key.repeat(24)}.webm`;
    const recording = await db.answer.create({ data: { lessonInstanceId: id, studentId: a.record.id, taskId: speech.id,
      payload: { recording: record("a") }, aiDraft: { comment: "PRIVATE_DRAFT" }, status: "NEEDS_REVIEW" } });
    const highlights = discussionContext(id, { ...speech, type: "text", content: "Highlight this", options: { markable: true } },
      readWritingWork(await live()), { ...recording, payload: { sel: { 1: 2 } } }, 0);
    assert.equal(highlights?.answer, "this");
    const request = { type: "help" as const, taskId: speech.id, generation: 0, id: randomUUID() };
    assert.equal((await changeLessonDiscussion(id, a.pupil, request)).status, 200);
    const audio = (await queue(second.id)).find(t => t.taskId === speech.id)!;
    await db.answer.update({ where: { id: recording.id }, data: { payload: { recording: record("b") } } });
    const snapshot = await lessonTopic(id, teacher, audio.id);
    assert.equal(snapshot?.file, "a".repeat(24) + ".webm");
    assert.ok(snapshot?.context.audio?.endsWith("?audio=" + audio.id));
    assert.doesNotMatch(JSON.stringify([snapshot?.context, await queue(second.id)]), /PRIVATE_|\.webm/);
    const archived = { history: { [speech.id]: [{ at: date(-3).toISOString(), answer: recording }] }, version: 1, exercises: {},
      previousRecordings: { [speech.id]: [{ at: date(-4).toISOString(), recording: record("c"), review: null }] } };
    assert.equal(discussionContext(id, speech, archived, undefined, 1, undefined, true)?.file, undefined);
    assert.equal(await lessonTopic(id, b.pupil, audio.id), null);
    await db.homework.update({ where: { lessonInstanceId: id }, data: { removedTaskIds: [speech.id] } });
    assert.equal(await lessonTopic(id, teacher, audio.id), null);
    assert.equal((await changeLessonDiscussion(id, teacher, { type: "resolve", id: audio.id })).status, 404);
    await db.student.update({ where: { id: a.record.id }, data: { status: "ARCHIVED" } });
    assert.equal(await assignmentTopics(id, teacher), null);
    assert.equal((await queue(secondB.id)).length, 0);
    console.log("Lesson discussion 06-07…09 OK");
  } finally {
    await db.lessonInstance.deleteMany({ where: { teacherId: teacher.id } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  }
}
void check().catch(error => { console.error(error); process.exitCode = 1; });
