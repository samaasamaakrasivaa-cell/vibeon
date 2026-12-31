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
