// Isolated #632 fixture only. Ordinary logged-in teacher and student sessions.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher, student, lessonId, taskId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  const db = new PrismaClient();
  const { templateId, studentId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  const gap = { type: "gap", content: "Write [yes] and [no].", options: {} };
  await db.task.update({ where: { id: taskId }, data: gap });
  const create = data => db.task.create({ data: { templateId, section: "lesson", ...gap, ...data } });
  const buttonGap = await create({ title: "Gaps" });
  const instant = await create({ title: "Instant", options: { checkMode: "instant" } });
  const test = await create({ title: "Test", type: "test", content: "Select fruits.\napple*\nbanana*\nmouse" });
  const saved = async id => (await db.answer.findUnique({ where: {
    lessonInstanceId_taskId_studentId: { studentId, lessonInstanceId: lessonId, taskId: id },
  } }))?.payload;
  async function until(fn) {
    for (let n = 0; n < 80; ++n) { if (await fn()) return; await student.waitForTimeout(100); }
    throw Error("State did not converge");
  }
  const post = (id, key, value, testRound) => student.request.post("/api/class/" + lessonId + "/act", {
    data: { type: "answer", taskId: id, key, value, testRound },
  });
  const card = (page, id) => page.locator("#task-" + id);
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const check = container => button(container, "Проверить").click();
  for (const page of [student, teacher]) {
    page.setDefaultTimeout(10000);
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
  }
  for (const id of [taskId, buttonGap.id]) {
    const url = "/class/" + lessonId + "?tab=" + (id === taskId ? "homework" : "lesson") + "&err=0#task-" + id;
    await Promise.all([student, teacher].map(async page => {
      await page.goto(url);
      await page.locator(".cls-crumb small:not([role=status])").first().waitFor({ state: "attached" });
    }));
    const parent = card(student, id);
    const fields = parent.locator("input.tk-gap");
    const first = fields.first(), second = fields.nth(1);
    await second.fill("no");
    for (let i = 1; i <= 3; ++i) {
      await first.fill("wrong" + i);
      await check(parent);
      await until(async () => Object.values((await saved(id))?.hist ?? {}).some(h => h.length === i && h.at(-1).v === "wrong" + i));
      assert.match(await first.getAttribute("class"), /bad/);
      assert.equal(await first.isEditable(), false);
      assert.equal(await second.isEditable(), false);
      const reset = button(parent, "Сбросить ошибки и попробовать снова");
      if (i < 3) {
        await reset.click();
        await until(async () => (await first.inputValue()) === "");
        assert.equal(await second.isEditable(), false);
        assert.equal(await second.inputValue(), "no");
        assert.equal((await post(id, "checked", true, "0")).status(), 409);
      } else assert.equal(await reset.count(), 0);
    }
    const before = await saved(id);
    await until(async () => await card(teacher, id).locator("input.tk-gap").first().inputValue() === "wrong3");
    for (const [k, v] of [["val", {}], ["checked", false], ["hist", {}], ["tries", {}]]) {
      assert.equal((await post(id, k, v, "pass:" + before.testPass)).status(), 409);
    }
    await student.reload();
    assert.equal(await first.inputValue(), "wrong3");
    assert.deepEqual(await saved(id), before);
    if (id !== taskId) {
      student.once("dialog", dialog => dialog.accept());
      await button(parent, "Решить заново").click();
      await until(async () => (await saved(id))?.rounds?.length === 1);
      assert.deepEqual((await saved(id)).rounds[0].p, before);
      assert.equal((await post(id, "val", before.val)).status(), 409);
    }
  }
  const fields = card(student, instant.id).locator("input.tk-gap");
  for (const [i, value] of ["bad", "yes"].entries()) {
    await fields.first().fill(value);
    await fields.first().blur();
    await until(async () => Object.values((await saved(instant.id))?.hist ?? {}).some(h => h.length === i + 1));
  }
  await until(async () => !(await fields.first().isEditable()));
  const container = card(student, test.id);
  await container.locator(".tk-opt").first().click();
  await container.locator(".tk-opt").nth(2).click();
  await check(container);
  await until(async () => (await saved(test.id))?.checked === true);
  const result = await saved(test.id);
  assert.equal((await post(test.id, "ans", { 0: [1] })).status(), 409);
  assert.equal(await container.locator(".tk-opt input").first().isDisabled(), true);
  assert.deepEqual(await saved(test.id), result);
  await db.$disconnect();
};
