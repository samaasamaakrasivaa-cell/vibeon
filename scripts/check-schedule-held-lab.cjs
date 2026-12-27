// Agent Lab run seeds one completed lesson yesterday in UTC.
const assert = require("node:assert/strict");

module.exports = async ({ teacher, student, lessonId }) => {
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  await teacher.goto("/teacher/schedule?w=" + yesterday);
  const count = teacher.locator('[aria-live="polite"]').filter({ hasText: "Проведено уроков" });
  const expectCount = async n => {
    await count.getByText(String(n), { exact: true }).waitFor();
    assert.equal(await count.innerText(), "Проведено уроков: " + n);
  };
  await teacher.locator('[data-lesson="' + lessonId + '"]').waitFor();
  await teacher.getByRole("link", { name: /Начислено за неделю/ }).waitFor();
  await expectCount(1);
  await teacher.setViewportSize({ width: 360, height: 800 });
  await teacher.getByRole("link", { name: "Следующая неделя" }).click();
  await expectCount(0);
  const box = await count.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 360);
  await teacher.getByRole("link", { name: "Предыдущая неделя" }).click();
  await expectCount(1);
  assert.equal((await student.goto("/student/schedule")).status(), 200);
  assert.equal(await student.getByText(/Проведено уроков/).count(), 0);
};
