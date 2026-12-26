import "./check-material-answer";
import assert from "node:assert/strict";
import { imageAnswerOn, imageAnswerPrompts } from "../src/lib/tasks/image-answer";
import { criteriaSlot, criteriaSlots, criteriaWriting, legacyWritingReturn, teacherCanGradeWriting, unfinishedReview, writingComplete, writingPrompts, writingReviewDraft, writingValues, writtenExercise } from "../src/lib/homework-writing";
import { canReviewHomeworkTask, homeworkTaskDone, submissionRequired } from "../src/lib/homework-review";
import { progressOf } from "../src/lib/tasks/progress";

const plain = { id: "img", type: "image" as const, content: "", options: { images: [{ src: "/api/files/a.png" }, { src: "/api/files/b.png" }] } };
const answered = { ...plain, options: { ...plain.options, answer: true, limitWords: 80 } };

assert.equal(imageAnswerOn(plain), false);
assert.equal(writtenExercise(plain), false);
assert.equal(homeworkTaskDone(plain, {}), null);
assert.equal(canReviewHomeworkTask("image", plain.options), false);
assert.equal(submissionRequired("image", plain.options), false);

assert.equal(imageAnswerOn(answered), true);
assert.equal(criteriaWriting(answered), true);
assert.deepEqual(criteriaSlots(answered), ["0", "1"]);
assert.equal(criteriaSlot(answered, "1"), "1");
assert.equal(criteriaSlot(answered), undefined);
assert.equal(criteriaWriting(plain), false);
assert.deepEqual(imageAnswerPrompts(answered).map(({ key }) => key), ["0", "1"]);
assert.deepEqual(writingPrompts(answered).map(({ key }) => key), ["0", "1"]);
assert.equal(writtenExercise(answered), true);
assert.equal(canReviewHomeworkTask("image", answered.options), true);
assert.equal(submissionRequired("image", answered.options), true);

const empty = writingValues(answered, { val: { "0": "First picture.", "1": " " } });
assert.deepEqual(empty, { "0": "First picture.", "1": " " });
assert.equal(writingComplete(empty), false);
assert.equal(homeworkTaskDone(answered, { val: empty, hwDraft: true }), false);
assert.equal(teacherCanGradeWriting(answered, { val: { "0": "First picture.", "1": "Second picture." } }), true);
assert.deepEqual(progressOf(answered, { val: { "0": "First picture." } }), ["done", "todo"]);
assert.equal(progressOf(plain, {}), null);

const filled = { val: { "0": "First picture.", "1": "Second picture." } };
assert.equal(legacyWritingReturn(answered, undefined, { payload: filled, status: "REVIEWED", teacherReview: { ok: false, at: "2026-12-22T00:00:00.000Z" } })?.state, "returned");
assert.equal(unfinishedReview(answered, {
  state: "returned",
  published: { correct: false, fields: { "0": { text: "First picture.", spans: [] }, "1": { text: "", spans: [] } } },
}, { payload: { val: { "0": "First picture.", "1": "" } }, status: "REVIEWED", teacherReview: { ok: false, at: "2026-12-22T00:00:00.000Z" } })?.attempts?.[0].values["0"], "First picture.");

const partialLanguage = writingReviewDraft({
  values: { "0": "First picture.", "1": "Second picture." },
  published: { correct: false, fields: { "0": { text: "First picture.", spans: [] } } },
});
assert.equal(partialLanguage.fields["0"]?.text, "First picture.");
assert.equal(partialLanguage.fields["1"]?.text, "Second picture.");

console.log("image answer checks passed");
