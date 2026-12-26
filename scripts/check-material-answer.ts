import assert from "node:assert/strict";
import { materialAnswerOn, materialContext, materialWriting } from "../src/lib/tasks/image-answer";
import { cleanOpts, importPrompt, parseImport } from "../src/lib/tasks/import-json";
import { describeHomework } from "../src/lib/homework-progress";
import { homeworkTaskDone, speechSubmissionValue, submissionRequired } from "../src/lib/homework-review";
import { writingValues, writtenExercise } from "../src/lib/homework-writing";

const options = { answer: true, limitWords: 40, teacherKey: "example", aipre: true };
const val = { "0": "I has a plan." };
for (const type of ["text", "video", "audio", "link", "mark", "vocab", "wordset", "speak"]) {
  const task = { id: type, type, content: "road — дорога", options };
  assert.equal(materialAnswerOn({ type }), false);
  assert.deepEqual(cleanOpts(options, type), options);
  const plan = parseImport(
    JSON.stringify({
      tasks: [
        {
          ...task,
          title: "Prompt",
          options: {
            ...options,
            src: "https://example.test/clip",
            url: "https://example.test/page",
          },
        },
      ],
    }),
  );
  assert.equal(plan?.units[0].lessons[0].tasks[0].options?.answer, true, type);
  assert.equal(materialAnswerOn(task), true);
  assert.equal(materialWriting(task), type !== "speak");
  assert.equal(submissionRequired(type, options), true);
  assert.equal(homeworkTaskDone(task, { val: { "0": "  " } }), false);
  if (type === "speak") {
    assert.equal(writtenExercise(task), false);
    assert.equal(speechSubmissionValue({ val }), null);
    assert.equal(homeworkTaskDone(task, { val }), false);
    assert.equal(homeworkTaskDone(task, { val, recording: "saved" }), true);
    assert.equal(homeworkTaskDone({ ...task, options: { ...options, aiTalk: true } }, { val }), false);
    continue;
  }
  const payload = { val, sel: { 0: true } };
  if (type === "mark") {
    assert.equal(homeworkTaskDone(task, { val }), false);
    assert.equal(homeworkTaskDone(task, { val, sel: { 0: 1 } }), true);
    assert.equal(describeHomework(task, { val, sel: { 0: 3 }, hwDraft: true }).action, "submit");
    assert.equal(describeHomework(task, { val, sel: { 0: 0 }, hwDraft: true }).action, "highlight");
  }
  assert.deepEqual(writingValues(task, payload), val);
  assert.equal(homeworkTaskDone(task, payload), true);
  assert.equal(describeHomework(task, { ...payload, hwDraft: true }).action, "submit");
  assert.equal(homeworkTaskDone({ ...task, options: {} }, {}), type === "mark" ? false : null);
}
for (const type of ["test", "tf", "errors", "record", "essay", "open", "info"]) {
  assert.equal(cleanOpts(options, type).answer, undefined);
  assert.equal(materialAnswerOn({ type, options }), false);
}
for (const scope of ["exercise", "exercises", "lesson", "section"] as const)
  assert.match(importPrompt(scope), /"answer":true/);
for (const type of ["video", "audio", "link"]) {
  const task = { type, content: "https://example.test", options: { answer: true } };
  assert.match(materialContext(task), /Language only/);
  assert.doesNotMatch(materialContext(task), /example.test/);
  assert.match(materialContext({ ...task, options }), /Private reference/);
  if (type !== "link") assert.match(materialContext({ ...task, options: { script: "Transcript" } }), /Transcript/);
}
console.log("Material answers, import, completion, context, independent speaking plan OK");
