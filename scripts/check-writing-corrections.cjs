// Synthetic #632 lab, no provider traffic. Manual corrections live outside TaskBody.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
module.exports = async ({ teacher, student, lessonId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  const { templateId, studentId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  const tasks = [];
  for (const type of ["essay", "open", "image", "text"]) {
    const options = { answer: true, ...(type === "image" ? { images: [{ src: "/api/files/sentinel" }] } : {}) };
    tasks.push(await db.task.create({ data: { templateId, title: type, section: "lesson", type, options, content: "Write here." } }));
  }
  await Promise.all([student, teacher].map(async page => {
    page.setDefaultTimeout(10000);
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
    await page.goto("/class/" + lessonId + "?tab=lesson&err=0");
    await page.locator(".cls-crumb small:not([role=status])").first().waitFor({ state: "attached" });
  }));
  for (const { id, type } of tasks) {
    const card = page => page.locator("#task-" + id);
    const slot = page => card(page).locator(".tk-body textarea").first();
    const panel = page => card(page).locator("[data-writing-feedback]");
    const original = "Original " + type;
    const corrected = "Correction " + type;
    await slot(student).fill(original);
    await panel(teacher).locator("summary").click();
    await panel(teacher).locator(".tk-fixedit").fill(corrected);
    assert.equal(await panel(student).count(), 0);
    await panel(teacher).getByRole("button", { name: "Отправить ученику", exact: true }).click();
    await panel(student).locator("summary").click();
    await panel(student).locator(".tk-fix").waitFor();
    for (const page of [teacher, student]) {
      assert.equal(await card(page).locator(".tk-fixswitch").count(), 0);
      assert.equal(await card(page).locator(".tk-body .tk-fix, .tk-body [data-writing-feedback]").count(), 0);
      assert.equal(await slot(page).inputValue(), original);
    }
    const row = await db.answer.findFirstOrThrow({ where: { studentId, lessonInstanceId: lessonId, taskId: id } });
    const key = type === "essay" ? "text" : "0";
    assert.equal(row.payload.corr[key], corrected);
    assert.equal(row.payload.corrSent[key], corrected);
  }
  await student.reload();
  for (const { id, type } of tasks) {
    const card = student.locator("#task-" + id);
    await card.locator("[data-writing-feedback] summary").click();
    assert.equal(await card.locator(".tk-body textarea").first().inputValue(), "Original " + type);
    assert.equal(await card.locator(".tk-fixtext").last().textContent(), "Correction " + type);
  }
  await db.$disconnect();
};
