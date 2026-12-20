import test from "node:test";
import assert from "node:assert/strict";
import { feedbackLink } from "../src/lib/student/accepted-homework";
import { describeHomework } from "../src/lib/homework-progress";
import type { WritingWork } from "../src/lib/homework-writing";

const lesson = { id: "mine", studentId: "learner" };
const task = { id: "essay", type: "essay", content: "", options: {} };
const answer = { lessonInstanceId: lesson.id, studentId: lesson.studentId, taskId: task.id,
  status: "REVIEWED", payload: { text: "Synthetic" }, shownToStudent: true, teacherReview: { ok: true } };
const step = describeHomework(task, answer.payload, true);
const work: WritingWork = { version: 5, exercises: { essay: { state: "accepted", attempts: [
  { returnedAt: "2026-01-01", values: { text: "Earlier" }, feedback: { correct: false, fields: {} } },
] } } };

test("Only a title and guarded URL for the same accepted attempt", () => {
  const href = "/class/mine?tab=homework&compare=essay&generation=0";
  assert.deepEqual(feedbackLink(lesson, task, answer, work, step, false, []), { href, label: "Сравнить мои ответы" });
  assert.deepEqual(feedbackLink(lesson, task, answer, {version: 1, exercises: {}}, step, true, []), { href, label: "Current feedback" });
});

test("No deep link to a draft, other student, stale generation or restricted exercise", () => {
  for (const change of [{ shownToStudent: false }, { status: "DRAFT" }, { studentId: "other" },
    { lessonInstanceId: "another" }, { teacherReview: { ok: false } }]) {
    assert.equal(feedbackLink(lesson, task, { ...answer, ...change }, work, step, false, []), undefined);
  }
  for (const changed of [undefined, { ...step, locked: true }, { ...step, generation: 1 }])
    assert.equal(feedbackLink(lesson, task, answer, work, changed, false, []), undefined);
  assert.equal(feedbackLink(lesson, { ...task, hidden: true }, answer, work, step, false, []), undefined);
});

test("A legacy correction must be saved before it can expose a comparison link", () => {
  const legacy = { ...task, type: "translate", content: "Раз → One / Uno" };
  const display = { ...answer, payload: { val: { 0: "One" } }, teacherReview: null, status: "AUTO_CHECKED", shownToStudent: false };
  const attempts = [{ values: { 0: "Oen" }, feedback: { correct: false, fields: {} }, returnedAt: "2026-01-01" }];
  const set: WritingWork = { version: 2, exercises: { essay: { state: "accepted", attempts } } };
  const current = describeHomework(legacy, display.payload, true);
  assert.equal(feedbackLink(lesson, legacy, display, set, current, true, [legacy.id]), undefined);
  assert.equal(feedbackLink(lesson, legacy, display, set, current, true, [])?.label, "Compare my answers");
});
