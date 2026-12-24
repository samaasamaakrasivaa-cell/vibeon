import assert from "node:assert/strict";
import { applyTestRecovery, testRecoveryFields, testRoundToken } from "../src/lib/tasks/test-result";
import { canRecoverLessonAnswer, publicLearnerAnswer, recoverLearnerAnswerMap, sameAnswerScope } from "../src/lib/class/lesson-answers";

const before = { typed: { val: { 0: "old" } }, blurred: { text: "earlier" } };
const rapidTyping = { ...before, typed: { val: { 0: "new local typing" } } };
const saved = { typed: { val: { 0: "stale saved" } }, blurred: { text: "teacher saved after blur" } };
const recovered = recoverLearnerAnswerMap(rapidTyping, before, saved, ["typed", "blurred"]);
assert.equal(recovered.typed, rapidTyping.typed);
assert.equal(recovered.blurred.text, "teacher saved after blur");
assert.deepEqual(recoverLearnerAnswerMap(before, before, {}, ["blurred"]), { typed: before.typed });
const old = { ans: { 0: [1] }, checked: true, testPass: "old", rounds: [] };
const next = { testPass: "new", rounds: [{ at: "2026-12-24", by: "student", p: old }] };
const snapshot = testRecoveryFields(next, false);
assert.deepEqual(snapshot.ans, {});
assert.equal(snapshot.checked, false);
assert.equal(testRoundToken(snapshot), "pass:new");
assert.deepEqual(snapshot.rounds, [{ at: "2026-12-24", by: "student" }]);
assert.equal(testRoundToken(applyTestRecovery(old, "pass:old", snapshot)), "pass:new");
const newTyping = { ...snapshot, ans: { 0: [0] } };
assert.equal(applyTestRecovery(newTyping, "pass:old", snapshot), newTyping);
assert.deepEqual(testRecoveryFields(next, true).rounds, next.rounds);
assert.deepEqual(publicLearnerAnswer({ ...next, corr: { draft: "private" }, teacherReview: "private", unknown: "private", text: "public" }),
  { testPass: "new", rounds: [{ at: "2026-12-24", by: "student" }], text: "public" });
assert.ok(!sameAnswerScope({ revision: "a", generation: 1, assigned: false }, { revision: "b", generation: 1, assigned: false }));
assert.ok(!sameAnswerScope({ revision: "a", generation: 1, assigned: false }, { revision: "a", generation: 2, assigned: false }));
assert.ok(!sameAnswerScope({ revision: "a", generation: 1, assigned: false }, { revision: "a", generation: 1, assigned: true }));
for (const type of ["gap", "test", "tf", "drag", "match", "reorder"])
  assert.equal(canRecoverLessonAnswer({ type }, true), true, type);
for (const type of ["essay", "open", "record", "speak", "translate", "transform"])
  assert.equal(canRecoverLessonAnswer({ type }, true), false, type);
assert.equal(canRecoverLessonAnswer({ type: "image", options: { answer: true, images: [{ src: "/fixture.png" }] } }, true), false);
assert.equal(canRecoverLessonAnswer({ type: "essay" }, false), true);
console.log("learner answer recovery: 28 checks passed");
