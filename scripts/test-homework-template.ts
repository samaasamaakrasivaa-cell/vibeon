import assert from "node:assert/strict";
import { classroomHomework, homeworkTaskIds, homeworkWithHistory } from "../src/lib/class/homework-template";
import { assignedHomeworkTasks, setHomeworkAssignment } from "../src/lib/tasks/homework-selection";

const fields = { taskIds: [], extraTaskIds: ["b1"], removedTaskIds: ["a-removed"], taskOrder: ["b1"], wordTraining: [],
  teacherComment: "Review B", manual: true };
const live = { hwByTemplate: {
  a: { taskIds: ["a1"], extraTaskIds: ["a2", "a-removed"], taskOrder: ["a2", "a1"], wordTraining: ["new"] },
  b: { extraTaskIds: ["b-previously-removed"] },
} };
const restored = homeworkWithHistory(fields, live, "b");
assert.deepEqual(homeworkTaskIds(restored), ["b1", "a2", "a1"]);
assert.deepEqual(restored.taskOrder, ["b1", "a2", "a1"]);
assert.deepEqual(restored.wordTraining, ["new"]);
assert.equal(restored.teacherComment, "Review B");
assert.deepEqual(homeworkTaskIds(classroomHomework(null, {}, "b")), []);
assert.deepEqual(fields.extraTaskIds, ["b1"]);

const afterSwitch = { ...live, hwHistoryRestored: true };
assert.deepEqual(homeworkWithHistory(restored, afterSwitch, "a"), restored);
const removed = { ...restored, ...setHomeworkAssignment(restored, [{ id: "a1", section: "homework" }], false) };
assert.deepEqual(homeworkTaskIds(homeworkWithHistory(removed, afterSwitch, "a")), ["b1", "a2"]);
const tasks = [
  { id: "a1", section: "homework", hidden: false, homeworkOnly: true },
  { id: "a2", section: "homework", hidden: false, homeworkOnly: true },
  { id: "b-legacy", section: "homework", hidden: false },
];
assert.deepEqual(assignedHomeworkTasks(tasks, { ...removed, manual: false }).map(({ id }) => id), ["b-legacy", "a2"]);
assert.deepEqual(homeworkWithHistory(fields, { hwByTemplate: { a: { extraTaskIds: 123 } } }, "b"), fields);

console.log("Homework history, retained removals and template switching: passed");

import { homeworkMaterialTitle } from "../src/lib/class/homework-material-title";
assert.equal(homeworkMaterialTitle([{sourceTitle:"Original"}, {sourceTitle:"Original"}], "Replacement"), "Original");
assert.equal(homeworkMaterialTitle([{sourceTitle:"Original"}, {sourceTitle:"New"}], "Replacement"), "Original · New");
assert.equal(homeworkMaterialTitle([], "Replacement"), "Replacement");
