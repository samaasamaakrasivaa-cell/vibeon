import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkAttempt } from "../src/lib/homework-attempt";
import { homeworkBatchKey, readHomeworkBatches, recordHomeworkIssue } from "../src/lib/class/homework-batches";
import { homeworkPendingReview, homeworkTimeline } from "../src/lib/homework";
import { changeWritingHomework, loadWritingHomework, writingView } from "../src/lib/homework-writing-server";
import { replaceWriting, unfinishedReview, writingComplete, writingValues, type WritingFeedback } from "../src/lib/homework-writing";

async function main() {
  const dbUrl = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(dbUrl.hostname), "Use an isolated local PostgreSQL database");
  const tag = randomUUID();
  const teacher = await db.user.create({ data: { name: "Synthetic teacher", email: `${tag}-t@example.test`, role: "TEACHER", teacherProfile: { create: {} } } });
  const userIds = [teacher.id];
  try {
    const course = await db.course.create({ data: { teacherId: teacher.id, title: "Synthetic writing" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Synthetic unit" } });
    const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Synthetic lesson" } });
    const group = await db.group.create({ data: { teacherId: teacher.id, title: "Synthetic group" } });
    const tasks = await Promise.all(["essay", "translate", "transform", "open"].map((type, order) => db.task.create({
      data: { templateId: template.id, type, title: type, order, section: "homework",
        content: type === "essay" ? "Describe your trip." : "Prompt A\nPrompt B" },
    })));
    const [essay, translate, transform, unassigned] = tasks;
    const students = [];
    for (const index of [0, 1]) {
      const user = await db.user.create({ data: { name: `Synthetic pupil ${index}`, email: `${tag}-${index}@example.test`, role: "STUDENT" } });
      userIds.push(user.id);
      const student = await db.student.create({ data: { userId: user.id, teacherId: teacher.id, name: user.name, status: "ACTIVE" } });
      const lesson = await db.lessonInstance.create({
        data: { teacherId: teacher.id, studentId: student.id, groupId: group.id, slotId: tag, templateId: template.id,
          startsAt: new Date(), status: "DONE", finishedAt: new Date(), homework: { create: { taskIds: [essay.id, translate.id, transform.id], manual: true } } },
      });
      const original = { "0": `I has ${index} books.`, "1": "My favorite place." };
      for (const task of [essay, translate, transform]) await db.answer.create({
        data: { lessonInstanceId: lesson.id, studentId: student.id, taskId: task.id,
          payload: task.type === "essay" ? { text: `Synthetic essay ${index}` } : { val: original }, status: "NEEDS_REVIEW" },
      });
      students.push({ user, student, lesson, original });
    }
    const [a, b] = students;
    assert.equal(await loadWritingHomework(db, b.lesson.id, a.user), null);
    assert.equal((await homeworkPendingReview(teacher.id)).length, 2);

    const translated: WritingFeedback = { correct: false, fields: {
      "0": { text: a.original["0"], spans: [{ start: 0, end: 5, kind: "grammar", note: "Use have", replacement: "I have", ai: true }] },
      "1": { text: a.original["1"], spans: [{ start: 3, end: 11, kind: "comment", note: "American spelling is valid." }] },
    } };
    const accepted: WritingFeedback = { correct: true, fields: { text: { text: "Synthetic essay 0", spans: [] } } };
    const view = async (item: typeof a, staff = false) => writingView((await loadWritingHomework(db, item.lesson.id, staff ? teacher : item.user))!, staff);
    // A teacher can review completed exercises while the learner is still typing.
    const live = await db.lessonInstance.create({ data: {
      teacherId: teacher.id, studentId: a.student.id, templateId: template.id, startsAt: new Date(), status: "PLANNED",
      homework: { create: { taskIds: [essay.id, translate.id, transform.id], manual: true } },
      answers: { create: [
        { taskId: essay.id, studentId: a.student.id, payload: { text: "Ready." }, status: "NEEDS_REVIEW" },
        { taskId: translate.id, studentId: a.student.id, payload: { val: { "0": "First", "1": " " } }, status: "NEEDS_REVIEW" },
      ] },
    } });
    const partialWork = (await loadWritingHomework(db, live.id, teacher))!;
    const credentials = { version: 0, answerKey: partialWork.answerKey };
    const accept = { type: "accept" as const, ...credentials, feedback: {} };
    assert.equal((await changeWritingHomework(live.id, teacher, { ...credentials, type: "finish" })).status, 422);
    assert.equal((await changeWritingHomework(live.id, teacher, { ...credentials, type: "save", taskId: translate.id,
      feedback: { ...translated, correct: true } })).status, 422);
    assert.equal((await changeWritingHomework(live.id, teacher, { ...accept, feedback: { [translate.id]: translated } })).status, 422);
    assert.equal((await changeWritingHomework(live.id, teacher, accept)).status, 200);
    assert.equal((await changeWritingHomework(live.id, teacher, accept)).status, 409);
    const checked = (await loadWritingHomework(db, live.id, a.user))!;
    assert.deepEqual(writingView(checked, false).tasks.map((task) => task.state), ["accepted", undefined, undefined]);
    assert.equal(checked.answerById.has(transform.id), false);
    assert.equal(checked.answerById.get(translate.id)?.teacherReview, null);
    assert.deepEqual(checked.answerById.get(translate.id)?.payload, { val: { "0": "First", "1": " " } });
    assert.ok(checked.batches.length && !checked.batches[0].closed);
    const old = { state: "accepted" as const, published: { ...translated, correct: true } };
    const partial = { status: "REVIEWED", teacherReview: { ok: true, at: new Date().toISOString() }, payload: { val: { "0": "First" } } };
    assert.equal(unfinishedReview(translate, old, partial)?.attempts?.[0].values["0"], "First");
    assert.equal(unfinishedReview(translate, old, { ...partial, payload: { val: a.original } }), undefined);
    assert.equal(unfinishedReview(translate, { ...old, state: "submitted" }, partial), undefined);
    assert.equal(unfinishedReview(translate, { ...old, state: "returned", revision: a.original },
      { ...partial, teacherReview: { ...partial.teacherReview, ok: false } }), undefined);
    const approvedCheck = { summary: "Previous check", corrected: "First", notes: [] };
    const published = { ...partial, teacherReview: { ...partial.teacherReview, ai: approvedCheck } };
    assert.equal(unfinishedReview(translate, old, published), undefined);
    const archive = unfinishedReview(translate, { ...old, comment: "Keep it" }, { ...published, shownToStudent: true });
    assert.equal(archive?.attempts?.[0].comment, "Keep it");
    assert.deepEqual(archive?.attempts?.[0].ai, approvedCheck);
    // A student's private revision of A must survive acceptance of B, and the
    // batch must stay open without a "reviewed" notification until A is done.
    const notices = () => db.notification.count({ where: { dedupe: { startsWith: `homework-reviewed:${live.id}:` } } });
    assert.equal(await notices(), 0);
    await db.answer.update({ where: { id: checked.answerById.get(translate.id)!.id }, data: { payload: { val: a.original } } });
    await db.answer.create({ data: { lessonInstanceId: live.id, taskId: transform.id, studentId: a.student.id,
      payload: { val: a.original }, status: "NEEDS_REVIEW" } });
    const decide = async (version: number) => changeWritingHomework(live.id, teacher, { type: "accept", feedback: {}, version });
    assert.equal((await changeWritingHomework(live.id, teacher, { type: "return", feedback: {}, version: 1, allowMissing: true })).status, 200);
    const draft = { type: "revision" as const, taskId: translate.id, version: 2, submit: false, values: { "0": "Draft", "1": "" } };
    assert.equal((await changeWritingHomework(live.id, a.user, draft)).status, 200);
    assert.equal((await changeWritingHomework(live.id, a.user, { ...draft, taskId: transform.id, version: 3, submit: true, values: a.original })).status, 200);
    assert.equal((await decide(4)).status, 200);
    const ongoing = (await loadWritingHomework(db, live.id, a.user))!;
    assert.equal(ongoing.work.exercises[transform.id].state, "accepted");
    assert.equal(ongoing.work.exercises[translate.id].state, "returned");
    assert.deepEqual(ongoing.work.exercises[translate.id].revision, draft.values);
    assert.equal(await notices(), 0);
    assert.ok(!ongoing.batches[0].closed);
    assert.equal((await changeWritingHomework(live.id, a.user, { ...draft, version: 5, submit: true, values: a.original })).status, 200);
    assert.equal((await decide(6)).status, 200);
    assert.equal(await notices(), 1);
    assert.ok((await loadWritingHomework(db, live.id, a.user))!.batches[0].closed);
    await db.lessonInstance.delete({ where: { id: live.id } });

    const beforeEdit = await view(a, true);
    const originalWhere = { lessonInstanceId_taskId_studentId: { lessonInstanceId: a.lesson.id, taskId: translate.id, studentId: a.student.id } };
    await db.answer.update({ where: originalWhere, data: { payload: { val: { ...a.original, "1": "Changed after teacher opened the work." } } } });
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { type: "save", version: 0, answerKey: beforeEdit.answerKey,
      taskId: translate.id, feedback: translated })).status, 409);
    await db.answer.update({ where: originalWhere, data: { payload: { val: a.original } } });
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { type: "save", version: 0, taskId: translate.id, feedback: translated })).status, 200);
    assert.equal((await view(a)).tasks[1].draft, undefined);
    assert.equal((await view(a, true)).tasks[1].draft?.fields["0"].spans[0].note, "Use have");
    const returned = { type: "return", version: 1, feedback: { [essay.id]: accepted }, allowMissing: false } as const;
    assert.deepEqual(await changeWritingHomework(a.lesson.id, teacher, returned), { status: 422, missing: [transform.id] });
    assert.equal((await changeWritingHomework(a.lesson.id, a.user, returned)).status, 403);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...returned, allowMissing: true })).status, 200);
    const bComment = { type: "comment", version: 0, taskId: transform.id, comment: "Please review both sentences." } as const;
    assert.equal((await changeWritingHomework(b.lesson.id, b.user, bComment)).status, 403);
    assert.equal((await changeWritingHomework(b.lesson.id, teacher, { ...bComment, taskId: unassigned.id })).status, 404);
    assert.equal((await changeWritingHomework(b.lesson.id, teacher, bComment)).status, 200);
    assert.equal((await view(b)).tasks[2].comment, bComment.comment);
    assert.equal((await view(b)).tasks[2].state, undefined);
    assert.equal((await view(a)).tasks[2].comment, undefined);
    assert.equal((await homeworkPendingReview(teacher.id)).length, 1);
    assert.deepEqual(await changeWritingHomework(b.lesson.id, teacher, { ...returned, version: 1,
      feedback: {}, allowMissing: false }), { status: 422, missing: [essay.id, translate.id] });
    const wholeExerciseNote = { note: "Please include two complete sentences.", correct: false, fields: {
      "0": { text: b.original["0"], spans: [] }, "1": { text: b.original["1"], spans: [] },
    } };
    assert.deepEqual(await changeWritingHomework(b.lesson.id, teacher, { ...returned, version: 1,
      feedback: { [transform.id]: wholeExerciseNote }, allowMissing: false }), { status: 422, missing: [essay.id, translate.id] });
    assert.equal((await changeWritingHomework(b.lesson.id, teacher, { ...returned, version: 1,
      feedback: { [transform.id]: wholeExerciseNote }, allowMissing: true })).status, 200);
    assert.equal((await homeworkPendingReview(teacher.id)).length, 0);
    const pupil = await view(a);
    assert.deepEqual(pupil.tasks.map(({ state }) => state), ["accepted", "returned", "returned"]);
    const [history] = await homeworkTimeline({ teacherId: teacher.id, groupId: group.id, studentId: a.student.id });
    assert.equal(history.lesson.id, a.lesson.id);
    assert.equal(history.done, 3);
    assert.equal(history.remaining, 2);
    assert.equal(pupil.tasks[1].published?.fields["1"].spans[0].note, "American spelling is valid.");
    assert.equal(pupil.tasks[2].published?.fields["0"].spans.length, 0);
    assert.equal((await view(b)).tasks[1].published?.fields["0"].spans.length, 0);

    const incomplete = { type: "revision", taskId: translate.id, version: 2, values: { "0": "I have books.", "1": "" }, submit: false } as const;
    assert.equal((await changeWritingHomework(a.lesson.id, a.user, incomplete)).status, 200);
    assert.equal((await changeWritingHomework(a.lesson.id, a.user, { ...incomplete, version: 3, submit: true })).status, 422);
    assert.deepEqual((await view(a)).tasks[1].values, a.original);
    assert.deepEqual((await view(a)).tasks[1].revision, incomplete.values);
    assert.equal((await view(a, true)).tasks[1].revision, undefined);
    assert.equal((await homeworkPendingReview(teacher.id)).length, 0);
    for (const taskId of [essay.id, unassigned.id]) assert.ok((await changeWritingHomework(a.lesson.id, a.user, { ...incomplete, taskId, version: 3, submit: true })).status >= 400);

    const complete = { ...incomplete, version: 3, values: { "0": "I have books.", "1": "My favourite place." }, submit: true };
    const other = { ...complete, version: 2, taskId: transform.id, values: { "0": "Pupil B first.", "1": "Pupil B second." } };
    const results = await Promise.all([
      changeWritingHomework(a.lesson.id, a.user, complete),
      changeWritingHomework(a.lesson.id, a.user, complete),
      changeWritingHomework(b.lesson.id, b.user, other),
    ]);
    assert.deepEqual(results.map(({ status }) => status).slice(0, 2).sort(), [200, 409]);
    assert.equal(results[2].status, 200);
    assert.equal((await homeworkPendingReview(teacher.id)).length, 2);
    assert.equal((await view(a)).tasks[1].attempts.length, 1);
    assert.deepEqual((await view(a)).tasks[1].attempts[0].values, a.original);
    assert.deepEqual((await view(a)).tasks[1].attempts[0].feedback, translated);
    assert.deepEqual((await view(b)).tasks[2].values, other.values);
    assert.equal((await view(b)).tasks[2].comment, undefined);
    assert.equal((await view(b)).tasks[2].attempts[0].comment, bComment.comment);
    assert.deepEqual((await view(b)).tasks[2].attempts[0].values, b.original);
    assert.equal((await view(b)).tasks[2].attempts[0].feedback.note, wholeExerciseNote.note);

    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { type: "accept", version: 4, feedback: {} })).status, 200);
    assert.deepEqual((await view(a)).tasks.map(({ state }) => state), ["accepted", "accepted", "returned"]);
    assert.equal((await view(a)).tasks[2].revision, undefined);
    assert.deepEqual((await view(a)).tasks[2].values, a.original);
    assert.equal((await changeWritingHomework(a.lesson.id, a.user, { ...other, version: 5, values: complete.values })).status, 200);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { type: "accept", version: 6, feedback: {} })).status, 200);
    assert.deepEqual((await view(a)).tasks.map(({ state }) => state), ["accepted", "accepted", "accepted"]);
    assert.equal((await view(a)).tasks[1].attempts[0].feedback.fields["0"].spans[0].note, "Use have");
    const rewrite = { type: "revision" as const, taskId: essay.id, version: (await view(a)).version, values: { text: "Synthetic essay rewritten." }, submit: true };
    assert.equal((await changeWritingHomework(a.lesson.id, a.user, rewrite)).status, 200);
    assert.equal((await view(a)).tasks[0].state, "submitted");
    assert.equal((await view(a)).tasks[0].attempts.length, 1);
    assert.equal((await view(a)).tasks[0].attempts[0].values.text, "Synthetic essay 0");
    assert.equal((await view(a)).tasks[0].values.text, "Synthetic essay rewritten.");
    assert.equal((await homeworkPendingReview(teacher.id)).length, 2);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { type: "accept", version: (await view(a, true)).version, feedback: {} })).status, 200);
    assert.equal((await view(a)).tasks[0].state, "accepted");
    assert.equal((await homeworkPendingReview(teacher.id)).length, 1);
    for (const task of [translate, transform]) {
      assert.equal(writingComplete(writingValues(task, { val: incomplete.values })), false);
      assert.equal(writingComplete(writingValues(task, { val: complete.values })), true);
    }
    const formatted = replaceWriting({ text: "I have books.", spans: [{ start: 7, end: 12, kind: "comment", note: "Good noun" }] }, "I have some books.", "green");
    assert.deepEqual(formatted.spans, [{ start: 12, end: 17, kind: "comment", note: "Good noun" }, { start: 7, end: 12, kind: "green" }]);

    const newTask = async (title: string) => db.task.create({
      data: { templateId: template.id, type: "essay", title, section: "homework", content: title },
    });
    const [dayOne, dayTwo, sameDay] = await Promise.all([newTask("First assignment"), newTask("Second assignment"), newTask("Third assignment")]);
    const previouslyAssigned = [essay.id, translate.id, transform.id];
    const atOne = new Date("2026-12-01T10:00:00Z");
    const atTwo = new Date("2026-12-02T10:00:00Z");
    const reviewed = (await loadWritingHomework(db, a.lesson.id, teacher))!;
    const latestBefore = readHomeworkBatches(reviewed.lesson.live);
    assert.equal(latestBefore[0].closed, true);
    const first = recordHomeworkIssue(latestBefore, previouslyAssigned, [dayOne.id], atOne, "2026-12-01");
    const second = recordHomeworkIssue(first, [...previouslyAssigned, dayOne.id], [dayTwo.id], atTwo, "2026-12-02");
    const assigned = [...previouslyAssigned, dayOne.id, dayTwo.id];
    assert.equal(recordHomeworkIssue(second, assigned, [translate.id, dayTwo.id], atTwo, "2026-12-02"), second);
    await db.lessonInstance.update({ where: { id: a.lesson.id }, data: {
      live: { ...(reviewed.lesson.live as object), [homeworkBatchKey]: second },
      homework: { update: { taskIds: assigned } },
      answers: { create: { taskId: dayTwo.id, studentId: a.student.id, status: "NEEDS_REVIEW", payload: { text: "Second submission." } } },
    } });
    const queued = (await homeworkPendingReview(teacher.id)).find(({ lesson }) => lesson.id === a.lesson.id);
    assert.equal(queued?.pendingWritingTaskId, dayTwo.id);
    const scoped = (await loadWritingHomework(db, a.lesson.id, teacher, { taskId: dayTwo.id }))!;
    assert.deepEqual(scoped.tasks.map(({ id }) => id), [dayTwo.id]);
    const finish = { type: "finish", version: scoped.work.version } as const;
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, finish)).status, 409);
    assert.equal((await changeWritingHomework(a.lesson.id, a.user, { ...finish, batchId: scoped.batch!.id })).status, 403);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...finish, batchId: scoped.batch!.id, answerKey: scoped.answerKey })).status, 200);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...finish, batchId: scoped.batch!.id })).status, 409);
    const afterFinish = (await loadWritingHomework(db, a.lesson.id, teacher))!;
    assert.equal(afterFinish.work.exercises[dayTwo.id].state, "accepted");
    assert.equal(afterFinish.answerById.has(dayOne.id), false);
    assert.deepEqual(afterFinish.work.exercises[translate.id].attempts, reviewed.work.exercises[translate.id].attempts);
    const third = recordHomeworkIssue(readHomeworkBatches(afterFinish.lesson.live), assigned, [sameDay.id],
      new Date("2026-12-02T12:00:00Z"), "2026-12-02");
    assert.deepEqual(third.slice(0, 3).map(({ taskIds }) => taskIds), [[sameDay.id], [dayTwo.id], [dayOne.id]]);
    assert.equal(await loadWritingHomework(db, b.lesson.id, b.user, { batchId: second[0].id }), null);

    // A reissue archives the exact reviewed answer. An old tab cannot submit or reissue the new attempt.
    const original = afterFinish.answerById.get(dayTwo.id)!;
    const again = { type: "hwAgain", taskId: dayTwo.id, generation: 0, value: original.payload } as const;
    assert.equal(await homeworkAttempt(a.lesson.id, b.user, again), false);
    assert.equal(await homeworkAttempt(a.lesson.id, teacher, { ...again, value: {} }), false);
    const repeated = await Promise.all([homeworkAttempt(a.lesson.id, teacher, again), homeworkAttempt(a.lesson.id, teacher, again)]);
    assert.deepEqual(repeated.sort(), [false, true]);
    const fresh = (await loadWritingHomework(db, a.lesson.id, a.user))!;
    assert.equal(fresh.work.history![dayTwo.id].length, 1);
    assert.deepEqual(fresh.work.history![dayTwo.id][0].answer.teacherReview, original.teacherReview);
    assert.deepEqual(fresh.work.history![dayTwo.id][0].answer.payload, original.payload);
    assert.deepEqual(fresh.answerById.get(dayTwo.id)!.payload, {});
    assert.deepEqual(fresh.batches[0].taskIds, [dayTwo.id]);
    assert.equal(fresh.work.exercises[dayTwo.id], undefined);
    const submit = { type: "hwSubmit", generation: 1, taskId: dayTwo.id, value: "New text" } as const;
    await db.answer.update({ where: { id: original.id }, data: { payload: { text: submit.value, hwDraft: true } } });
    assert.equal(await homeworkAttempt(a.lesson.id, b.user, submit), false);
    assert.equal(await homeworkAttempt(a.lesson.id, a.user, { ...submit, generation: 0 }), false);
    assert.equal(await homeworkAttempt(a.lesson.id, a.user, { ...submit, value: "stale" }), false);
    const concurrent = await Promise.all([homeworkAttempt(a.lesson.id, a.user, submit), homeworkAttempt(a.lesson.id, a.user, submit)]);
    assert.deepEqual(concurrent.sort(), [false, true]);
    assert.equal((await homeworkPendingReview(teacher.id)).filter(({ lesson }) => lesson.id === a.lesson.id).length, 1);
    assert.equal(await homeworkAttempt(a.lesson.id, a.user, { type: "hwBookmark", taskId: dayTwo.id, generation: 1, on: true }), true);
    assert.deepEqual((await loadWritingHomework(db, a.lesson.id, teacher))!.work.bookmarks, [dayTwo.id]);
    assert.equal((await loadWritingHomework(db, b.lesson.id, teacher))!.work.bookmarks, undefined);

    console.log("Written homework: revision, group isolation, duplicate submission, independent dated issues, queue and preserved attempts OK");
  } finally {
    await db.lessonInstance.deleteMany({ where: { teacherId: teacher.id } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.$disconnect();
  }
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
