import assert from "node:assert/strict";
import test from "node:test";
import { describeHomework, homeworkUrl, type StepInfo } from "../src/lib/homework-progress";
import { actionRequirements } from "../src/lib/tasks/action-requirements";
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
  const ready = fragments(steps, fragmentRules(steps, [recording, exercises]), quiet);
  assert.equal(ready.suggestion?.step.action, "check");
  assert.equal(ready.matches.length, 0);
  steps[1] = describeHomework(exercises, { val: values, checked: true });
  assert.equal(steps[1].phase, "completed");
  const after = fragments(steps, fragmentRules(steps, [recording, exercises]), quiet);
  assert.equal(after.matches.length, 0);
  assert.deepEqual(after.required, [steps[0]]);
});

test("04-07 · 5, 10 and 15 minutes bound independent rows only, not text, audio or essays", () => {
  const tasks = [exercises, task("essay"), task("dictation", "One\nTwo\nThree"), task("gap", "Read [one] and [two].", { homeworkContext: "reading" })];
  const steps = tasks.map(t => describeHomework(t, {}));
  const rules = fragmentRules(steps, tasks);
  for (const minutes of [0, 5, 10, 15] as const) {
    const { matches } = fragments(steps, rules, { minutes, mode: "any" });
    assert.deepEqual(matches.map(m => m.items.length), minutes ? [minutes / 5 * 2] : [0, 0, 0, 0]);
  }
});

test("04-08 · P1 priorities order eligible work and keep essential counts in optional and empty results", () => {
  const tasks = [recording, task("tf", "Statement — T"), task("test", "Q\nA*\nB"), task("vocab", "garden")];
  const steps: StepInfo[] = tasks.map(t => describeHomework(t, {}, false, t.type === "tf"));
  steps[1].priority = "extra";
  steps[2].priority = "recommended";
  const rules = fragmentRules(steps, tasks);
  const all = fragments(steps, rules, { minutes: 0, mode: "any" });
  assert.deepEqual(all.matches.map(m => m.step.id), ["record", "test", "tf"]);
  const optional = fragments(steps, rules, quiet);
  assert.equal(optional.suggestion?.step.priority, "recommended");
  assert.deepEqual(optional.required, [steps[0]]);
  assert.equal(optional.later?.id, "record");
  const extra = fragments([steps[0], steps[1]], rules, { minutes: 0, mode: "silent" });
  assert.equal(extra.suggestion?.step.priority, "extra");
  assert.equal(extra.later?.id, "record");
  const empty = fragments(steps, rules, { minutes: 5, mode: "written" });
  assert.equal(empty.matches.length, 0);
  assert.equal(empty.suggestion, undefined);
  assert.equal(empty.later?.id, "record");
  assert.equal(empty.required.length, 1);
});

test("04-09 · a saved recording can be heard without a microphone, never re-recorded or split", () => {
  const tasks = [recording, task("letters", "key — clue", { limitSec: 30 }), task("dictation", "One\nTwo")];
  const steps = tasks.map(t => describeHomework(t, t === recording ? { recording: "file", hwDraft: true } : {}));
  const rules = fragmentRules(steps, tasks);
  const { matches } = fragments(steps, rules, { minutes: 0, mode: "noMic" });
  assert.deepEqual(matches.map(m => m.step.id), ["record", "dictation"]);
  assert.equal(fragmentText(matches[0].step, [], true)[1], "Listen");
  assert.equal(steps[0].requirements?.modes.quiet.allowed, true); // submit alone is silent
  assert.equal(fragments(steps, rules, quiet).suggestion?.step.action, "submit");
  for (const mode of ["silent", "written"] as const) {
    assert.equal(fragments(steps, rules, { minutes: 0, mode }).matches.length, 0);
    assert.equal(fragments(steps, rules, { minutes: 15, mode }).suggestion, undefined);
  }
});

test("04-09 · respect explicit sources instead of neighbours and expose no keys or links", () => {
  const tasks = [task("audio", "", { src: "private" }), task("open", "Question", { teacherKey: "private" }), exercises,
    task("test", "Q\nA*\nB", { homeworkContext: "audio" }), task("dictation", "One\nTwo", { homeworkContext: "independent" })];
  const steps = tasks.map(t => describeHomework(t, {}));
  const rules = fragmentRules(steps, tasks);
  assert.doesNotMatch(JSON.stringify(rules), /private|Question|Answer/);
  const available = (mode: Conditions["mode"], minutes: Conditions["minutes"] = 0) =>
    fragments(steps, rules, { mode, minutes }).matches.map(m => m.step.id);
  assert.deepEqual(available("noMic"), ["open", "transform", "test", "dictation"]);
  assert.deepEqual(available("silent"), ["open", "transform"]);
  assert.deepEqual(available("written", 10), ["transform"]);
  assert.deepEqual(available("noMic", 10), ["transform", "dictation"]);
});

test("04-09 · locked, unknown, missing, blocked and navigation-restricted actions stay out of all modes", () => {
  const tasks = [task("open"), task("essay", "Question", { homeworkContext: "uncertain" }), task("gap", "[answer]"),
    task("errors", "No markup"), recording, task("test", "Q\nA*\nB", { teacherOnly: true })];
  const steps = tasks.map(t => describeHomework(t, {}));
  steps[0].locked = true;
  delete steps[2].requirements;
  steps[4].requirements = actionRequirements(recording, steps[4], { navigation: false });
  const rules = fragmentRules(steps, tasks);
  assert.deepEqual(rules, {});
  assert.equal(fragments(steps, rules, { mode: "any", minutes: 0 }).suggestion, undefined);
});

test("04-09 · a typed dialogue can play sound and a shared drag bank stays whole", () => {
  const tasks = [task("speak", "Discuss", { aiTalk: true }), task("gap", "A [cat].\nA [dog].", { mode: "drag" })];
  const steps = tasks.map(t => describeHomework(t, {}));
  const rules = fragmentRules(steps, tasks);
  const ids = (mode: Conditions["mode"], minutes: Conditions["minutes"] = 0) =>
    fragments(steps, rules, { mode, minutes }).matches.map(m => m.step.id);
  assert.deepEqual(ids("noMic"), ["speak", "gap"]);
  assert.deepEqual(ids("silent"), ["gap"]);
  assert.deepEqual(ids("written"), []);
  assert.deepEqual(ids("any", 5), []);
});
