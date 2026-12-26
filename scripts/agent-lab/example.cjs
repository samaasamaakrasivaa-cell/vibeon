// A role agent can replace this callback with a trusted, local Playwright scenario.
const assert = require("node:assert/strict");

module.exports = async ({ teacher, student, lessonId, taskId }) => {
  assert.equal((await teacher.goto("/teacher/homework")).status(), 200);
  assert.equal(new URL(teacher.url()).pathname, "/teacher/homework");
  assert.equal((await student.goto("/class/" + lessonId + "?tab=homework&err=0#task-" + taskId)).status(), 200);
  await student.locator("#task-" + taskId).waitFor({ state: "attached" });
};
