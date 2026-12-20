import assert from "node:assert/strict";
import test from "node:test";
import { homeworkComparison } from "../src/lib/class/homework-comparison";
import type { WritingAttempt, WritingWork } from "../src/lib/homework-writing";

const lesson = { id: "lesson", studentId: "learner" };
const task = { id: "exercise", type: "essay", content: "", options: {} };
const answer = { lessonInstanceId: lesson.id, taskId: task.id, studentId: lesson.studentId, status: "REVIEWED",
  shownToStudent: true, teacherReview: { ok: true }, payload: { text: "Final" } };

test("Writing distinguishes the first revision from later and undated versions", () => {
  const prior: WritingAttempt = { returnedAt: "2026-12-01", values: { text: "Before" },
    feedback: { correct: false, fields: { text: { text: "Before", spans: [] } } } };
  const compare = (attempts: WritingAttempt[]) => homeworkComparison(lesson, task, answer,
    { version: 1, exercises: { exercise: { state: "accepted", attempts } } });
  assert.equal(compare([prior])?.previousIsFirst, true);
  const later = compare([{ ...prior, values: { text: "private" } }, prior]);
  assert.equal(later?.previousIsFirst, false);
  assert.equal(later?.previous?.rows?.[0].text, "Before");
  assert.doesNotMatch(JSON.stringify(later), /private/);
  assert.equal(compare([{ ...prior, returnedAt: "" }])?.previousIsFirst, false);
  assert.equal(compare([])?.previousIsFirst, undefined);
});

test("Speaking counts only recordings from the current assignment and handles unknown history", () => {
  const file = (key: string) => "/api/class/lesson/recording/" + key.repeat(24) + ".webm";
  const current = { ...answer, payload: { recording: file("c") } };
  const prior = { recording: file("b"), at: "2026-12-03", review: { ok: false } };
  const earlier = { ...prior, recording: file("a"), at: "2026-12-01" };
  const work: WritingWork = { version: 2, exercises: {} };
  const compare = (entries: typeof prior[], generation = 0) => homeworkComparison(lesson,
    { ...task, type: "record" }, current, { ...work, previousRecordings: { exercise: entries } }, generation);
  assert.equal(compare([prior])?.previousIsFirst, true);
  assert.equal(compare([earlier, prior])?.previousIsFirst, false);
  work.history = { exercise: [{ at: "2026-12-02", answer: { ...current, status: "REVIEWED",
    id: "test", attempts: 1, aiDraft: null, lessonMs: 0, hwMs: 0, updatedAt: new Date() } }] };
  const newAssignment = compare([earlier, prior], 1);
  assert.equal(newAssignment?.previousIsFirst, true);
  assert.equal(newAssignment?.previous?.recording, prior.recording);
  assert.ok(!JSON.stringify(newAssignment).includes(earlier.recording));
  assert.equal(compare([{ ...earlier, at: "unknown" }, prior], 1)?.previousIsFirst, false);
  assert.equal(compare([earlier], 1)?.previous, undefined);
  assert.equal(compare([prior], 0), null);
});
