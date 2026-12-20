import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { db } from "../src/lib/db";
import { homeworkHistoryForReview, homeworkPendingReview } from "../src/lib/homework";
import { reviewCounts, reviewQuestionWhere, reviewTestCount, reviewTestPage } from "../src/lib/review-counts";
import { finalApprovalSource } from "../src/lib/placement/final-analysis";
import { reviewNoticeKey, syncRevisionNotice } from "../src/lib/checkpoints/review-queue";
import { checkpointKind, checkpointStatus } from "../src/lib/checkpoints/definition";

const url = new URL(process.env.DATABASE_URL ?? "");
assert.ok((url.hostname === "127.0.0.1" && url.pathname === "/review_queue_fixture") ||
  (process.env.GITHUB_ACTIONS === "true" && url.href === "postgresql://vibeon:vibeon@localhost:5432/vibeon"));
const browserFixtures = url.pathname === "/review_queue_fixture" && process.argv.includes("--browser-fixtures");

async function main() {
  const marker = randomUUID();
  const email = `teacher-${marker}@example.test`;
  const password = "fixture-review-only";
  const teacher = await db.user.create({
    data: { email, name: "Review fixture", role: "TEACHER", timezone: "UTC", emailVerifiedAt: new Date(),
      passwordHash: browserFixtures ? await bcrypt.hash(password, 10) : undefined, teacherProfile: { create: {} } },
  });
  const otherTeacher = await db.user.create({
    data: { email: `other-${marker}@example.test`, name: "Other teacher", role: "TEACHER", teacherProfile: { create: {} } },
  });
  try {
    const olderStudent = await db.student.create({ data: { name: "Ирина", lastName: "Старая", teacherId: teacher.id, status: "ACTIVE" } });
    const newStudent = await db.student.create({ data: { name: "Мария", lastName: "Новая", teacherId: teacher.id, status: "ACTIVE" } });
    const otherStudent = await db.student.create({ data: { name: "Чужой ученик", teacherId: otherTeacher.id, status: "ACTIVE" } });
    const template = await db.lessonTemplate.create({
      data: { title: "Задание на проверку", unit: { create: { title: "Chapter", course: { create: { teacherId: teacher.id, title: "Review fixture" } } } },
        tasks: { create: { type: "essay", title: "Essay", section: "homework", content: "Explain your choice." } } },
      include: { tasks: { select: { id: true } } },
    });
    const taskId = template.tasks[0].id;
    const time = (n: number) => new Date(Date.UTC(2026, 0, 1, n));
    const lesson = (n: number, studentId = olderStudent.id) => ({
      id: `${marker}-lesson-${n}`, startsAt: time(n), finishedAt: time(n), studentId,
      teacherId: teacher.id, templateId: template.id, status: "DONE" as const,
    });
    const lessons = [lesson(1), lesson(2), ...Array.from({ length: 205 }, (_, i) => lesson(3 + i))];
    await db.lessonInstance.createMany({ data: lessons });
    await db.homework.createMany({ data: lessons.map(({ id }) => ({ lessonInstanceId: id, taskIds: [taskId], extraTaskIds: [], wordTraining: [] })) });
    const [older, next, newerLesson] = lessons;
    await db.answer.createMany({ data: [
      ...[older, next].map(({ id }) => ({ lessonInstanceId: id, studentId: olderStudent.id, taskId, status: "NEEDS_REVIEW" as const, payload: { text: "My choice was sensible." } })),
      { lessonInstanceId: newerLesson.id, studentId: newStudent.id, taskId, status: "NEEDS_REVIEW", payload: { text: "This answer belongs to another learner." } },
    ] });
    const oldTest = await db.placementAttempt.create({
      data: { teacherId: teacher.id, studentId: olderStudent.id, mode: "student", token: randomUUID(),
        track: "teen", status: "submitted", createdAt: time(1), submittedAt: time(2) },
    });
    await db.placementAttempt.createMany({ data: Array.from({ length: 80 }, (_, i) => ({
      teacherId: teacher.id, studentId: newStudent.id, mode: "student", token: randomUUID(), status: "reviewed", createdAt: time(3 + i),
    })) });
    const oldQuestion = await db.question.create({
      data: { studentId: olderStudent.id, text: "Старый вопрос преподавателю", askedTeacher: true, createdAt: time(1) },
    });
    await db.question.createMany({ data: [
      ...Array.from({ length: 300 }, (_, i) => ({ studentId: newStudent.id, text: "Вопрос ИИ", createdAt: time(2 + i) })),
      { studentId: otherStudent.id, text: "Чужой вопрос", askedTeacher: true },
    ] });

    assert.deepEqual((await homeworkPendingReview(teacher.id)).map((h) => h.lesson.id), [next.id, older.id]);
    assert.deepEqual(await reviewCounts(teacher.id), { hw: 2, tests: 1, questions: 1, total: 4 });
    assert.equal((await reviewTestPage(teacher.id, "review", 0, 1))[0]?.id, oldTest.id);
    assert.equal((await db.question.findFirst({ where: reviewQuestionWhere(teacher.id, "new") }))?.id, oldQuestion.id);
    const oldAnswer = { lessonInstanceId_taskId_studentId: { lessonInstanceId: older.id, taskId, studentId: olderStudent.id } };
    await db.answer.update({ where: oldAnswer, data: { status: "REVIEWED", teacherReview: { ok: true } } });
    assert.deepEqual((await homeworkPendingReview(teacher.id)).map((h) => h.lesson.id), [next.id]);
    assert.equal((await homeworkHistoryForReview(teacher.id)).find((h) => h.lesson.id === older.id)?.state, "checked");
    await db.answer.update({ where: oldAnswer, data: { status: "NEEDS_REVIEW", teacherReview: Prisma.DbNull } });
    assert.deepEqual(await reviewCounts(teacher.id), { hw: 2, tests: 1, questions: 1, total: 4 });

    const [review, assigned, checked] = await Promise.all([
      db.checkpoint.create({ data: { kind: checkpointKind, studentId: olderStudent.id, status: checkpointStatus.review,
        assignedAt: time(11), takenAt: time(12), results: { topic: "Articles review" } } }),
      db.checkpoint.create({ data: { kind: checkpointKind, studentId: newStudent.id, status: checkpointStatus.assigned,
        assignedAt: time(13), results: { topic: "Articles assignment" } } }),
      db.checkpoint.create({ data: { kind: checkpointKind, studentId: olderStudent.id, status: checkpointStatus.done,
        assignedAt: time(14), results: { topic: "Articles checked" } } }),
      db.checkpoint.create({ data: { kind: checkpointKind, studentId: otherStudent.id, status: checkpointStatus.review,
        assignedAt: time(15), results: { topic: "Private checkpoint" } } }),
    ]);
    assert.deepEqual(await reviewCounts(teacher.id), { hw: 2, tests: 2, questions: 1, total: 5 });
    assert.equal(await reviewTestCount(teacher.id, "review", [newStudent.id, otherStudent.id]), 0);
    assert.deepEqual(await reviewTestPage(teacher.id, "review", 0, 1, []), []);
    assert.deepEqual((await reviewTestPage(teacher.id, "review", 0, 1)).map(x => [x.kind, x.id, x.topic]),
      [["checkpoint", review.id, "Articles review"]]);
    assert.deepEqual((await reviewTestPage(teacher.id, "review", 1, 1, [olderStudent.id])).map(x => x.id), [oldTest.id]);
    assert.deepEqual((await reviewTestPage(teacher.id, "assigned", 0, 10)).map(x => x.id), [assigned.id]);
    assert.deepEqual((await reviewTestPage(teacher.id, "checked", 0, 10, [olderStudent.id])).map(x => x.id), [checked.id]);
    await db.checkpoint.update({ where: { id: review.id }, data: { status: checkpointStatus.done } });
    assert.equal(await reviewTestCount(teacher.id, "review"), 1);
    assert.equal(await reviewTestCount(teacher.id, "checked", [olderStudent.id]), 2);

    // A return is independent of the stored publication status. Use old rows as-is,
    // take only the latest attempt and wait for every requested answer.
    const notice = await db.notification.create({ data: { userId: teacher.id, kind: "test",
      title: "Test", dedupe: reviewNoticeKey(review.id) } });
    const setRevisions = async (status: string, a: string, b: string) => {
      await db.$transaction(async tx => {
        await tx.checkpoint.update({ where: { id: review.id }, data: { status, results: {
          topic: "Articles review", interim: { version: "previous" }, revisions: {
            "0:0:0": [{ phase: "published" }, { phase: a }], "0:1:0": [{ phase: b }],
          },
        } } });
        assert.equal(await syncRevisionNotice(tx, review.id), teacher.id);
      });
    };
    for (const status of [checkpointStatus.review, checkpointStatus.done]) {
      await setRevisions(status, "open", "open");
      assert.equal((await reviewCounts(teacher.id)).tests, 1);
      assert.equal(await reviewTestCount(teacher.id, "revision"), 1);
      assert.equal(await reviewTestCount(teacher.id, "checked", [olderStudent.id]), 1);
      assert.equal(await reviewTestCount(teacher.id, "revision", [newStudent.id]), 0);
      assert.equal(await reviewTestCount(otherTeacher.id, "revision"), 0);
      await setRevisions(status, "submitted", "open");
      assert.deepEqual((await reviewTestPage(teacher.id, "review", 0, 5)).map(x => x.id), [oldTest.id]);
      assert.deepEqual((await reviewTestPage(teacher.id, "revision", 0, 5, [olderStudent.id])).map(x => x.id), [review.id]);
      assert.ok((await db.notification.findUniqueOrThrow({ where: { id: notice.id } })).doneAt);
      await setRevisions(status, "submitted", "submitted");
      await setRevisions(status, "submitted", "submitted");
      assert.equal(await reviewTestCount(teacher.id, "revision"), 0);
      assert.equal((await reviewCounts(teacher.id)).tests, 2);
      assert.deepEqual((await reviewTestPage(teacher.id, "review", 0, 5)).map(x => x.id), [review.id, oldTest.id]);
      assert.equal(await db.notification.count({ where: { dedupe: reviewNoticeKey(review.id), doneAt: null } }), 1);
    }
    await setRevisions(checkpointStatus.done, "published", "published");
    assert.equal(await reviewTestCount(teacher.id, "review"), 1);
    assert.equal(await reviewTestCount(teacher.id, "checked", [olderStudent.id]), 2);

    // Previously approved, but the teacher hasn't applied the level to the student's profile.
    const approvedFinal = { level: "B1", source: finalApprovalSource(oldTest.state, {}, "B1"), approvedAt: time(16).toISOString() };
    await db.placementAttempt.update({ where: { id: oldTest.id }, data: { review: { approvedFinal } } });
    assert.equal((await reviewCounts(teacher.id)).tests, 0);
    assert.deepEqual(await reviewTestPage(teacher.id, "review", 0, 10), []);
    assert.equal(await reviewTestCount(teacher.id, "checked", [olderStudent.id]), 3);
    const approved = (await reviewTestPage(teacher.id, "checked", 2, 1, [olderStudent.id]))[0];
    assert.deepEqual([approved.id, approved.status, approved.level], [oldTest.id, "reviewed", "B1"]);
    assert.equal(await reviewTestCount(otherTeacher.id, "checked", [olderStudent.id]), 0);
    const original = await db.placementAttempt.findUniqueOrThrow({ where: { id: oldTest.id } });
    assert.deepEqual([original.status, original.level, original.showResult], ["submitted", null, false]);
    await db.placementAttempt.update({ where: { id: oldTest.id }, data: { review: { approvedFinal, comment: "Revision" } } });
    assert.equal((await reviewCounts(teacher.id)).tests, 1);
    assert.equal((await reviewTestPage(teacher.id, "review", 0, 1))[0]?.id, oldTest.id);
    await db.placementAttempt.update({ where: { id: oldTest.id }, data: { review: {} } });

    if (browserFixtures) {
      await db.placementAttempt.createMany({ data: Array.from({ length: 25 }, (_, i) => ({
        teacherId: teacher.id, studentId: newStudent.id, mode: "student", token: randomUUID(), status: "submitted", createdAt: time(3 + i),
      })) });
      console.log(JSON.stringify({ email, password, olderHomework: older.id, newerHomework: next.id, oldTest: oldTest.id }));
    } else {
      console.log("Review queue retains old homework, Placement attempts and teacher questions, including independent status changes");
    }
  } finally {
    if (!browserFixtures) await db.user.deleteMany({ where: { id: { in: [teacher.id, otherTeacher.id] } } });
  }
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
