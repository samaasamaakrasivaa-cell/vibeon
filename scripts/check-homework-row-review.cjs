// Trusted #632 lab --scenario only. Seed a checked attempt in the disposable
// pair, then perform every review operation through the normal classroom UI.
const assert = require("node:assert/strict");

module.exports = async ({ teacher, student, lessonId, taskId }) => {
  const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
  const db = new PrismaClient();
  const { studentId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  await db.task.update({ where: { id: taskId }, data: { type: "translate", content: "A → Hello.\nB → Goodbye.\nC → Yes." } });
  const val = { 0: "Hi.", 1: "Bad.", 2: "Yes." };
  const hist = { 1: [{ v: "No.", ok: false }, { v: val[1], ok: false }] };
  const { id } = await db.answer.create({ data: {
    lessonInstanceId: lessonId, studentId, taskId, status: "NEEDS_REVIEW", attempts: 2, payload: { checked: true, val, hist },
  } });
  const url = "/class/" + lessonId + "?tab=homework&err=0#task-" + taskId;
  const card = page => page.locator("#task-" + taskId);
  const click = name => teacher.getByRole("button", { name, exact: true }).first().click();
  const save = () => card(teacher).locator("form button[type=submit]").first().click();
  const check = async (page, marks) => {
    await page.reload();
    const feedback = card(page).locator(".hw-inline-feedback");
    await feedback.getByText("Review this.").first().waitFor();
    await feedback.getByText("Goodbye.").first().waitFor();
    const lines = card(page).locator("textarea.tk-line");
    for (const [i, mark] of marks.entries()) {
      assert.match(await lines.nth(i).getAttribute("class"), new RegExp("\\b" + mark + "\\b"));
      assert.equal(await lines.nth(i).inputValue(), val[i]);
    }
    assert.equal(await card(page).locator(".hw-counted").count(), marks.filter(m => m === "alt").length);
  };

  await teacher.goto(url);
  await student.goto(url);
  await card(student).locator(".tk-line.bad").first().waitFor();
  await click("Отметить как верный");
  await save();
  await card(teacher).locator(".tk-line.alt").first().waitFor();
  await click("Исправить");
  await card(teacher).locator('textarea[id$="-fix-note"]').first().fill("Review this.");
  await save();
  await card(teacher).locator(".hw-inline-feedback").getByText("Review this.").first().waitFor();
  await click("Завершить проверку");
  const finished = teacher.waitForResponse(r => r.url().endsWith("/api/homework/" + lessonId) && r.request().method() === "POST");
  await click("Подтвердить проверку");
  assert.equal((await finished).status(), 200);
  const published = await db.answer.findUniqueOrThrow({ where: { id } });
  assert.equal(published.status, "REVIEWED");
  for (const page of [teacher, student]) await check(page, ["alt", "bad", "ok"]);

  await click("Отменить отметку");
  await card(teacher).locator(".tk-line.alt").first().waitFor({ state: "hidden" });
  for (const page of [teacher, student]) await check(page, ["bad", "bad", "ok"]);
  await click("Отметить как верный");
  await save();
  await card(teacher).locator(".tk-line.alt").first().waitFor();
  for (const page of [teacher, student]) await check(page, ["alt", "bad", "ok"]);

  const answer = await db.answer.findUniqueOrThrow({ where: { id } });
  assert.equal(answer.attempts, 2);
  assert.deepEqual(answer.payload.hist, hist);
  assert.deepEqual(answer.teacherReview, published.teacherReview);
  assert.equal(answer.status, published.status);
  await db.$disconnect();
};
