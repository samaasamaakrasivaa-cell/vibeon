import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CheckpointTaskError, checkpointKind, checkpointResult, checkpointStatus, importCheckpoint, matchesCheckpointTemplate, studentCards, validateDefinition } from "../src/lib/checkpoints/definition";
import { cleanOpts, parseImport } from "../src/lib/tasks/import-json";

// An older deployment must not claim, replace or score a new checkpoint.
assert(!["entry", "slice", "final"].includes(checkpointKind));
assert(Object.values(checkpointStatus).every(status => !["assigned", "review", "done"].includes(status)));

const single = importCheckpoint(JSON.stringify({ title: "Short checkpoint", tasks: [
  { type: "gap", title: "Fill in", topic: "Verb forms", nonum: true, content: "She [is/'s] here and they [are] ready." },
  { type: "open", title: "Write it", content: "Say it in your own words.", teacherKey: "PRIVATE EXAMPLE" },
]}));
assert.equal(single.stages[0].graded, true);
const publicCards = JSON.stringify(studentCards(single));
assert(!publicCards.includes("accepted") && !publicCards.includes("PRIVATE EXAMPLE") && !publicCards.includes("'s"));
const [gapCard] = studentCards(single);
assert.equal(gapCard.type, "gap");
assert.equal(gapCard.nonum, true);
assert.equal(studentCards(single)[1].nonum, undefined);
assert.equal(studentCards(validateDefinition(JSON.parse(JSON.stringify(single))))[0].nonum, true);
const lessonImport = parseImport(JSON.stringify({ tasks: [{ type: "test", content: "Question\nOne*\nTwo", nonum: true }] }));
assert.equal(cleanOpts(lessonImport?.units[0].lessons[0].tasks[0].options, "test").nonum, true);
assert.deepEqual(gapCard.lines?.flat().map(part => part.id ?? part.text),
  ["She ", "0:0:0", " here and they ", "0:0:1", " ready."]);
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
]})), /звёздочку в конце/);
const context = importCheckpoint(JSON.stringify({ title: "Context checkpoint", tasks: [
  { type: "info", content: "Read the instructions." },
  { type: "test", title: "Choose an article.", content: "*Ты навещаешь друга. *\n\nI’m going to ___ hospital.\n—\nthe*" },
]}));
const [, contextualQuestion] = studentCards(context);
assert.equal(contextualQuestion.testContext, "Ты навещаешь друга.");
assert.deepEqual(contextualQuestion.items, [{ id: "0:1:0", question: "I’m going to ___ hospital.", options: ["—", "the"] }]);
assert.equal(checkpointResult(context, { "0:1:0": { value: "the", unknown: false } }).correct, 1);
context.stages[0].tasks[1].content = "*Ты навещаешь друга. *\n\nI’m going to ___ hospital.\n—*\nthe*";
assert.throws(() => validateDefinition(context), error => error instanceof CheckpointTaskError
  && error.stageIndex === 0 && error.taskIndex === 1 && /задание 1.*Отмечено несколько ответов/.test(error.message));
context.stages[0].tasks[1].content = "I’m going to ___ hospital.\n\n—\nthe*";
assert.throws(() => validateDefinition(context), /задание 1.*варианта сразу под вопросом/);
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
staged.stages[0].tasks[0].topic = "Practice only";
staged.stages[1].tasks[0].topic = "Pairing";
const practice = checkpointResult(staged, {
  "0:0:0": { value: "Two", unknown: false },
  "1:0:0": { value: "or", unknown: false },
  "1:0:1": { value: "nor", unknown: false },
});
assert.deepEqual(practice.rows.map(row => [row.graded, row.right, row.expected]),
  [[false, false, "One"], [true, true, "or"], [true, true, "nor"]]);
assert.deepEqual([practice.correct, practice.total, practice.pending], [2, 2, 0]);
assert.deepEqual(practice.topics, [{ topic: "Pairing", correct: 2, total: 2 }]);
const creditedPractice = checkpointResult(staged, { "0:0:0": { value: "Two", unknown: false } }, { "0:0:0": true });
assert.equal(creditedPractice.rows[0].right, true);
assert.equal(creditedPractice.correct, 0);
const repeatedStages = importCheckpoint(JSON.stringify({ title: "Repeated stages", tasks: [
  { type: "info", part: "Skills", title: "Before you start", content: "Try each question on your own first." },
  { type: "gap", part: "Skills", content: "She [is/'s] here and they [are] ready." },
  { type: "text", part: "Skills", content: "Read the next question carefully." },
  { type: "test", part: "Skills", content: "Question\nOne*\nTwo" },
  { type: "info", part: "Reminder", content: "Leave unknown answers blank." },
  { type: "test", part: "Skills", content: "Another question\nA*\nB" },
]}));
assert.deepEqual(studentCards(repeatedStages).map(card => [
  card.stageIndex, card.taskIndex, card.number, card.stageTotal, card.graded, card.items.map(item => item.id),
]), [
  [0, 0, -1, 2, false, []],
  [0, 1, 0, 2, true, ["0:1:0", "0:1:1"]],
  [0, 2, -1, 2, false, []],
  [0, 3, 1, 2, true, ["0:3:0"]],
  [1, 0, -1, 0, false, []],
  [2, 0, 0, 1, true, ["2:0:0"]],
]);
assert.equal(checkpointResult(repeatedStages, {}).total, 4);
const imported = importCheckpoint(JSON.stringify({ title: "Articles", level: "B1", subtopic: "Географические названия", tasks: [
  { type: "dropdown", title: "Choose an article", content: "We swam in [no article/the*] Black Sea.", topic: "Places" },
  { type: "transform", content: "Change the sentence | only → PRIVATE KEY" },
]}));
assert.equal(imported.subtopic, "Географические названия");
const template = { title: imported.title, topic: "Articles", definition: imported };
assert(matchesCheckpointTemplate(template, "B1 ГЕОГРАФИЧЕСКИЕ places"));
assert(!matchesCheckpointTemplate(template, "B2"));
assert(matchesCheckpointTemplate({ ...template, definition: { ...imported, subtopic: undefined } }, "B1"));
const [menu, transform] = studentCards(imported);
assert.deepEqual(menu.items[0].options, ["no article", "the"]);
assert.equal(transform.items[0].keyword, "only");
assert(!JSON.stringify([menu, transform]).includes("PRIVATE KEY"));
assert(!JSON.stringify([menu, transform]).includes("the*"));
if (process.argv[2]) {
  const b1 = importCheckpoint(readFileSync(process.argv[2], "utf8"));
  assert.deepEqual(b1.stages.map(stage => [stage.title, stage.tasks.length, stage.graded]),
    [["Warm-up", 37, false], ["Check your skills", 31, true], ["One last check", 13, true]]);
  const cards = studentCards(b1);
  assert.equal(cards.filter(card => card.help).length, 36);
  assert(cards.every(card => card.help === undefined || !card.graded));
  assert.deepEqual(cards.filter(card => card.number === 0).map(card => card.stageTotal), [36, 30, 12]);
  assert.equal(cards.filter(card => card.number === -1 && !card.graded).length, 3);
}
console.log("Checkpoint import, privacy, optional stages, partial marks and rubric checks passed.");
