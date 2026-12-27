// Trusted #632 callback. Two ordinary signed-in contexts, network isolated.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher, student, lessonId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  const lesson = () => db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  const notes = page => page.locator("#cls-snote textarea");
  const feedback = teacher.locator("aside .bld-out textarea").first();
  const section = page => page.locator("aside nav button.bld-sec");
  const input = page => page.locator("#task-roomGap input.tk-gap").first();
  try {
    const { templateId } = await lesson();
    const sections = ["Start", "Read", "Write"].map((title, i) => ({ id: "room" + i, title }));
    await db.lessonTemplate.update({ where: { id: templateId }, data: { sections } });
    await db.task.createMany({ data: sections.map(({ id, title }, order) => ({
      templateId, id: order === 1 ? "roomGap" : id, title, rubricId: id, order,
      type: "gap", content: "We [went] home.", section: "lesson",
    })) });
    for (const page of [teacher, student]) {
      await page.setViewportSize({ width: 1360, height: 850 });
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "onLine", { get: () => true });
        window.missed = new Set();
        const listen = EventSource.prototype.addEventListener;
        EventSource.prototype.addEventListener = function (type, fn, opts) {
          return listen.call(this, type, event => {
            if (type === "presence") window.present = true;
            if (window.drop && ["note", "snote", "live"].includes(type)) window.missed.add(type);
            else fn(event);
          }, opts);
        };
      });
      await page.goto("/class/" + lessonId + "?tab=lesson");
      await page.waitForFunction(() => window.present);
    }
    await section(teacher).nth(1).click();
    await section(student).nth(2).click();
    await student.evaluate(() => { window.drop = true; });
    await notes(teacher).fill("shared case");
    await feedback.fill("feedback case");
    assert.notEqual((await lesson()).note, "feedback case");
    await feedback.blur();
    await teacher.locator('#task-roomGap button[title="Показать ученику"]').first().click();
    await student.waitForFunction(() => window.missed.size === 3 &&
      document.querySelector("#cls-snote textarea")?.value === "shared case" &&
      document.querySelector("aside")?.textContent.includes("feedback case") &&
      document.querySelector("#task-roomGap input.tk-gap"), null, { timeout: 12000 });
    assert.equal((await lesson()).studentNote, "shared case");
    await student.evaluate(() => { window.drop = false; });
    await input(student).fill("typing");
    await teacher.waitForFunction(() => document.querySelector("#task-roomGap input.tk-gap")?.value === "typing",
      null, { timeout: 5000 });
    await section(student).nth(2).click();
    await section(teacher).first().click();
    await student.evaluate(() => window.dispatchEvent(new Event("online")));
    await student.waitForTimeout(5500);
    assert.equal(await section(student).nth(2).getAttribute("aria-current"), "location");
    // Concurrent saves must not silently overwrite an accepted edit.
    const write = text => teacher.request.post("/api/class/" + lessonId + "/act",
      { data: { type: "snote", base: "shared case", text } });
    const pair = await Promise.all([write("one"), write("two")]);
    assert.deepEqual(pair.map(r => r.status()).sort(), [200, 409]);
    const current = (await lesson()).studentNote;
    assert.equal((await pair.find(r => r.status() === 409).json()).current, current);
    assert.equal((await write(current)).status(), 200);
    await teacher.context().setOffline(true);
    await feedback.fill("offline feedback");
    await feedback.blur();
    await teacher.waitForTimeout(700);
    assert.equal((await lesson()).note, "feedback case");
    await teacher.context().setOffline(false);
    await teacher.evaluate(() => window.dispatchEvent(new Event("online")));
    await student.getByText("offline feedback", { exact: false }).first().waitFor({ timeout: 12000 });
    assert.equal((await lesson()).note, "offline feedback");
  } finally {
    await teacher.context().setOffline(false);
    await db.$disconnect();
  }
};
