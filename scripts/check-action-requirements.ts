import assert from "node:assert/strict";
import { describeHomework, homeworkUrl, orderedActions } from "../src/lib/homework-progress";
import { actionRequirements } from "../src/lib/tasks/action-requirements";
import { ALL_TYPES, SAMPLE, type TaskOptions, type TaskType } from "../src/lib/tasks/catalog";
import { cleanOpts, parseImport } from "../src/lib/tasks/import-json";
import { parseAttachedJson } from "../src/lib/tasks/exercise-attachment";

function fixture(type: TaskType, options: TaskOptions = {}, content = SAMPLE[type] ?? "Apple — Fruit") {
  return { id: "synthetic", type, options, content };
}
type Task = ReturnType<typeof fixture>;
function classify(task: Task, payload = {}, context = {}) {
  const step = describeHomework(task, payload);
  const r = actionRequirements(task, step, context);
  if (!Object.keys(context).length) assert.deepEqual(r, step.requirements);
  return r;
}

// One executable matrix shared by Student and Live Classroom.
// Expected modes on an unstarted task: M no microphone, Q quiet, W written, S short.
const matrix: Record<TaskType, string> = {
  image: "", video: "", audio: "", text: "", wordset: "", vocab: "", info: "", note: "", link: "", divider: "",
  gap: "MQWS", drag: "MQ", dropdown: "MQS", test: "MQS", tf: "MQS", pairs: "MQ", columns: "MQ", freecolumns: "MQW", freerank: "MQ",
  picture: "MQ", sentence: "MQ", textorder: "MQ", letters: "MQ", essay: "MQW", open: "MQW",
  record: "", speak: "", errors: "MQWS", mark: "MQ", transform: "MQWS", translate: "MQWS",
  dictation: "M", crossword: "MQW",
};
function modes(task: Task, payload = {}, context = {}) {
  const r = classify(task, payload, context);
  assert.equal(r.shortCount, r.shortItems.length);
  for (const d of Object.values(r.modes)) assert.equal(d.allowed, d.reason === null);
  return (r.modes.noMicrophone.allowed ? "M" : "") + (r.modes.quiet.allowed ? "Q" : "") +
    (r.modes.written.allowed ? "W" : "") + (r.modes.short.allowed ? "S" : "");
}
for (const type of ALL_TYPES) assert.equal(modes(fixture(type)), matrix[type], type);

// 05-01, 05-02: no title matching, no inference from neighbouring materials or optional playback.
const plain = { ...fixture("test"), title: "Audio" };
assert.equal(modes(plain), "MQS");
assert.equal(modes(plain, {}, { source: "video" }), "M");
assert.equal(modes(fixture("test", { tags: { skill: "listening" } })), "M");
assert.equal(modes(fixture("gap", { homeworkContext: "audio" })), "M");
assert.equal(modes(fixture("text", { markable: true })), "");
assert.equal(modes(fixture("text", { markable: true, markRequired: true })), "MQ");
assert.equal(modes(fixture("mark", { markRequired: false })), "");
assert.equal(modes(fixture("gap", { mode: "drag", split: true, seriesSize: 1 })), "MQ");

// 05-03: opening an existing response is different from playing or replacing it.
for (const type of ["record", "speak"] as const) {
  const task = fixture(type, { homeworkContext: "independent" });
  assert.equal(classify(task).microphone, true);
  const saved = { recording: "synthetic", hwDraft: true };
  assert.equal(modes(task, saved), "MQ");
  assert.equal(modes(task, saved, { previewRecording: true }), "M");
  assert.equal(modes(task, { recording: "synthetic" }), "");
  assert.equal(describeHomework(task, saved, false, true).requirements?.microphone, true);
}
const talk = fixture("speak", { aiTalk: true });
assert.equal(modes(talk), "M");
assert.equal(classify(talk).textInput, true);
assert.equal(modes(talk, { talk: [{ role: "user", text: "Hello" }] }), "MQ");
assert.equal(modes(talk, {}, { oralExam: true }), "");

// 05-04: P1 numbers are positions of the displayed controls, not line numbers or option indices.
const gaps = fixture("gap", { split: true, seriesSize: 1 }, "A [one] B [two].\nC [three].");
const partial = { val: { "0:1": "one" } };
const step = { ...describeHomework(gaps, partial), batch: "b", generation: 3 };
assert.deepEqual(step.requirements?.shortItems, [2, 3]);
assert.match(homeworkUrl("lesson", step), /err=0&generation=3&batch=b&item=2#task-synthetic$/);
assert.deepEqual(classify(plain, { ans: { 0: [1] } }).shortItems, [2]);
assert.deepEqual(actionRequirements(gaps, { ...step, missing: [3] }).shortItems, [3]);
const checked = describeHomework(gaps, { ...partial, checked: true });
assert.equal(checked.phase, "completed");
assert.deepEqual(checked.requirements?.shortItems, []);
assert.deepEqual(orderedActions([checked]), []);
assert.equal(modes(gaps, { val: { "0:1": "a", "0:3": "b", "1:1": "c" } }), "MQ");
assert.deepEqual(classify(fixture("translate", {}, "A → Key\nB"), { checked: true, val: { 0: "A" } }).shortItems, [2]);

// 05-05: context, indivisible sets, timer and navigation restrictions.
assert.equal(modes(fixture("test", {}, "*A shared story*\n\nQuestion?\na*\nb")), "MQ");
assert.equal(modes(fixture("translate", { homeworkContext: "reading" })), "MQW");
assert.equal(modes(fixture("textorder", { fixed: [0] })), "MQ");
assert.equal(modes(fixture("essay", { homeworkContext: "independent" })), "MQW");
assert.equal(modes(fixture("open", { homeworkContext: "independent" })), "MQWS");
assert.equal(modes(fixture("dictation", { homeworkContext: "independent" })), "MS");
assert.equal(modes(gaps, {}, { checkpoint: true }), "");
assert.equal(modes(gaps, {}, { navigation: false }), "");
assert.equal(modes(fixture("test", { limitSec: 30 })), "MQ");
assert.equal(modes(fixture("errors", {}, "Invalid")), "");

// 05-06: old imports, unknowns, no leakage of content or metadata.
const unknown = classify(fixture("test", { homeworkContext: "uncertain" }));
assert.equal(unknown.sound, null);
assert.equal(unknown.modes.quiet.reason, "unknown");
assert.equal(modes(plain, {}, { source: "unknown" }), "");
assert.equal(modes({ ...plain, type: "future" as TaskType }), "");
const privateTask = fixture("gap", { teacherKey: "PRIVATE", help: { hidden: true, vocab: "PRIVATE" },
  tags: { traps: ["PRIVATE"] }, src: "PRIVATE" }, "PRIVATE [PRIVATE]");
assert.doesNotMatch(JSON.stringify(classify(privateTask)), /PRIVATE/);
assert.equal(modes(fixture("gap", { teacherOnly: true })), "");

// 05-07: JSON lesson, single attachment and server whitelist preserve the same metadata.
for (const homeworkContext of [undefined, "audio", "video", "reading", "uncertain", "independent"] as const) {
  const task = fixture("gap", { homeworkContext, mode: "drag" });
  const raw = JSON.stringify({ tasks: [structuredClone(task)] });
  const imported = parseImport(raw)!.units[0].lessons[0].tasks[0];
  const options = cleanOpts(imported.options, imported.type);
  assert.equal(options.homeworkContext, homeworkContext);
  assert.equal(options.mode, "drag");
  assert.equal(imported.content, task.content);
  assert.equal(imported.type, task.type);
  assert.equal(parseAttachedJson(raw)!.drafts[0].options?.homeworkContext, homeworkContext);
}
for (const original of [
  talk, fixture("speak", { aiTalk: true, aiMins: 3 }), fixture("record", { limitSec: 90 }),
  fixture("textorder", { fixed: [0, 2] }), fixture("test", { tags: { skill: "listening" } }),
  fixture("text", { markable: true, markRequired: true }), fixture("errors"),
]) {
  const copy = parseImport(JSON.stringify({ tasks: [original] }))!.units[0].lessons[0].tasks[0];
  const options = cleanOpts(copy.options, copy.type);
  assert.deepEqual(options, original.options);
  assert.equal(copy.content, original.content);
  assert.deepEqual(classify({ ...original, options }), classify(original));
}
assert.deepEqual(cleanOpts({ aiTalk: true, limitSec: -1 }, "record"), {});
assert.equal(cleanOpts({ homeworkContext: "bad" as never }, "test").homeworkContext, "uncertain");
console.log("05-01…07 homework action requirements OK", ALL_TYPES.length, "types");
