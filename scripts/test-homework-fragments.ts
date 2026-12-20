import assert from "node:assert/strict";
import test from "node:test";
import { describeHomework, homeworkUrl, type StepInfo } from "../src/lib/homework-progress";
import { fragmentRules, fragments, fragmentText, type Conditions } from "../src/lib/study/fragments";

const task = (type: string, content = "Question", options = {}) => ({ id: type, type, content, options });
const exercises = task("transform", Array.from({ length: 12 }, (_, i) => `Text ${i} | WORD → Answer`).join("\n"));
const recording = task("record");
const quiet = { minutes: 5, mode: "noMic" } as const;

test("04-07 · short work uses the P1 steps, does not truncate or change the assignment", () => {
  const values = Array.from({ length: 12 }, (_, i) => i === 6 || i === 10 ? "" : "Answer");
  const steps = [describeHomework(recording, {}), describeHomework(exercises, { val: values })];
  const before = structuredClone(steps);
  const rules = fragmentRules(steps, [recording, exercises]);
  const { matches, required } = fragments(steps, rules, quiet);
  assert.equal(required.length, 2);
  assert.equal(matches.length, 1);
  const [{ step, items }] = matches;
  assert.equal(step.id, "transform");
  assert.deepEqual(items, [7, 11]);
  assert.deepEqual(fragmentText(step, items, false), ["Остались две фразы", "Открыть № 7"]);
  assert.match(homeworkUrl("class", step), /item=7#task-transform/);
  assert.deepEqual(before, steps);

  steps[1] = describeHomework(exercises, { val: values.map(() => "Answer") });
  assert.equal(fragments(steps, fragmentRules(steps, [recording, exercises]), quiet).matches[0].step.action, "check");
  steps[1] = describeHomework(exercises, { val: values, checked: true });
  assert.equal(steps[1].phase, "completed");
  const after = fragments(steps, fragmentRules(steps, [recording, exercises]), quiet);
  assert.equal(after.matches.length, 0);
  assert.deepEqual(after.required, [steps[0]]);
});

test("04-07 · 5, 10 and 15 minutes bound independent rows only, not text, audio or essays", () => {
  const tasks = [exercises, task("essay"), task("dictation", "One\nTwo\nThree"), task("gap", "Read [one] and [two].")];
  const steps = tasks.map(t => describeHomework(t, {}));
  const rules = fragmentRules(steps, tasks);
  for (const minutes of [0, 5, 10, 15] as const) {
    const { matches } = fragments(steps, rules, { minutes, mode: "any" });
    assert.deepEqual(matches.map(m => m.items.length), [minutes / 5 * 2, 0, 0, 0]);
  }
});

test("04-08 · keep P1 priority, identify optional work and exclude blocked or unavailable steps", () => {
  const tasks = [task("vocab", "garden"), recording, task("essay"), task("errors", "No markup"), task("gap", "[answer]", { teacherOnly: true })];
  const steps = tasks.map(t => describeHomework(t, {}, false, t.type === "essay"));
  const rules = fragmentRules(steps, tasks);
  const all = fragments(steps, rules, { minutes: 0, mode: "any" });
  assert.deepEqual(all.matches.map(m => m.step.id), ["essay", "record", "vocab"]);
  const two = [steps[0], steps[1]];
  const optional = fragments(two, fragmentRules(two, tasks), quiet);
  assert.equal(optional.matches[0].step.phase, "material");
  assert.equal(optional.required.length, 1);
  const empty = fragments(two, fragmentRules(two, tasks), { minutes: 5, mode: "written" });
  assert.equal(empty.matches.length, 0);
  assert.equal(empty.required.length, 1);
});

test("04-09 · a saved recording can be heard without a microphone, never re-recorded or split", () => {
  const tasks = [recording, task("letters", "key — clue", { limitSec: 30 }), task("dictation", "One\nTwo")];
  const steps = tasks.map(t => describeHomework(t, t === recording ? { recording: "file", hwDraft: true } : {}));
  const rules = fragmentRules(steps, tasks);
  const { matches } = fragments(steps, rules, quiet);
  assert.deepEqual(matches.map(m => m.step.id), ["record", "dictation"]);
  assert.equal(fragmentText(matches[0].step, [], true)[1], "Listen");
  for (const mode of ["silent", "written"] as const) assert.equal(fragments(steps, rules, { minutes: 15, mode }).matches.length, 0);
});

test("04-09 · preserve shared media and batch boundaries, expose no keys or links", () => {
  const tasks = [task("audio", "", { src: "private" }), task("open", "Question", { teacherKey: "private" }), exercises, task("test", "Q\nA*\nB")];
  const steps: StepInfo[] = tasks.map((t, i) => ({ ...describeHomework(t, {}), batch: i < 2 ? "a" : "b" }));
  const rules = fragmentRules(steps, tasks);
  assert.doesNotMatch(JSON.stringify(rules), /private|Question|Answer/);
  const available = (mode: Conditions["mode"]) => fragments(steps, rules, { mode, minutes: 10 }).matches.map(m => m.step.id);
  assert.deepEqual(available("noMic"), ["open", "transform", "test", "audio"]);
  assert.deepEqual(available("silent"), ["transform", "test"]);
  assert.deepEqual(available("written"), ["transform"]);
});
