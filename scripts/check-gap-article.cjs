// Synthetic #632 sessions only. The second answer is correct in every case.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
module.exports = async ({ teacher, student, lessonId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  const { templateId, studentId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  const pages = [student, teacher];
  for (const page of pages) {
    page.setDefaultTimeout(10000);
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
  }
  async function until(fn) {
    for (let i = 0; i < 90; i++) { if (await fn()) return; await student.waitForTimeout(100); }
    throw Error("No saved transition");
  }
  const cases = ["", "   ", ".", "—", "-", "–"];
  for (const section of ["lesson", "homework"]) {
    const tasks = [];
    for (const [order, value] of cases.entries()) {
      const { id } = await db.task.create({ data: { templateId, section, title: "Article " + order,
        type: "gap", content: "[—] [the]", options: {}, order: order + 1 } });
      tasks.push({ id, value });
    }
    if (section === "homework") await db.homework.update({ where: { lessonInstanceId: lessonId },
      data: { taskIds: tasks.map(t => t.id) } });
    await Promise.all(pages.map(async page => {
      await page.goto("/class/" + lessonId + "?tab=" + section + "&err=0");
      await page.locator(".cls-crumb small:not([role=status])").first().waitFor({ state: "attached" });
    }));
    const card = (page, id) => page.locator("#task-" + id);
    const inputs = (page, id) => card(page, id).locator("input.tk-gap");
    const button = (id, name) => card(student, id).getByRole("button", { name, exact: true });
    const reset = id => button(id, "Сбросить ошибки и попробовать снова");
    const saved = async id => (await db.answer.findUnique({ where: {
      lessonInstanceId_taskId_studentId: { lessonInstanceId: lessonId, taskId: id, studentId },
    } }))?.payload;
    const check = async (id, value) => {
      if (value) await inputs(student, id).first().fill(value);
      await button(id, "Проверить").click();
      await until(async () => (await saved(id))?.checked);
    };
    const verify = async (id, value, count) => {
      const ok = ["—", "-", "–"].includes(value);
      const p = await saved(id);
      assert.deepEqual(p.hist["0:2"], [{ v: "the", ok: true }]);
      assert.deepEqual(p.hist["0:0"] ?? [], Array(count).fill({ v: value, ok }));
      assert.equal(p.tries["0:0"] ?? 0, count);
      for (const page of pages) {
        const first = inputs(page, id).first();
        await card(page, id).locator(".tk-bar span").first().waitFor();
        assert.match(await card(page, id).locator(".tk-bar").innerText(), ok ? /Всё верно/ : /Верно 1 из 2/);
        assert.equal(await first.inputValue(), value);
        assert.equal(await first.isEditable(), false);
        if (value.trim()) assert.match(await first.getAttribute("class"), ok ? /\bok\b/ : /\bbad\b/);
        else assert.doesNotMatch(await first.getAttribute("class"), /\b(ok|bad)\b/);
      }
      assert.equal(await reset(id).count(), ok || count === 3 ? 0 : 1);
    };
    for (const { id, value } of tasks) {
      await inputs(student, id).nth(1).fill("the");
      await check(id, value);
      await verify(id, value, value.trim() ? 1 : 0);
    }
    await Promise.all(pages.map(page => page.reload()));
    for (const { id, value } of tasks) await verify(id, value, value.trim() ? 1 : 0);
    for (const { id, value } of tasks.slice(0, 3)) {
      const retry = async next => {
        await reset(id).click();
        await until(async () => (await saved(id))?.checked === false);
        assert.equal(await inputs(student, id).nth(1).isEditable(), false);
        await check(id, next);
      };
      if (!value.trim()) {
        await retry("—");
        await verify(id, "—", 1);
      } else {
        for (const n of [2, 3]) {
          await retry(".");
          await verify(id, ".", n);
        }
        const before = await saved(id);
        await Promise.all(pages.map(page => page.reload()));
        await verify(id, ".", 3);
        assert.deepEqual(await saved(id), before);
        if (section === "lesson") {
          student.once("dialog", dialog => dialog.accept());
          await button(id, "Решить заново").click();
          await until(async () => (await saved(id))?.rounds?.length === 1);
          const round = (await saved(id)).rounds[0];
          assert.deepEqual(round.p, before);
          assert.deepEqual(round.result, ["bad", "ok"]);
        }
      }
    }
  }
  await db.$disconnect();
};
