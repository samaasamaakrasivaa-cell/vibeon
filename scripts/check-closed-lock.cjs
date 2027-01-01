// #632 isolated fixture only. Use real classroom controls and ordinary authenticated sessions.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
module.exports = async ({ teacher, student, lessonId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  const { templateId, studentId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  for (const page of [student, teacher]) {
    page.setDefaultTimeout(10000);
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
  }
  const cases = [
    ["test", "Single?\nOne*\nTwo", "ans", ".tk-opt input"],
    ["test", "Multiple?\nOne*\nTwo*\nThree", "ans", ".tk-opt input"],
    ["tf", "Statement — T", "ans", ".tk-tf .seg button"],
    ["dropdown", "Choose [one* / two].", "val", ".tk-sel"],
    ["pairs", "one — uno\ntwo — dos", "link", ".tk-pairs button.tk-card"],
    ["columns", "First: apple, pear\nSecond: green, yellow", "place", ".tk-chip"],
    ["picture", "apple\npear", "place", ".tk-chip"],
    ["sentence", "Hello there", "built", ".tk-chip"],
    ["letters", "go — move", "built", ".tk-chip"],
    ["textorder", "First\nSecond", "ord", 'button[aria-label="up"]'],
    ["drag", "First [one]. Next [two].", "val", ".tk-slot"],
    ["gap", "First [one]. Next [two].", "val", ".tk-slot"],
    ["errors", "We [was / were*] here.", "fix", "input.tk-gap"],
    ["dictation", "Hello there.", "val", ".tk-grow"],
    ["crossword", "cat — animal\nact — do", "cell", ".tk-cell input"],
  ];
  const action = (page, data) => page.request.post("/api/class/" + lessonId + "/act", { data });
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const wait = async fn => {
    for (let i = 0; i < 75; i++) { if (await fn()) return; await student.waitForTimeout(100); }
    throw Error("Missing saved state");
  };
  const assigned = [];
  for (const section of ["lesson", "homework"]) {
    const tasks = [];
    for (const [order, [type, content]] of cases.slice(0, section === "lesson" ? undefined : 3).entries()) {
      const options = type === "gap" ? { mode: "drag" } : {};
      tasks.push(await db.task.create({ data: { templateId, type, title: "Fixture " + order, section, content, options, order: order + 1 } }));
    }
    if (section === "homework") {
      assigned.push(...tasks.map(task => task.id));
      await db.homework.update({ where: { lessonInstanceId: lessonId }, data: { taskIds: assigned } });
    }
    const open = async page => {
      await page.goto("/class/" + lessonId + "?tab=" + section + "&err=0");
      await page.locator(".cls-crumb small:not([role=status])").first().waitFor({ state: "attached" });
    };
    await Promise.all([student, teacher].map(open));
    for (const [i, { id: taskId, type }] of tasks.entries()) {
      const [, , key, selector] = cases[i];
      const card = page => page.locator("#task-" + taskId);
      const saved = () => db.answer.findUnique({ where: { lessonInstanceId_taskId_studentId: { lessonInstanceId: lessonId, taskId, studentId } } });
      const c = card(student);
      const input = c.locator(selector);
      if (type === "test") {
        await c.locator(".tk-opt").last().click();
        if (i === 1) await c.locator(".tk-opt").first().click();
      } else if (type === "tf") await input.nth(1).click();
      else if (type === "dropdown") {
        await input.click();
        await c.getByRole("option", { name: "two" }).click();
      } else if (type === "pairs") {
        await c.getByText("one", { exact: true }).click();
        await c.getByText("dos", { exact: true }).click();
      } else if (type === "columns" || type === "picture") {
        await input.first().click();
        await c.locator(".tk-col").last().click();
      } else if (type === "sentence" || type === "letters") await input.first().click();
      else if (type === "textorder") await input.last().click();
      else if (type === "drag" || type === "gap") {
        await c.getByText("two", { exact: true }).click();
        await input.first().click();
      } else if (type === "errors") {
        await c.getByText("was", { exact: true }).click();
        await input.fill("is");
      } else if (type === "dictation") await input.fill("wrong");
      else await input.first().fill("z");
      await button(c, "Проверить").click();
      await wait(async () => (await saved())?.payload.checked);
      const before = await saved();
      assert(Object.keys(before.payload[key]).length > 0);
      if (i < 3) assert.deepEqual(before.payload.ans, [{ 0: [1] }, { 0: [2, 0] }, { 0: "F" }][i]);
      for (const page of [student, teacher]) {
        const field = card(page).locator(selector).first();
        await wait(async () => field.evaluate(el => el.readOnly || el.disabled));
        for (const [k, value] of [[key, key === "ord" ? [] : {}], ["checked", false], ["hist", {}]]) {
          const response = await action(page, { type: "answer", taskId, key: k, value, testRound: "0" });
          assert.equal(response.status(), 409);
        }
      }
      assert.deepEqual((await saved()).payload, before.payload);
      if (section === "lesson") {
        student.once("dialog", dialog => dialog.accept());
        await button(c, "Решить заново").click();
        await wait(async () => (await saved())?.payload.rounds?.length === 1);
        const next = await saved();
        const archived = next.payload.rounds[0];
        assert.deepEqual(archived.p, before.payload);
        assert.equal(archived.status, before.status);
        assert(archived.result.length);
        if (i < 3) assert.deepEqual(archived.result, ["bad"]);
        assert.equal((await action(student, { type: "answer", taskId, key, value: before.payload[key], testRound: "0" })).status(), 409);
        assert.deepEqual((await saved()).payload, next.payload);
      } else {
        await student.reload();
        assert.equal(await input.first().isDisabled(), true);
        const again = await action(teacher, { type: "hwAgain", taskId, value: before.payload, generation: 0 });
        assert.equal(again.status(), 200);
        const lesson = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
        const archive = lesson.live.homeworkWritingV1.history[taskId][0].answer;
        assert.deepEqual(archive.payload, before.payload);
        assert.equal(archive.status, before.status);
        assert.equal((await action(student, { type: "answer", taskId, key, value: before.payload[key], generation: 0 })).status(), 400);
        await Promise.all([student, teacher].map(open));
      }
    }
  }
  await db.$disconnect();
};
