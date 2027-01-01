import assert from "node:assert/strict";
import { TYPES, SAMPLE } from "../src/lib/tasks/catalog";
import { freeColumns, emptyPlacement, validSort } from "../src/lib/tasks/free-columns";
import { progressOf } from "../src/lib/tasks/progress";
import { parseImport } from "../src/lib/tasks/import-json";
import { validateBuilderTask } from "../src/lib/tasks/builder-validation";
import { countsAsAutoCheckedHomework, homeworkTaskDone, canReviewHomeworkTask } from "../src/lib/homework-review";
import { revisionSlots } from "../src/lib/tasks/revision-slots";

for (const type of ["freecolumns", "freerank"] as const) {
  const task = { id: "fixture", type, content: SAMPLE[type]!, options: {}, title: "Discussion" };
  assert(!TYPES[type].checkable && !canReviewHomeworkTask(type));
  assert.equal(countsAsAutoCheckedHomework(type, "SUBMITTED", false), false);
  assert(validateBuilderTask(type, task.content).ok);
  assert(!validateBuilderTask(type, "Single line").ok);
  const imported = parseImport(JSON.stringify({ ...task, options: { checkMode: "instant", teacherKey: "hidden" } }))!
    .units[0].lessons[0].tasks[0];
  assert.equal(imported.type, type);
  assert.equal(imported.content, task.content);
  assert(!imported.options?.teacherKey && !imported.options?.checkMode);
  const p =
    type === "freecolumns"
      ? { ...emptyPlacement(freeColumns(task.content)!), targets: [1, 2] }
      : { order: [3, 4, 0, 1, 2, 5], own: [], draft: null, finished: false };
  assert(validSort(task, p));
  assert.equal(homeworkTaskDone(task, { place: p }), false);
  const completed = { place: { ...p, finished: true } };
  assert.equal(homeworkTaskDone(task, completed), true);
  assert(progressOf(task, completed)?.every((step) => step === "done"));
  assert(!validSort(task, { ...p, checked: true }));
  assert(!validSort(task, { ...p, targets: [-1, 0], finished: true }));
  assert(!validSort(task, { ...p, order: [1, 1, 2, 3, 4, 5] }));
  assert(!validSort(task, { ...p, order: [0, 1, 2, 3, 4, 7] }));
  assert(!validSort(task, { ...p, targets: [3, 0] }));
  if (type === "freecolumns") {
    assert(!validSort(task, { ...p, draft: "unsaved", finished: true }));
    assert(!validSort(task, { ...p, own: [{ text: " ", to: 1 }] }));
    assert(!validSort(task, { ...p, own: [{ text: "text", to: 7 }] }));
  }
  const changed = { ...task, content: task.content + "\nNew option" };
  assert(!validSort(changed, p));
  assert.equal(revisionSlots(task, changed).carry(completed, []).place, undefined);
}
assert(!freeColumns("Keep\nKEEP\n---\nexample"));
assert.equal(freeColumns("A: B\nC, D\n---\nA, B\nA, B")?.items.length, 2);
assert.equal(TYPES.columns.checkable, true);
assert.equal(TYPES.textorder.checkable, true);
console.log(
  "Free sorting: assignments, neutral progress, schema, JSON, invalid permutations and revision isolation passed",
);
