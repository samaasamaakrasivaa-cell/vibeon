import assert from "node:assert/strict";
import { finalGap, gapChange, typedGapMatches } from "../src/lib/tasks/gap-result";
import { progressOf } from "../src/lib/tasks/progress";

const task = { id: "article", type: "gap" as const, content: "[—] [the]", options: {} };
for (const dash of ["-", "‐", "–", "—"]) {
  for (const value of ["-", "‐", "–", "—", " — "]) assert(typedGapMatches(value, [dash]));
  for (const value of ["", " ", ".", "?", "0", "—.", "--"]) assert(!typedGapMatches(value, [dash]));
}
assert(typedGapMatches("The.", ["—", "the"]));
assert(typedGapMatches("I’m here.", ["I am here"]));
assert(!typedGapMatches("—", ["the"]));

const val = { "0:0": ".", "0:2": "the" };
const first = gapChange(task, {}, "checked", true, { gapValues: val }, false)!;
assert.deepEqual(progressOf(task, first), ["bad", "ok"]);
assert.deepEqual(progressOf(task, { ...first, val: { ...val, "0:0": " " } }), ["todo", "ok"]);
assert(gapChange(task, first, "checked", false, {}, false));
const legacy = { ...first, hist: { ...first.hist, "0:0": [{ v: ".", ok: true }] } };
assert.deepEqual(progressOf(task, legacy), ["ok", "ok"]);
assert(finalGap(legacy.hist["0:0"], ".", ["—"], true));
assert.equal(gapChange(task, legacy, "checked", false, {}, false), null);
assert(!typedGapMatches("?", ["—"], legacy.hist["0:0"][0]));
const instant = { ...task, options: { checkMode: "instant" } };
const blur = gapChange(instant, {}, "val", val, { gapField: "0:0" }, false)!;
assert.deepEqual(blur.hist["0:0"], [{ v: ".", ok: false }]);
assert(!finalGap(blur.hist["0:0"], ".", ["—"], false));

// Pre-atomic Check: checked persisted, the separate history request was lost.
const savedCheck = { checked: true, val };
assert.deepEqual(progressOf(task, savedCheck), ["ok", "ok"]);
assert.equal(gapChange(task, savedCheck, "checked", false, {}, false), null);
assert.equal(gapChange(task, savedCheck, "val", {}, {}, false), null);
for (const extra of [{ hist: {} }, { tries: {} }, { testPass: "new" }, { hist: first.hist }]) {
  assert.deepEqual(progressOf(task, { ...savedCheck, ...extra }), ["bad", "ok"]);
}
for (const [input, step] of [["", "todo"], ["  ", "todo"], ["0", "bad"], ["word", "bad"]]) {
  assert.deepEqual(progressOf(task, { checked: true, val: { ...val, "0:0": input } }), [step, "ok"]);
}
const mixed = { checked: true, val: { ...val, "0:2": "wrong" } };
const reset = gapChange(task, mixed, "checked", false, {}, false)!;
assert.deepEqual(reset.val, { "0:0": "." });
assert.deepEqual(reset.hist["0:0"], [{ v: ".", ok: true }]);
assert.equal(gapChange(task, reset, "val", {}, {}, false), null);
const restored = gapChange(task, reset, "checked", true, { gapValues: val }, false)!;
assert.deepEqual(progressOf(task, restored), ["ok", "ok"]);
const fresh = gapChange(task, { val }, "checked", true, {}, false)!;
assert.deepEqual(fresh.hist["0:0"], [{ v: ".", ok: false }]);
assert.deepEqual(progressOf(task, fresh), ["bad", "ok"]);
assert.deepEqual(progressOf({ ...task, options: { checkMode: "instant" } }, savedCheck), ["bad", "ok"]);
