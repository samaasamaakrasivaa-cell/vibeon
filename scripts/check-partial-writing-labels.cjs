// Isolated #632 lab. Fill A only after the teacher has published feedback for B and C.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher, student, lessonId, taskId: hw }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  const { templateId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  const task = { type: "open", title: "Questions", content: "First?\nSecond?\nThird?", options: { answer: true } };
  await db.task.update({ where: { id: hw }, data: task });
  const live = await db.task.create({ data: { ...task, templateId, section: "lesson", order: 1 } });
  const pages = [teacher, student];
  for (const page of pages) {
    page.setDefaultTimeout(15000);
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
  }
  for (const [id, tab] of [[live.id, "lesson"], [hw, "homework"]]) {
    const url = "/class/" + lessonId + "?tab=" + tab + "&err=0#task-" + id;
    const card = page => page.locator("#task-" + id);
    const button = name => card(teacher).getByRole("button", { name, exact: true });
    const inputs = card(student).locator("textarea");
    const answers = ["First answer.", "I has a cat.", "I has a dog."];
    await Promise.all(pages.map(async page => {
      await page.goto(url);
      await page.locator(".cls-crumb small:not([role=status])").first().waitFor({ state: "attached" });
    }));
    const fill = async i => {
      await inputs.nth(i).fill(answers[i]);
      await teacher.waitForFunction(({ id, i, text }) =>
        document.querySelectorAll("#task-" + id + " textarea")[i]?.value === text, { id, i, text: answers[i] });
    };
    await fill(1);
    await fill(2);
    await button("Проверить с ИИ").click();
    await button("Принять").first().click();
    await button("Принять").click();
    await button("Отправить ученику").click();
    const verify = async page => {
      const report = card(page).locator('section[aria-label="Опубликованные пометки"]');
      await report.locator(".pl-error-mark").nth(1).waitFor();
      assert.deepEqual(await report.locator(":scope > div > b").allTextContents(), ["Ответ 2", "Ответ 3"]);
      for (const i of [1, 2]) {
        const row = report.locator(":scope > div").nth(i - 1);
        assert((await row.textContent()).includes(answers[i]));
        assert.equal(await row.locator(".pl-error-mark").textContent(), "I has");
      }
    };
    await Promise.all(pages.map(verify));
    await fill(0);
    await Promise.all(pages.map(verify));
    await Promise.all(pages.map(page => page.reload()));
    await Promise.all(pages.map(verify));
    for (const i of [0, 1, 2]) {
      assert.equal(await inputs.nth(i).inputValue(), answers[i]);
      assert.equal(await inputs.nth(i).isEditable(), i === 0);
    }
  }
  await db.$disconnect();
};
