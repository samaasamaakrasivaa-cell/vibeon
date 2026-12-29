import test from "node:test";
import assert from "node:assert/strict";
import { hasHomeworkComparison, homeworkComparison, homeworkComparisonUrl } from "../src/lib/class/homework-comparison";
import { compareWriting } from "../src/lib/class/homework-comparison-text";
import type { WritingAttempt, WritingWork } from "../src/lib/homework-writing";

const lesson = { id: "lesson", studentId: "learner" };
const task = { id: "essay", type: "essay", title: "Future", content: "", options: {} };
const answer = { lessonInstanceId: lesson.id, studentId: lesson.studentId, taskId: task.id, status: "REVIEWED",
  payload: { text: "I will go.", private: "private-payload" }, shownToStudent: true,
  teacherReview: { ok: true, comment: "Good", adminNote: "private-admin" } };
function attempt(text: string): WritingAttempt {
  return { values: { text }, feedback: { correct: false, note: "Check tense", fields: {
    text: { text, spans: [{ start: 0, end: 1, kind: "grammar", note: "Tense", replacement: "I" }] },
  } }, returnedAt: "2026-01-01" };
}
const latest = attempt("I go.");
const work: WritingWork = { version: 5, exercises: { essay: {
  state: "accepted", draft: attempt("private-draft").feedback, attempts: [attempt("private-older"), latest],
} } };

test("only the adjacent pair of the same submitted answer is projected", () => {
  const view = homeworkComparison(lesson, task, answer, work, 0);
  assert.equal(view?.previous?.rows?.[0].text, latest.values.text);
  assert.equal(view?.previous?.rows?.[0].notes[0].note, "Tense");
  assert.deepEqual(view?.previous?.comments, ["Check tense"]);
  assert.equal(view?.current.rows?.[0].text, answer.payload.text);
  assert.deepEqual(view?.current.comments, ["Good"]);
  assert.doesNotMatch(JSON.stringify(view), /private/);
});

test("an accepted answer with no valid predecessor shows only its review", () => {
  for (const attempts of [[], [latest, { ...latest, partial: true }], [latest, { ...latest, values: { 0: "private" } }]]) {
    const view = homeworkComparison(lesson, task, answer, { version: 3, exercises: { essay: { state: "accepted", attempts } } });
    assert.ok(view && !view.previous);
    assert.deepEqual(view.current.comments, ["Good"]);
  }
});

test("lesson, student, assignment generation, status and publication must match", () => {
  for (const change of [{ lessonInstanceId: "elsewhere" }, { studentId: "other" }, { taskId: "other" },
    { status: "DRAFT" }, { payload: { ...answer.payload, hwDraft: true } }, { shownToStudent: false },
    { teacherReview: { ok: false } }, { status: "NEEDS_REVIEW" }]) {
    assert.equal(homeworkComparison(lesson, task, { ...answer, ...change }, work), null);
  }
  assert.equal(homeworkComparison(lesson, task, answer, work, 1), null);
  const draft: WritingWork = { version: 4, exercises: { essay: { ...work.exercises.essay, revision: { text: "private" } } } };
  assert.equal(homeworkComparison(lesson, task, answer, draft), null);
  assert.equal(homeworkComparisonUrl("lesson", "task", 2, "sid"), "/class/lesson?tab=homework&compare=task&generation=2&learner=sid");
});

test("accepted translations can be automatic or resolved row by row without revealing answer keys", () => {
  const translate = { ...task, type: "translate", content: "Раз → One / Uno" };
  const submission = { ...answer, payload: { val: { 0: "One" } }, teacherReview: null, status: "AUTO_CHECKED", shownToStudent: false };
  const prior = { ...latest, values: { 0: "Oen" }, feedback: { correct: false, fields: { 0: { text: "Oen", spans: [] } } } };
  const series: WritingWork = { version: 2, exercises: { essay: { state: "accepted", attempts: [prior] } } };
  const view = homeworkComparison(lesson, translate, submission, series);
  assert.equal(view?.previous?.rows?.[0].text, "Oen");
  assert.equal(view?.current.rows?.[0].text, "One");
  assert.doesNotMatch(JSON.stringify(view), /Uno/);
  const alternative = { ...submission, status: "REVIEWED", payload: { val: { 0: "A single unit" } } };
  series.exercises.essay.state = "submitted";
  assert.equal(homeworkComparison(lesson, translate, alternative, series), null);
  series.acceptedRows = { essay: alternative.payload.val };
  assert.equal(homeworkComparison(lesson, translate, alternative, series)?.previous?.rows?.[0].text, "Oen");
});

test("audio URLs stay private to this lesson and do not cross a fresh assignment", () => {
  const recording = "/api/class/lesson/recording/abcdefghijklmnopqrstuvwx.webm";
  const old = recording.replace("abc", "xyz");
  const speech = { ...task, type: "record" };
  const submitted = { ...answer, shownToStudent: false, teacherReview: { ok: true, comment: "private-note" }, payload: { recording } };
  const series: WritingWork = { version: 5, exercises: {}, previousRecordings: { essay: [{
    recording: old, review: { ok: false, private: "private-archive" }, at: "2026-01-01", comment: "Try again",
  }] } };
  const view = homeworkComparison(lesson, speech, submitted, series);
  assert.equal(view?.current.recording, recording);
  assert.deepEqual(homeworkComparison(lesson, speech, { ...submitted, shownToStudent: true }, series)?.current.comments, ["private-note"]);
  assert.equal(view?.previous?.recording, old);
  assert.doesNotMatch(JSON.stringify(view), /private/);
  for (const url of [recording.replace("lesson", "other"), "https://example.test/a", recording + "?query=no"]) {
    assert.equal(homeworkComparison(lesson, speech, { ...submitted, payload: { recording: url } }, series), null);
  }
  series.history = { essay: [{ at: "2026-01-02", answer: { ...submitted, id: "test", status: "REVIEWED", attempts: 1,
    aiDraft: null, lessonMs: 0, hwMs: 0, updatedAt: new Date() } }] };
  assert.equal(homeworkComparison(lesson, speech, submitted, series, 0), null);
  assert.equal(homeworkComparison(lesson, speech, submitted, series, 1)?.previous, undefined);
});

test("server card links only appear for confirmed pairs of the current assignment", () => {
  assert.equal(hasHomeworkComparison(lesson, task, answer, work), true);
  assert.equal(hasHomeworkComparison(lesson, task, undefined, work), false);
  assert.equal(hasHomeworkComparison(lesson, task, { ...answer, studentId: "other" }, work), false);
  assert.equal(hasHomeworkComparison(lesson, task, answer, { version: 1, exercises: {} }), false);
  const old = "/api/class/lesson/recording/abcdefghijklmnopqrstuvwx.ogg";
  const voice = { ...answer, shownToStudent: false, payload: { recording: old.replace("abc", "xyz") } };
  const speak = { ...task, type: "speak" };
  const item = { recording: old, at: "2026-01-01", review: { ok: false } };
  const speech: WritingWork = { version: 1, exercises: {}, previousRecordings: { essay: [item] } };
  assert.equal(hasHomeworkComparison(lesson, speak, voice, speech), true);
  assert.equal(hasHomeworkComparison(lesson, { ...speak, options: { aiTalk: true } }, voice, speech), false);
  item.review.ok = true;
  assert.equal(hasHomeworkComparison(lesson, speak, voice, speech), false);
});

test("comparison marks only wording changes, without using teacher corrections or keys", () => {
  const { old, current } = compareWriting("I goes to school.", "I go to school!");
  assert.deepEqual(old.filter(piece => piece.changed).map(piece => piece.text), ["goes", "."]);
  assert.deepEqual(current.filter(piece => piece.changed).map(piece => piece.text), ["go", "!"]);
  assert.deepEqual(compareWriting("I will go.", "I will go.").current, [{ text: "I will go.", changed: false }]);
});

test("insertion, deletion, layout and long rewrites preserve the exact two submissions", () => {
  for (const [before, after] of [
    ["I go.", "I will go."], ["Yes, I will.", "Yes."], ["", ""], ["First", ""], ["", "New"],
    ["Я  буду.\n\tОчень хорошо!", "Я буду.\nОчень хорошо! ✨"],
    ["Prefix " + "one ".repeat(6000) + "suffix", "Prefix " + "два ".repeat(6000) + "suffix"],
  ]) {
    const pair = compareWriting(before, after);
    assert.equal(pair.old.map(part => part.text).join(""), before);
    assert.equal(pair.current.map(part => part.text).join(""), after);
  }
});
