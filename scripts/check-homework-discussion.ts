import "./check-action-requirements";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ege38Source } from "../src/lib/homework-writing-publication";
import { readWritingWork } from "../src/lib/homework-writing";
import { builderRevision, acceptsBuilderRevision } from "../src/lib/tasks/builder-revision";
import { editEarlierHomeworkTask } from "../src/lib/teacher/edit-homework-task";
import { db } from "../src/lib/db";
import { changeHomeworkDiscussion, readHomeworkDiscussion } from "../src/lib/homework-discussion-server";
import { changeWritingHomework, loadWritingHomework } from "../src/lib/homework-writing-server";
import { sameAttempt } from "../src/lib/homework-notices";
import { homeworkFor, homeworkPendingReview, homeworkTimeline } from "../src/lib/homework";
import { arrowHomeworkStatus, reviewedArrowStatus } from "../src/lib/homework-arrow";
import { homeworkTaskDone } from "../src/lib/homework-review";
import { homeworkHints } from "../src/lib/homework-self-check";
import { ALL_TYPES, SAMPLE, TYPES } from "../src/lib/tasks/catalog";
import { sendHomeworkReminder } from "../src/lib/homework-reminder";

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname), "Use isolated PostgreSQL");
  for (const type of ALL_TYPES.filter(type => TYPES[type].checkable)) {
    const task = { id: type, type, content: SAMPLE[type] ?? "Apple — Fruit", options: {} };
    assert.equal(homeworkTaskDone(task, {}), false, type);
    assert.equal(homeworkTaskDone(task, { checked: true }), true, type);
    assert.equal(homeworkTaskDone(task, { checked: true, hwDraft: true }), false, type);
    assert.equal(homeworkTaskDone({ ...task, options: { checkMode: "instant" } }, { checked: true }), false, type);
    assert.ok(homeworkHints(task, { checked: true }).some(hint => hint.skipped && hint.text), type);
    assert.deepEqual(homeworkHints({ ...task, options: { noreveal: true } }, { checked: true }), []);
    assert.deepEqual(homeworkHints(task, { checked: false }), []);
  }
  const gap = { id: "gap", type: "gap", content: "One [A], two [B], three [C].", options: {} };
  const draft = { val: { "0:1": "A", "0:3": "X", "0:5": " " } };
  assert.deepEqual(homeworkHints(gap, { ...draft, checked: true }), [
    { index: 1, skipped: false, text: "B" }, { index: 2, skipped: true, text: "C" },
  ]);
  assert.equal(homeworkTaskDone(gap, { val: { ...draft.val, "0:5": "C" } }), false);
  assert.equal(homeworkTaskDone({ ...gap, type: "essay" }, { checked: true }), false);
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
      content: "Prompt A → A first sentence.\nPrompt B → A second sentence.\nPrompt C → A third sentence." } });
    const students = await Promise.all([0, 1].map(async (index) => {
      const pupil = await db.user.create({ data: { name: `Synthetic pupil ${index}`, email: `${tag}-${index}@example.test`, role: "STUDENT" } });
      users.push(pupil.id);
      const student = await db.student.create({ data: { userId: pupil.id, teacherId: teacher.id, name: pupil.name, status: "ACTIVE" } });
      const lesson = await db.lessonInstance.create({ data: { teacherId: teacher.id, studentId: student.id, groupId: group.id,
        slotId: tag, templateId: template.id, status: "DONE", startsAt: new Date(), finishedAt: new Date(),
        homework: { create: { taskIds: [task.id], manual: true } } } });
      const values = { "0": "A first sentence.", "1": index ? "A second sentence." : "A different sentence.",
        "2": index ? "A third sentence." : "Another response." };
      await db.answer.create({ data: { lessonInstanceId: lesson.id, studentId: student.id, taskId: task.id, status: "NEEDS_REVIEW",
        payload: { checked: true, val: values, ...(index ? {} : { gnotes: { "1": "Earlier comment." } }) } } });
      return { pupil, lesson, values };
    }));
    const [a, b] = students;
    assert.equal(arrowHomeworkStatus(task, { val: b.values }), "AUTO_CHECKED");
    assert.equal(arrowHomeworkStatus(task, { val: a.values }), "NEEDS_REVIEW");
    assert.deepEqual((await homeworkPendingReview(teacher.id)).map(({ lesson }) => lesson.id), [a.lesson.id]);
    const timeline = { teacherId: teacher.id, groupId: group.id };
    assert.deepEqual((await homeworkTimeline(timeline)).map(({ lesson }) => lesson.id).sort(), [a.lesson.id, b.lesson.id].sort());
    assert.deepEqual((await homeworkTimeline({ ...timeline, studentId: a.lesson.studentId })).map(({ lesson }) => lesson.id), [a.lesson.id]);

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
    const undo = { ...mark, type: "undo-accept" } as const;
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, a.pupil, mark)).status, 403);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, { ...mark, answer: "Stale version." })).status, 409);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, { ...undo, row: "0", answer: a.values["0"] })).status, 409);
    const last = { ...mark, row: "2", answer: a.values["2"] };
    assert.equal((await homeworkPendingReview(teacher.id)).length, 1, "one mismatch remains");
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, last)).status, 200);
    assert.equal((await homeworkPendingReview(teacher.id)).length, 0, "key + correction + acceptance");
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, { ...last, type: "undo-accept" })).status, 200);
    assert.equal((await homeworkPendingReview(teacher.id)).length, 1, "undo on an unresolved answer reopens review");
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, last)).status, 200);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, mark)).status, 200);
    assert.equal((await homeworkPendingReview(teacher.id)).length, 0);
    const snapshot = () => loadWritingHomework(db, a.lesson.id, teacher);
    const beforeUndo = await snapshot();
    const reviewed = beforeUndo!.answerById.get(task.id)!;
    assert.equal(reviewed.status, "REVIEWED");
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, a.pupil, undo)).status, 403);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, b.pupil, undo)).status, 404);
    assert.equal((await changeHomeworkDiscussion(b.lesson.id, teacher, { ...undo, answer: b.values["1"] })).status, 409);
    const revised = { val: { ...a.values, "1": "Changed after the teacher opened the answer." } };
    const staleUndo = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${a.lesson.id} FOR UPDATE`;
      await tx.answer.update({ where: { id: reviewed.id }, data: { payload: revised } });
      return { result: changeHomeworkDiscussion(a.lesson.id, teacher, undo) };
    });
    assert.equal((await staleUndo.result).status, 409);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, { ...undo, answer: revised.val["1"] })).status, 409);
    await db.answer.update({ where: { id: reviewed.id }, data: { payload: { checked: true, val: a.values, gnotes: { "1": "Earlier comment." } } } });
    const canceled = await changeHomeworkDiscussion(a.lesson.id, teacher, undo);
    assert.ok(canceled.status === 200 && "graded" in canceled && canceled.graded);
    const afterUndo = await snapshot();
    assert.equal(afterUndo!.answerById.get(task.id)?.status, "REVIEWED", "undo does not revoke a separate correction");
    assert.deepEqual(afterUndo!.answerById.get(task.id)?.payload, reviewed.payload);
    assert.deepEqual(afterUndo!.work.acceptedRows?.[task.id], { "2": a.values["2"] });
    assert.deepEqual(afterUndo!.work.discussions, beforeUndo!.work.discussions);
    assert.deepEqual(afterUndo!.work.exercises, beforeUndo!.work.exercises);
    assert.equal((await homeworkPendingReview(teacher.id)).length, 0);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, undo)).status, 409);
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, mark)).status, 200);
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
    const beforePublishedUndo = await snapshot();
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, undo)).status, 200);
    const afterPublishedUndo = await snapshot();
    assert.deepEqual(afterPublishedUndo!.work.exercises, beforePublishedUndo!.work.exercises);
    assert.deepEqual(afterPublishedUndo!.answerById.get(task.id), beforePublishedUndo!.answerById.get(task.id));
    assert.deepEqual(afterPublishedUndo!.work.acceptedRows?.[task.id], { "2": a.values["2"] });
    assert.equal((await homeworkPendingReview(teacher.id)).length, 0);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, {
      type: "return", allowMissing: false, version: afterPublishedUndo!.work.version, answerKey: afterPublishedUndo!.answerKey,
      feedback: { [task.id]: { correct: false, note: "Synthetic revision feedback.",
        fields: Object.fromEntries(Object.entries(a.values).map(([row, text]) => [row, { text, spans: [] }])) } },
    })).status, 200);
    const beforeReturnedUndo = await snapshot();
    assert.equal(beforeReturnedUndo!.work.exercises[task.id].state, "returned");
    assert.equal((await changeHomeworkDiscussion(a.lesson.id, teacher, { ...undo, row: "2", answer: a.values["2"] })).status, 200);
    const afterReturnedUndo = await snapshot();
    assert.deepEqual(afterReturnedUndo!.work.exercises, beforeReturnedUndo!.work.exercises);
    assert.deepEqual(afterReturnedUndo!.answerById.get(task.id), beforeReturnedUndo!.answerById.get(task.id));
    assert.deepEqual(afterReturnedUndo!.work.acceptedRows?.[task.id], {});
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
    assert.equal((await sendHomeworkReminder(a.lesson.id, teacher, task.id)).status, 200);
    const reminders = await Promise.all([sendHomeworkReminder(a.lesson.id, teacher, unfinished.id), sendHomeworkReminder(a.lesson.id, teacher, unfinished.id)]);
    assert.ok(reminders.every(({ status }) => status === 200));
    assert.equal(reminders.filter((result) => result.status === 200 && result.alreadySent).length, 1);
    const sent = await db.notification.findMany({ where: { userId: { in: [a.pupil.id, b.pupil.id] }, kind: "homework_reminder" }, include: { deliveries: true } });
    assert.equal(sent.length, 2);
    sent.sort((x) => x.link?.endsWith(unfinished.id) ? -1 : 1);
    assert.equal(sent[0].userId, a.pupil.id);
    assert.ok(sent[0].link?.startsWith(`/class/${a.lesson.id}?tab=homework&err=0&generation=0`));
    assert.ok(sent[0].link?.endsWith("#task-" + unfinished.id));
    assert.equal(sent[0].deliveries.length, 0);
    // The report must match the reminder to the current return, even in the original generation.
    const [current] = await homeworkFor({ teacherId: teacher.id }, [a.lesson.id]);
    const revision = current.actions.find(step => step.id === task.id)!;
    assert.equal(revision.phase, "revision");
    assert.equal(revision.planVersion, 1);
    assert.ok(sameAttempt(sent[1].link, a.lesson.id, revision));
    assert.ok(!sameAttempt(sent[1].link, a.lesson.id, { ...revision, planVersion: 0 }));
    assert.ok(!sameAttempt(sent[1].link, a.lesson.id, { ...revision, planVersion: 2 }));
    assert.ok(!sameAttempt(sent[1].link, b.lesson.id, revision));
    assert.ok(sameAttempt(sent[0].link, a.lesson.id, current.actions.find(step => step.id === unfinished.id)!));
    for (const type of ["translate", "transform"]) {
      const exercise = await db.task.create({ data: { templateId: template.id, type, section: "homework", title: type,
        content: type === "translate" ? "A → First.\nB → Second." : "A | FIRST → First.\nB | SECOND → Second." } });
      await db.homework.update({ where: { lessonInstanceId: a.lesson.id }, data: { taskIds: [exercise.id, unfinished.id] } });
      const payload = { checked: true, val: { "0": "My first.", "1": "My second." } };
      const answer = await db.answer.create({ data: { lessonInstanceId: a.lesson.id, studentId: student.id, taskId: exercise.id,
        status: "NEEDS_REVIEW", payload } });
      const partial = { val: { "0": "My first.", "1": "  " }, hist: { "0": [{ v: "My first.", ok: false }] } };
      const checked = { ...partial, checked: true };
      assert.equal(homeworkTaskDone(exercise, partial), false);
      assert.equal(homeworkTaskDone(exercise, { val: payload.val }), false);
      assert.equal(homeworkTaskDone(exercise, checked), true);
      assert.equal(homeworkTaskDone(unfinished, checked), false, "no key for the unanswered row");
      assert.equal(arrowHomeworkStatus(exercise, checked), "AUTO_CHECKED");
      for (const [value, remaining] of [[partial, 2], [checked, 1], [{ ...checked, checked: false }, 2]] as const) {
        await db.answer.update({ where: { id: answer.id }, data: { payload: value } });
        const history = (await homeworkTimeline(timeline)).find(item => item.lesson.id === a.lesson.id)!;
        assert.deepEqual([history.remaining, history.needs], [remaining, 0]);
        assert.equal((await homeworkPendingReview(teacher.id)).length, 0);
        if (remaining === 1) assert.equal((await sendHomeworkReminder(a.lesson.id, teacher, exercise.id)).status, 409);
        assert.deepEqual((await db.answer.findUniqueOrThrow({ where: { id: answer.id } })).payload, value);
      }
      await db.answer.update({ where: { id: answer.id }, data: { payload } });
      const correct = { taskId: exercise.id, row: "0", type: "send", text: "", id: randomUUID(), correction: "First.", answer: "My first." } as const;
      const send = (command: Parameters<typeof changeHomeworkDiscussion>[2]) => changeHomeworkDiscussion(a.lesson.id, teacher, command);
      assert.equal((await send({ ...correct, answer: "Stale" })).status, 409);
      assert.equal((await changeHomeworkDiscussion(a.lesson.id, a.pupil, correct)).status, 403);
      assert.equal((await send(correct)).status, 200);
      assert.equal((await send({ ...correct, id: randomUUID(), row: "1", correction: undefined, text: "Think again." })).status, 200);
      assert.equal((await homeworkPendingReview(teacher.id)).length, 1);
      const final = { ...correct, row: "1", id: randomUUID(), answer: "My second.", correction: "Second." };
      const result = await send(final);
      assert.ok(result.status === 200 && result.graded && result.sent);
      const repeat = await send(final);
      assert.ok(repeat.status === 200 && !repeat.sent);
      const saved = await snapshot();
      assert.equal(saved!.answerById.get(exercise.id)?.status, "REVIEWED");
      assert.deepEqual(saved!.answerById.get(exercise.id)?.payload, payload);
      assert.equal(saved!.work.acceptedRows?.[exercise.id], undefined);
      const accept = { type: "accept", row: "1", taskId: exercise.id, answer: final.answer } as const;
      assert.equal((await send(accept)).status, 200);
      const replay = await send(final);
      assert.ok(replay.status === 200 && !replay.sent, "replaying a correction cannot undo a later acceptance");
      assert.equal((await snapshot())!.work.acceptedRows?.[exercise.id]?.["1"], final.answer);
      assert.equal((await send({ ...final, id: randomUUID(), text: "Check the verb." })).status, 200);
      const changed = (await snapshot())!;
      assert.equal(changed.work.acceptedRows?.[exercise.id]?.["1"], undefined);
      assert.equal(changed.work.discussions?.[exercise.id]?.["1"].messages.at(-1)?.text, "Check the verb.");
      assert.deepEqual(changed.answerById.get(exercise.id), saved!.answerById.get(exercise.id));
      // Older records have the same corrections but an outdated persisted status.
      await db.answer.update({ where: { id: answer.id }, data: { status: "NEEDS_REVIEW" } });
      assert.equal((await homeworkPendingReview(teacher.id)).length, 0);
      const entry = (await homeworkTimeline(timeline)).find(item => item.lesson.id === a.lesson.id)!;
      assert.deepEqual([entry.state, entry.remaining, entry.needs], ["partial", 1, 0]);
      const thread = saved!.work.discussions![exercise.id]["1"];
      thread.attemptStart = thread.messages.length;
      assert.equal(reviewedArrowStatus(exercise, payload, saved!.work), "NEEDS_REVIEW");
    }
    // The classroom shows an earlier lesson task as "homework" with no rubric.
    // Edit its text without moving it or dropping work from the original assignment.
    const earlier = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Previous lesson" } });
    const essay = await db.task.create({ data: { templateId: earlier.id, section: "lesson", rubricId: "writing",
      order: 4, type: "essay", title: "First title", content: "Topic" } });
    const assignment = await db.homework.update({ where: { lessonInstanceId: a.lesson.id }, data: { extraTaskIds: [essay.id] } });
    const draft = await db.answer.create({ data: { lessonInstanceId: a.lesson.id, studentId: student.id, taskId: essay.id,
      payload: { text: "Draft" }, teacherReview: { text: "Feedback" } } });
    const edit = { type: "essay", title: "New title", content: "Edited topic", options: { limitWords: 120 } };
    const save = () => editEarlierHomeworkTask(teacher.id, a.lesson.id, earlier.id, essay.id, edit);
    assert.equal(await editEarlierHomeworkTask(teacher.id, b.lesson.id, earlier.id, essay.id, edit), false);
    assert.equal(await editEarlierHomeworkTask(a.pupil.id, a.lesson.id, earlier.id, essay.id, edit), false);
    assert.equal(await editEarlierHomeworkTask(teacher.id, a.lesson.id, template.id, essay.id, edit), false);
    assert.equal(await editEarlierHomeworkTask(teacher.id, a.lesson.id, earlier.id, essay.id, { ...edit, type: "text" }), false);
    assert.deepEqual(await db.task.findUnique({ where: { id: essay.id } }), essay);
    assert.equal(await save(), true);
    const revisedEssay = await db.task.findUniqueOrThrow({ where: { id: essay.id } });
    const essayVersion = builderRevision(revisedEssay.options);
    assert.ok(essayVersion);
    assert.deepEqual(revisedEssay, { ...essay, ...edit, options: { ...edit.options, builderRevision: essayVersion } });
    assert.equal(acceptsBuilderRevision(revisedEssay.options, undefined), false);
    assert.equal(acceptsBuilderRevision(revisedEssay.options, essayVersion), true);
    assert.equal(await save(), true);
    assert.deepEqual(await db.task.findUnique({ where: { id: essay.id } }), revisedEssay);
    assert.deepEqual(await db.answer.findUnique({ where: { id: draft.id } }), draft);
    assert.deepEqual(await db.homework.findUnique({ where: { id: assignment.id } }), assignment);
    const gradedEssay = await db.answer.create({ data: { lessonInstanceId: b.lesson.id, studentId: b.lesson.studentId!,
      taskId: essay.id, status: "REVIEWED", payload: { text: "Submitted by another student" } } });
    const work = readWritingWork({});
    const source = ege38Source(work, { ...essay, ...edit }, gradedEssay);
    assert.ok(source);
    assert.equal(await editEarlierHomeworkTask(teacher.id, a.lesson.id, earlier.id, essay.id, { ...edit, content: "Changed" }), "protected");
    assert.equal(await editEarlierHomeworkTask(teacher.id, a.lesson.id, earlier.id, essay.id, { ...edit, title: "Fixed typo" }), true);
    const typoFixed = await db.task.findUniqueOrThrow({ where: { id: essay.id } });
    assert.equal(ege38Source(work, typoFixed, gradedEssay), source);
    assert.ok(builderRevision(typoFixed.options));
    assert.notEqual(builderRevision(typoFixed.options), essayVersion);
    assert.equal(acceptsBuilderRevision(typoFixed.options, essayVersion), false);
    assert.deepEqual(await db.answer.findUnique({ where: { id: draft.id } }), draft);
    assert.deepEqual(await db.answer.findUnique({ where: { id: gradedEssay.id } }), gradedEssay);
    const rows = await db.task.create({ data: { templateId: earlier.id, section: "homework", type: "gap",
      title: "Complete", content: "One [word] and [another]", options: { split: true, seriesSize: 1 } } });
    await db.homework.update({ where: { id: assignment.id }, data: { extraTaskIds: [essay.id, rows.id] } });
    await db.answer.create({ data: { lessonInstanceId: a.lesson.id, studentId: student.id, taskId: rows.id,
      payload: { val: { "0:1": "word" } } } });
    const issued = await homeworkTimeline(timeline);
    const rowStep = issued.find(item => item.lesson.id === a.lesson.id)?.actions.find(item => item.id === rows.id);
    assert.deepEqual(rowStep?.requirements?.shortItems, [2]);
    assert.ok(!issued.find(item => item.lesson.id === b.lesson.id)?.steps.some(item => item.id === rows.id));
    await db.task.update({ where: { id: rows.id }, data: { options: { homeworkContext: "audio" } } });
    const linked = (await homeworkTimeline({ ...timeline, studentId: a.lesson.studentId }))[0]
      .actions.find(item => item.id === rows.id);
    assert.equal(linked?.requirements?.modes.quiet.reason, "sound");
    assert.deepEqual(linked?.missing, rowStep?.missing);
    assert.equal(await editEarlierHomeworkTask(teacher.id, a.lesson.id, earlier.id, rows.id,
      { ...edit, type: "gap", content: "Two [words]" }), "protected");
    const ordered = await db.task.create({ data: { templateId: earlier.id, section: "homework", type: "textorder",
      title: "Sort", content: "One\nTwo\nThree", options: { fixed: [0] } } });
    await db.homework.update({ where: { id: assignment.id }, data: { extraTaskIds: [essay.id, ordered.id] } });
    await db.answer.create({ data: { lessonInstanceId: a.lesson.id, studentId: student.id, taskId: ordered.id,
      status: "AUTO_CHECKED", payload: { ord: [1, 2] } } });
    const sortEdit = { title: "Reorder", type: ordered.type, content: ordered.content, options: { fixed: [1] } };
    assert.equal(await editEarlierHomeworkTask(teacher.id, a.lesson.id, earlier.id, ordered.id, sortEdit), "protected");
    assert.equal(await editEarlierHomeworkTask(teacher.id, a.lesson.id, earlier.id, ordered.id,
      { ...sortEdit, options: { fixed: [0], images: [], pics: [] } }, { fixed: [0] }), true);
    const fixedOrder = await db.task.findUniqueOrThrow({ where: { id: ordered.id } });
    const orderedVersion = builderRevision(fixedOrder.options);
    assert.ok(orderedVersion);
    assert.deepEqual(fixedOrder, { ...ordered, title: sortEdit.title,
      options: { fixed: [0], builderRevision: orderedVersion } });
    // Earlier homework created before revision stamps: even an empty gap
    // prompt must get a token when edited for the first time.
    const legacy = await db.task.create({ data: { templateId: earlier.id, section: "homework", type: "gap",
      title: "Complete", content: "One [old]", options: {} } });
    const untouched = await db.task.create({ data: { templateId: earlier.id, section: "homework", type: "gap",
      title: "Complete", content: "One [untouched]", options: {} } });
    await db.homework.update({ where: { id: assignment.id }, data: { extraTaskIds: [essay.id, ordered.id, legacy.id, untouched.id] } });
    assert.equal(acceptsBuilderRevision(legacy.options, undefined), true);
    const legacyEdit = { title: legacy.title, type: legacy.type, content: "One [new]", options: {} };
    assert.equal(await editEarlierHomeworkTask(teacher.id, a.lesson.id, earlier.id, legacy.id, legacyEdit), true);
    const editedLegacy = await db.task.findUniqueOrThrow({ where: { id: legacy.id } });
    const legacyVersion = builderRevision(editedLegacy.options);
    assert.ok(legacyVersion);
    assert.equal(acceptsBuilderRevision(editedLegacy.options, undefined), false);
    assert.equal(acceptsBuilderRevision(editedLegacy.options, legacyVersion), true);
    assert.equal(acceptsBuilderRevision(untouched.options, undefined), true);
    assert.equal(await editEarlierHomeworkTask(teacher.id, a.lesson.id, earlier.id, legacy.id, legacyEdit), true);
    assert.deepEqual(await db.task.findUnique({ where: { id: legacy.id } }), editedLegacy);
    // An answer in another lesson can commit while the editor holds its
    // current lesson lock. The edit now serializes on Task, then sees the
    // protected answer rather than checking a stale snapshot.
    let releaseLegacy!: () => void, startedLegacy!: () => void;
    const waitLegacy = new Promise<void>(resolve => { releaseLegacy = resolve; });
    const beganLegacy = new Promise<void>(resolve => { startedLegacy = resolve; });
    const anotherAnswer = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${b.lesson.id} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${legacy.id} FOR SHARE`;
      await tx.answer.create({ data: { lessonInstanceId: b.lesson.id, studentId: b.lesson.studentId!,
        taskId: legacy.id, status: "DRAFT", payload: { val: { "0:0": "new" } } } });
      startedLegacy();
      await waitLegacy;
    });
    await beganLegacy;
    const concurrentEdit = editEarlierHomeworkTask(teacher.id, a.lesson.id, earlier.id, legacy.id,
      { ...legacyEdit, content: "One [different]" });
    await new Promise(resolve => setTimeout(resolve, 100));
    releaseLegacy();
    await anotherAnswer;
    assert.equal(await concurrentEdit, "protected");
    assert.deepEqual(await db.task.findUnique({ where: { id: legacy.id } }), editedLegacy);
    await db.task.update({ where: { id: essay.id }, data: { options: { teacherOnly: true } } });
    assert.equal(await save(), false);
    await db.task.update({ where: { id: essay.id }, data: { options: {} } });
    await db.homework.update({ where: { id: assignment.id }, data: { removedTaskIds: [essay.id] } });
    assert.equal(await save(), false);
    console.log("Homework discussion and reminders: row verdict and undo, long thread, group isolation, dashboard notices and concurrent sends OK");
  } finally {
    await db.lessonInstance.deleteMany({ where: { teacherId: teacher.id } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  }
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
