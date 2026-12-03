import assert from "node:assert/strict";
import { answerScore, mergeAnswerMaps, recoverAnswerMap } from "../src/lib/class/lesson-answers";
import { liveWriteDelay } from "../src/lib/class/live-write";

const saved = { val: { "0:0": "cheaper", "0:1": "than" } };
const typed = { val: { "0:0": "cheaper", "0:1": "than", "1:0": "the most expensive" } };
const blank = { val: { "0:0": "", "0:1": "" }, worked: true };

assert.equal(answerScore(undefined), 0);
assert.equal(answerScore(blank), 0, "пустые пропуски и отметка «проработали» — не ответ");
assert.ok(answerScore(saved) > 0);

// После смены урока локальный экран пустой, а в базе ответ есть — показываем базу.
assert.deepEqual(mergeAnswerMaps({}, { taskA: saved }).taskA, saved);
assert.deepEqual(mergeAnswerMaps({ taskA: blank }, { taskA: saved }).taskA, saved);

// Несохранённый более полный набор не затирается коротким снимком сервера.
assert.deepEqual(mergeAnswerMaps({ taskA: typed }, { taskA: saved }).taskA, typed);

// Ответ другого урока остаётся в памяти, пока на экране задания нового урока.
const mixed = mergeAnswerMaps({ taskA: saved }, { taskB: { text: "hello" } });
assert.deepEqual(mixed.taskA, saved);
assert.equal(mixed.taskB.text, "hello");

const beforeReconnect = { choice: { ans: { 0: [1] }, gnotes: { 0: "note" } }, reset: { text: "old" } };
const savedAfterReconnect = { choice: { ans: { 0: [0] }, gnotes: { 0: "note" } } };
assert.deepEqual(recoverAnswerMap(beforeReconnect, beforeReconnect, savedAfterReconnect, ["choice", "reset"]), savedAfterReconnect);

const liveEdit = { ...beforeReconnect, choice: { ...beforeReconnect.choice, gnotes: { 0: "new note" } } };
assert.deepEqual(recoverAnswerMap(liveEdit, beforeReconnect, savedAfterReconnect, ["choice"]).choice, {
  ans: { 0: [0] }, gnotes: { 0: "new note" },
});
assert.deepEqual(recoverAnswerMap({}, beforeReconnect, savedAfterReconnect, ["choice"]), {});

assert.equal(liveWriteDelay(0, 0, 350), 350);
assert.equal(liveWriteDelay(0, 800, 350), 50);
assert.equal(liveWriteDelay(0, 950, 500), 0);
assert.equal(liveWriteDelay(0, 0, 0), 0);

console.log("lesson answers: ok");
