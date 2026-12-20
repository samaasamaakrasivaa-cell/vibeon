import test from "node:test";
import assert from "node:assert/strict";
import { describeHomework, orderedActions, type StepInfo } from "../src/lib/homework-progress";
import { activity, homeworkPlanVersion, markActivity, milestonesKey } from "../src/lib/homework-milestones";
import { homeworkTarget, isHomeworkTarget, resolveHomeworkTarget } from "../src/lib/study/homework-target";

const lessonId = "lesson-1";
const dueAt = new Date(500);
const task = { id: "phrases", type: "transform", content: "A → One\nB → Two", options: {} };
const exercise = { ...describeHomework(task, {}), batch: "legacy" };
const audio = { ...describeHomework({ ...task, type: "record", id: "record" }, {}), batch: "legacy" };
const material = { ...exercise, id: "material", phase: "material" } as const;
const another = { ...exercise, id: "recent", batch: "2026-03-03T19:00:00.000Z", issued: 400 };
const all = [exercise, material, audio, another];
const row = (steps: StepInfo[]) => ({
  lesson: { id: lessonId, homework: { dueAt } }, title: "Unit",
  assignedTasks: steps.map(s => ({ id: s.id, title: s.id === "phrases" ? "Questions" : "" })),
  steps, actions: orderedActions(steps),
});
const single = homeworkTarget(lessonId, all, exercise);
const batch = homeworkTarget(lessonId, all, exercise, true);
const done = (s: StepInfo): StepInfo => ({ ...s, phase: "completed", action: "view" });

test("04-02 stable identity, no answer, title, supplied line or extra fields in a target", () => {
  const partial = { ...describeHomework(task, { val: { 0: "private" } }), batch: "legacy" };
  assert.deepEqual(homeworkTarget(lessonId, all, partial), single);
  assert.deepEqual(homeworkTarget(lessonId, [...all].reverse(), audio, true), batch);
  assert.ok(isHomeworkTarget(single) && isHomeworkTarget(batch) && isHomeworkTarget(homeworkTarget(lessonId, all, another)));
  assert.doesNotMatch(JSON.stringify(single), /private|Questions/);
  for (const bad of [null, [], { ...single, ref: "wrong" }, { ...single, taskId: undefined },
    { ...single, lessonId: "#" }, { ...single, version: "X".repeat(65537) }]) assert.equal(isHomeworkTarget(bad), false);
  const target = resolveHomeworkTarget(row([another, partial]), single);
  assert.equal(target.status, "open");
  assert.equal(target.dueAt, dueAt);
  assert.equal(target.title, "Questions");
  assert.equal(target.index, 2);
  assert.match(target.href, /generation=0&batch=legacy&planVersion=0&item=2#task-phrases$/);
});

test("04-04 invalidation survives removing and restoring the same assignment, then another review", () => {
  let live = {};
  const event = (events: Parameters<typeof markActivity>[2]) => {
    live = { [milestonesKey]: markActivity(live, [exercise.id], events, null, 1000) };
    return { ...exercise, planVersion: homeworkPlanVersion(live, exercise.id, 0) };
  };
  assert.equal(resolveHomeworkTarget(row([event(["opened", "started"])]), single).status, "open");
  const restored = event(["withdrawn"]);
  assert.equal(resolveHomeworkTarget(row([restored]), single).status, "unavailable");
  const restoredTarget = homeworkTarget(lessonId, [restored], restored);
  const restoredAgain = event(["withdrawn"]);
  assert.equal(resolveHomeworkTarget(row([restoredAgain]), restoredTarget).status, "unavailable");
  const plan = homeworkTarget(lessonId, [restoredAgain], restoredAgain);
  assert.equal(resolveHomeworkTarget(row([done(event(["completed"]))]), plan).status, "done");
  const revision = { ...event(["returned"]), phase: "revision" } as const;
  assert.equal(resolveHomeworkTarget(row([revision]), plan).status, "unavailable");
  const revisionPlan = homeworkTarget(lessonId, [revision], revision);
  assert.equal(resolveHomeworkTarget(row([revision]), revisionPlan).status, "open");
  const subsequentRevision = { ...revision, ...event(["returned"]), phase: "revision" } as const;
  assert.equal(resolveHomeworkTarget(row([subsequentRevision]), revisionPlan).status, "unavailable");
  assert.equal(activity(live, exercise.id, 0).completed, 1000);
  assert.equal(homeworkPlanVersion(live, exercise.id, 1), 0);
});

test("04-04 missing, changed, foreign or blocked target never falls back to another assignment", () => {
  for (const item of [undefined, row([another]), { ...row(all), lesson: { id: "other", homework: { dueAt } } },
    row([{ ...exercise, generation: 1 }]), row([{ ...exercise, batch: another.batch }]),
    row([{ ...exercise, phase: "blocked" }, another])]) {
    assert.equal(resolveHomeworkTarget(item, single).status, "unavailable");
  }
  assert.equal(resolveHomeworkTarget(row([exercise, audio]), batch).status, "unavailable");
  assert.equal(resolveHomeworkTarget(row([...all, { ...exercise, id: "more" }]), batch).status, "unavailable");
  assert.equal(resolveHomeworkTarget(row([exercise, material, { ...audio, generation: 1 }]), batch).status, "unavailable");
  assert.equal(resolveHomeworkTarget(row([done(exercise), material, { ...audio, phase: "blocked" }]), batch).status, "unavailable");
  assert.equal(resolveHomeworkTarget(row(all), { ...single, version: batch.version }).status, "unavailable");
});

test("04-05, 04-06, 04-09 completion advances only within the chosen batch, including checks with skips", () => {
  const checked = { ...describeHomework(task, { checked: true }), batch: exercise.batch };
  const draft = { ...describeHomework({ ...task, type: "record", id: "record" }, { recording: "file", hwDraft: true }), batch: audio.batch };
  const updated = row([checked, material, draft, another]);
  assert.equal(resolveHomeworkTarget(updated, single).status, "done");
  const target = resolveHomeworkTarget(updated, batch);
  assert.equal(target.status, "open");
  assert.equal(target.step.id, "record");
  assert.equal(target.step.action, "submit");
  assert.equal(target.title, "Unit");
  assert.equal(resolveHomeworkTarget(row([done(exercise), material, done(audio), another]), batch).status, "done");
});

test("04-09 active class and group timers and regulated exercises stay on the original path", () => {
  const item = row([exercise]);
  assert.equal(resolveHomeworkTarget({ ...item, groupTimer: { left: 30 } }, single).status, "unavailable");
  assert.equal(resolveHomeworkTarget({ ...item, lesson: { ...item.lesson, live: { timer: { endsAt: Date.now() + 30000 } } } }, single).status, "unavailable");
  for (const options of [{ limitSec: 30 }, { checkpointAudio: ["file"] }, { hidden: true }]) {
    const assignedTasks = item.assignedTasks.map(t => ({ ...t, options }));
    assert.equal(resolveHomeworkTarget({ ...item, assignedTasks }, single).status, "unavailable");
  }
  assert.equal(resolveHomeworkTarget({ ...item, groupTimer: { left: 0 } }, single).status, "open");
});

test("04-08 batch follows the current minimum, but a personal plan for optional work carries no deadline", () => {
  const optional = { ...exercise, priority: "recommended", version: 1, phase: "revision" } as const;
  const mixed = row([optional, material, audio]);
  const next = resolveHomeworkTarget(mixed, batch);
  assert.equal(next.status, "open");
  assert.equal(next.step.id, audio.id);
  assert.equal(next.dueAt, dueAt);
  const optionalOnly = resolveHomeworkTarget(row([optional, material, done(audio)]), batch);
  assert.equal(optionalOnly.status, "open");
  assert.equal(optionalOnly.step.id, optional.id);
  assert.equal(optionalOnly.dueAt, null);
  const personal = resolveHomeworkTarget(mixed, single);
  assert.equal(personal.status, "open");
  assert.equal(personal.step.id, exercise.id);
  assert.equal(personal.dueAt, null);
  const promoted = resolveHomeworkTarget(row([{ ...optional, priority: "essential", priorityDue: null, version: 2 }]), single);
  assert.equal(promoted.status, "open");
  assert.equal(promoted.dueAt, null);
});

test("04-09 locked formats and active exam checks never open a planned return", () => {
  assert.equal(resolveHomeworkTarget(row([{ ...exercise, locked: true }]), single).status, "unavailable");
  for (const key of ["checkpoint", "placement", "fixedVolume", "exam", "ege38", "speaking4"]) {
    const item = row([exercise]);
    const assignedTasks = item.assignedTasks.map(t => ({ ...t, options: { [key]: true } }));
    assert.equal(resolveHomeworkTarget({ ...item, assignedTasks }, single).status, "unavailable");
  }
  assert.equal(exercise.requirements?.modes.short.allowed, true);
  assert.equal(audio.requirements?.modes.noMicrophone.allowed, false);
});
