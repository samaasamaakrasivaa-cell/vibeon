import assert from "node:assert/strict";
import { projectHomework, type HwFields } from "../src/lib/class/homework-template";

const blank = (): HwFields => ({ taskIds: [], extraTaskIds: [], removedTaskIds: [], taskOrder: [], wordTraining: [], teacherComment: null });
const owner = (id: string) => (id === "task-a" ? "lesson-a" : id === "task-b" ? "lesson-b" : null);

const saved = projectHomework({ ...blank(), extraTaskIds: ["task-a"], teacherComment: "про пропуски", byTemplate: {} }, "lesson-a", owner);
assert.deepEqual(saved.active.extraTaskIds, ["task-a"]);
assert.equal(saved.active.teacherComment, "про пропуски");

const other = projectHomework({ ...saved.active, byTemplate: saved.byTemplate }, "lesson-b", owner);
assert.deepEqual(other.active.extraTaskIds, []);
assert.equal(other.active.teacherComment, null);
assert.deepEqual(other.byTemplate["lesson-a"].extraTaskIds, ["task-a"]);
assert.equal(other.byTemplate["lesson-a"].teacherComment, "про пропуски");

const withB = projectHomework({ ...other.active, extraTaskIds: ["task-b"], wordTraining: ["new"], byTemplate: other.byTemplate }, "lesson-b", owner);
assert.deepEqual(withB.active.extraTaskIds, ["task-b"]);
assert.deepEqual(withB.byTemplate["lesson-a"].extraTaskIds, ["task-a"]);

const back = projectHomework({ ...withB.active, byTemplate: withB.byTemplate }, "lesson-a", owner);
assert.deepEqual(back.active.extraTaskIds, ["task-a"]);
assert.equal(back.active.teacherComment, "про пропуски");
assert.deepEqual(back.byTemplate["lesson-b"].extraTaskIds, ["task-b"]);
assert.deepEqual(back.byTemplate["lesson-b"].wordTraining, ["new"]);

console.log("homework template: ok");
