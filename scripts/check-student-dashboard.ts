import assert from "node:assert/strict";
import { dashboardWeekWindow } from "../src/lib/dashboard-week";
import { checkpointProgress } from "../src/lib/student/test-progress";
import type { Definition } from "../src/lib/checkpoints/definition";
import type { Revision } from "../src/lib/checkpoints/revisions";

const definition: Definition = {
  title: "Test", version: 1, level: "A2",
  stages: [{ title: "Stage", graded: true, hints: false, tasks: [
    { type: "info", title: "Read", content: "Instructions" },
    { type: "open", title: "Answer", content: "Question A\nQuestion B" },
    { type: "record", title: "Speak", content: "Record your answer" },
  ] }],
};
const first = { "0:1:0": { value: "Hello", unknown: false } };
const data = { definition };
assert.deepEqual(checkpointProgress(data, {}, false).progress, { total: 3, done: 0, unit: "questions" });
assert.equal(checkpointProgress(data, { ...first, "0:1:1": { value: " ", unknown: false } }, false).progress.done, 1);
assert.equal(checkpointProgress(data, {
  ...first, "0:1:1": { value: "", unknown: true }, "0:2:0": { value: "", unknown: false, recording: "test" },
}, false).progress.done, 3);
const active: Revision = { id: "r", phase: "open", message: "Revise", requestedAt: "2026-01-01" };
const revision = (phase: Revision["phase"]) => ({ definition, revisions: { "0:1:0": [{ ...active, phase }] } });
assert.deepEqual(checkpointProgress(revision("open"), first, true), {
  revision: "open", progress: { total: 3, done: 2, unit: "questions" },
});
assert.equal(checkpointProgress(revision("submitted"), first, true).revision, "submitted");
assert.equal(checkpointProgress(revision("published"), first, true).revision, undefined);
assert.equal(checkpointProgress({ ...revision("submitted"),
  interim: { version: "v", marks: {}, feedback: {}, attempts: { "0:1:0": "r" }, acceptedAttempts: { "0:1:0": "r" } },
}, first, true).revision, undefined);
assert.equal(dashboardWeekWindow("2026-12-29", "2027-01-06", true).start, "2027-01-05");
assert.equal(dashboardWeekWindow("2026-12-29", "2027-01-06").start, "2026-12-29");
assert.equal(dashboardWeekWindow("2026-12-29", "2026-12-28", true).start, "2026-12-22");
assert.equal(dashboardWeekWindow("2026-12-29", "2027-02-31", true).selected, "2026-12-29");
console.log("Student dashboard checks passed");
