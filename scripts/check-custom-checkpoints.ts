import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkpointKind, checkpointResult, checkpointStatus, importCheckpoint, studentCards, validateDefinition } from "../src/lib/checkpoints/definition";

// An older deployment must not claim, replace or score a new checkpoint.
assert(!["entry", "slice", "final"].includes(checkpointKind));
assert(Object.values(checkpointStatus).every(status => !["assigned", "review", "done"].includes(status)));

const single = importCheckpoint(JSON.stringify({ title: "Short checkpoint", tasks: [
  { type: "gap", title: "Fill in", topic: "Verb forms", content: "She [is/'s] here and they [are] ready." },
  { type: "open", title: "Write it", content: "Say it in your own words.", teacherKey: "PRIVATE EXAMPLE" },
]}));
assert.equal(single.stages[0].graded, true);
const publicCards = JSON.stringify(studentCards(single));
assert(!publicCards.includes("accepted") && !publicCards.includes("PRIVATE EXAMPLE") && !publicCards.includes("'s"));
const answers = {
  "0:0:0": { value: "IS.", unknown: false, first: "was" },
  "0:0:1": { value: "", unknown: true },
  "0:1:0": { value: "An equivalent answer", unknown: false },
};
const pending = checkpointResult(single, answers);
assert.deepEqual([pending.correct, pending.total, pending.pending], [1, 3, 1]);
assert.equal(pending.rows[0].first, "was");
assert.equal(pending.rows[1].unknown, true);
assert.equal(pending.rows[1].right, false);
const confirmed = checkpointResult(single, answers, { "0:1:0": true });
assert.deepEqual([confirmed.correct, confirmed.total, confirmed.pending], [2, 3, 0]);
assert.deepEqual(confirmed.topics, [{ topic: "Verb forms", correct: 1, total: 2 }]);
assert.throws(() => importCheckpoint(JSON.stringify({ title: "Broken", tasks: [
  { type: "test", title: "", content: "Question\nOne\nTwo" },
]})), /звёздочкой/);
assert.throws(() => validateDefinition({ ...single, stages: [{ ...single.stages[0], graded: false }] }), /зачётное/);
assert.throws(() => importCheckpoint(JSON.stringify({ title: "Bad type", tasks: [
  { type: "unknown", content: "Question" },
]})));
const staged = importCheckpoint(JSON.stringify({ title: "Staged checkpoint", tasks: [
  { type: "test", part: "Warm-up", content: "Question\nOne*\nTwo", help: { grammar: "Rule" } },
  { type: "pairs", part: "Mixed", content: "either — or\nneither — nor" },
]}));
assert.deepEqual(staged.stages.map(stage => [stage.graded, stage.hints]), [[false, true], [true, false]]);
assert.equal(studentCards(staged)[0].help, "Rule");
assert.equal(checkpointResult(staged, {}).total, 2);
assert.equal(checkpointResult({ ...staged, stages: staged.stages.map(s => ({ ...s, graded: true })) }, {}).total, 3);
if (process.argv[2]) {
  const b1 = importCheckpoint(readFileSync(process.argv[2], "utf8"));
  assert.deepEqual(b1.stages.map(stage => [stage.title, stage.tasks.length, stage.graded]),
    [["Warm-up", 37, false], ["Check your skills", 31, true], ["One last check", 13, true]]);
  assert.equal(studentCards(b1).filter(card => card.help).length, 36);
  assert(studentCards(b1).every(card => card.help === undefined || !card.graded));
}
console.log("Checkpoint import, privacy, optional stages, partial marks and rubric checks passed.");
