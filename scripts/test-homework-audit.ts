import assert from "node:assert/strict";
import { test } from "node:test";
import { homeworkDeadlineSummary } from "../src/lib/homework-report-summary";
import { homeworkCompletion, type HomeworkFact, type HomeworkIssue } from "../src/lib/roadmap/homework-completion";

const scope = { teacherId: "teacher", studentId: "learner", lessonId: "lesson", seriesId: "batch" };
const exercises = ["A", "B"].map(id => ({
  id, generation: 0, format: "translate", planVersion: 0, priority: "required" as const, tracked: true,
}));
const original: HomeworkIssue = {
  ...scope, version: 1, issuedAt: 1, dueAt: 10, reason: "issued", observed: true, categoriesEnabled: true, exercises,
};
const reduced: HomeworkIssue = {
  ...original, version: 2, issuedAt: 15, reason: "reduced",
  exercises: [exercises[0], { ...exercises[1], priority: "recommended" }],
};
function fact(exerciseId: string, action: HomeworkFact["action"], at: number, version = 1, generation = 0): HomeworkFact {
  return { ...scope, id: JSON.stringify([exerciseId, action, at, version, generation]), version, exerciseId, generation,
    attempt: 1, cycle: 1, action, at, ...(action === "completed" ? { skipped: Number(exerciseId === "B") } : {}) };
}
const history = [fact("A", "started", 3), fact("B", "started", 4), fact("A", "completed", 5), fact("B", "completed", 6)];
const observe = (issues: HomeworkIssue[], facts: HomeworkFact[], filter = {}) =>
  homeworkCompletion(issues, facts, { teacherId: scope.teacherId, from: 0, to: 20 }, { from: 0, to: 20 }, filter);

test("H01–H05: original minimum survives changed priorities, revision and retry", () => {
  for (const issues of [[original], [original, reduced]]) {
    const report = observe(issues, history);
    assert.deepEqual([report.timely, report.total, report.firstMinimums.map(row => row.at)], [1, 1, [6]]);
  }
  const older = observe([original, reduced], history.slice(0, -1));
  assert.deepEqual([older.timely, older.total, older.firstMinimums.length], [0, 1, 0]);

  const changed: HomeworkIssue = { ...reduced, version: 3, issuedAt: 16, dueAt: null, reason: "added",
    exercises: [...exercises, { ...exercises[0], id: "C" }] };
  const again: HomeworkIssue = { ...changed, version: 4, issuedAt: 17,
    exercises: [{ ...exercises[0], generation: 1 }, exercises[1]] };
  const after = observe([original, reduced, changed, again], [...history, fact("A", "returned", 16, 3),
    fact("A", "resubmitted", 17, 3), fact("A", "completed", 17, 3), fact("A", "completed", 18, 4, 1)]);
  assert.deepEqual([after.timely, after.total, after.firstMinimums.map(row => row.at)], [1, 1, [6]]);
  assert.equal(after.timelyWithSkips, 1);
});

test("H07: unknown history, no deadline, blocking at deadline and materials remain distinct", () => {
  const unknown = observe([reduced], history);
  assert.equal(unknown.exclusions.unknownHistory, 1);
  assert.equal(unknown.total, 0);
  const noDeadline = observe([{ ...original, dueAt: null }], history);
  assert.equal(noDeadline.noDeadline.issues, 1);
  assert.deepEqual(noDeadline.firstMinimums.map(row => row.at), [6]);
  const blocked = observe([original], [...history, fact("B", "blocked", 9)]);
  assert.equal(blocked.exclusions.blocked, 1);
  assert.deepEqual(blocked.firstMinimums.map(row => row.at), [6]);
  assert.equal(observe([{ ...original, exercises: [] }], []).exclusions.untracked, 1);
});

test("H01 H08: teacher summary uses the same original versions as Roadmap", () => {
  const sources = [0, 1, 2, 3].map(index => {
    const studentId = "student-" + index;
    const lessonId = "lesson-" + index;
    const versions = [original, reduced].map(row => ({ ...row, studentId, lessonId }));
    const events = (index < 2 ? history : index === 2 ? history.slice(0, -1) : [])
      .map(row => ({ ...row, studentId, lessonId }));
    return { id: lessonId, teacherId: scope.teacherId, studentId,
      live: { homeworkObservationV1: { ...scope, studentId, lessonId, editions: versions, facts: events } } };
  });
  const result = homeworkDeadlineSummary(scope.teacherId, sources, { from: 0, to: 20 });
  assert.deepEqual([result.timely, result.started, result.total], [2, 3, 4]);
  assert.deepEqual(result.firstMinimums.map(row => row.at), [6, 6]);
  assert.equal(homeworkDeadlineSummary("another", sources, { from: 0, to: 20 }).total, 0);
});

test("H12 H13: one dated word assignment per series and a separate legacy lesson count", async () => {
  const { recordHomeworkIssue, recordWordPracticeIssue, removeTaskFromBatches, wordPracticeAssignments } = await import("../src/lib/class/homework-batches");
  const now = Date.parse("2026-12-21T12:00:00Z");
  const day = 86_400_000;
  const old = new Date(now - 60 * day);
  const recent = new Date(now - day);
  const today = new Date(now);
  let batches = recordHomeworkIssue([], [], ["exercise"], old, "old");
  batches = recordWordPracticeIssue(batches, "new", old, "old", false);
  batches = recordWordPracticeIssue(batches, "review", recent, "recent", true);
  batches = recordWordPracticeIssue(batches, "new", recent, "recent", false);
  assert.equal(recordWordPracticeIssue(batches, "new", recent, "recent", false), batches);
  assert.deepEqual(batches[0].taskIds, []);
  assert.deepEqual(batches[1].taskIds, ["exercise"]);
  const again = recordHomeworkIssue(removeTaskFromBatches(batches, "exercise"), [], ["exercise"], today, "today", true);
  assert.deepEqual(again.slice(1).map(batch => batch.taskIds), [[], []]);
  assert.deepEqual(wordPracticeAssignments(again, ["new", "review"], +old, +today), { dated: 2, undated: 0 });

  for (const [days, count] of [[7, 1], [14, 1], [28, 1], [90, 2]]) {
    assert.deepEqual(wordPracticeAssignments(batches, ["new", "review"], now - days * day, now), { dated: count, undated: 0 });
  }
  assert.deepEqual(wordPracticeAssignments(batches, [], +recent, now), { dated: 1, undated: 0 });
  assert.deepEqual(wordPracticeAssignments(batches, ["legacy-unknown"], +recent, now), { dated: 1, undated: 1 });
  assert.deepEqual(wordPracticeAssignments([], ["new", "review"], +recent, now), { dated: 0, undated: 1 });
  const future = recordWordPracticeIssue([], "review", today, "today", true);
  assert.deepEqual(wordPracticeAssignments(future, ["review"], +recent, now), { dated: 0, undated: 0 });
});

test("H07: dated assignments without proof of a first composition are explicitly excluded", () => {
  const lesson = { id: scope.lessonId, teacherId: scope.teacherId, studentId: scope.studentId,
    live: { homeworkBatchesV1: [{ id: "legacy", issuedAt: new Date(1).toISOString(), taskIds: ["A"] }] } };
  const result = homeworkDeadlineSummary(scope.teacherId, [lesson], { from: 0, to: 20 });
  assert.equal(result.exclusions.unknownHistory, 1);
  assert.equal(result.total, 0);
});
