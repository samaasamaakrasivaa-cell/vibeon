// Synthetic #632 fixture. Concurrent learner tabs, teacher and live preview.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
module.exports = async ({ teacher: t, student: s, lessonId: id, taskId: hw }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  const db = new PrismaClient(), where = { id };
  const { templateId, studentId, homework } = await db.lessonInstance.findUniqueOrThrow({ where, include: { homework: true } });
  await db.task.update({ where: { id: hw }, data: { title: "Practice 2", type: "image", options: { answer: true, images: [{ src: "/api/files/sentinel" }, { src: "/api/files/sentinel" }] } } });
  const { id: live } = await db.task.create({ data: { templateId, section: "lesson", type: "essay", title: "Essay", content: "Write a letter.", order: 1 } });
  const p = await t.context().newPage();
  for (const page of [s, t, p]) {
    page.setDefaultTimeout(15000);
    await page.addInitScript(() => { Object.defineProperty(navigator, "onLine", { get: () => !window.off }); window.marker = Math.random(); });
  }
  const conn = page => page.locator(".cls-crumb small:not([role=status])").first().waitFor({ state: "attached", timeout: 15000 });
  const b = (l, name) => l.getByRole("button", { name, exact: true });
  const text = "I has a cat. The enviroment matters." + " word".repeat(132);
  const offline = true;
  for (const [taskId, tab] of [[hw, "homework"], [live, "lesson"]]) {
    const url = "/class/" + id + "?tab=" + tab + "&err=0#task-" + taskId;
    await Promise.all([s, t, p].map(async (page) => { await page.goto(url); await conn(page); }));
    const card = page => page.locator("#task-" + taskId);
    const mark = page => card(page).locator('section[aria-label="Опубликованные пометки"] .pl-error-mark');
    const input = card(s).locator("textarea").first();
    await input.fill(text);
    await t.waitForFunction(({ taskId, text }) => document.querySelector("#task-" + taskId + " textarea")?.value === text, { taskId, text });
    await b(p, "Вид ученика").click();
    const f = p.frameLocator(".cls-preview iframe");
    await conn(f);
    await card(f).locator("textarea").first().waitFor();
    const read = async () => { const { lessonMs, hwMs, updatedAt, ...answer } = await db.answer.findUniqueOrThrow({ where: { lessonInstanceId_taskId_studentId: { lessonInstanceId: id, taskId, studentId } } }); return answer; };
    const before = await read();
    if (taskId === hw) {
      assert.equal(before.payload.hwDraft, true);
      assert.equal(before.status, "DRAFT");
      assert(await card(s).locator("[data-hw-submit]").isDisabled());
    }
    const late = await s.context().newPage();
    await late.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
    await late.goto(url);
    await conn(late);
    const pending = card(late).locator("textarea").first();
    assert.equal(await pending.inputValue(), text);
    let release;
    const delay = new Promise(resolve => { release = resolve; });
    const intercepted = new Promise(resolve => {
      void late.route("**/act", async (route) => {
        const data = route.request().postDataJSON();
        if (data?.type === "answer" && data.taskId === taskId) {
          resolve();
          await delay;
        }
        await route.continue();
      });
    });
    await pending.fill("Late autosave");
    await Promise.race([intercepted, late.waitForTimeout(5000).then(() => { throw Error("no pending write"); })]);
    const marker = await s.evaluate(() => window.marker);
    await b(card(t), "Проверить с ИИ").click();
    await b(card(t), "Отклонить").nth(1).click();
    await b(card(t), "Принять").click();
    for (const page of [s, f]) {
      assert.equal(await mark(page).count(), 0);
      assert.equal(await b(card(page), "Проверить с ИИ").count(), 0);
    }
    if (offline) {
      await s.context().setOffline(true);
      await s.evaluate(() => { window.off = true; window.dispatchEvent(new Event("offline")); window.dispatchEvent(new Event("online")); });
      await s.locator(".cls-crumb small[role=status]").first().waitFor({ state: "attached" });
    }
    await b(card(t), "Отправить ученику").click();
    await card(t).getByText("Пометки отправлены ученику.").waitFor();
    const visible = async (page) => {
      await mark(page).first().waitFor();
      assert.equal(await mark(page).count(), 1);
      assert.equal(await mark(page).first().textContent(), "I has");
    };
    await Promise.all([visible(t), visible(f)]);
    if (offline) {
      assert.equal(await mark(s).count(), 0);
      await s.context().setOffline(false);
      await s.evaluate(() => { window.off = false; window.dispatchEvent(new Event("online")); });
      await conn(s);
    }
    const rejected = late.waitForResponse(response => response.url().endsWith("/act") && response.status() === 409, { timeout: 10000 });
    release();
    await rejected;
    await visible(late);
    assert.equal(await pending.inputValue(), text);
    assert.equal(await pending.isEditable(), false);
    await late.close();
    await visible(s);
    assert.equal(await s.evaluate(() => window.marker), marker);
    await mark(s).click();
    await card(s).getByText("I have", { exact: true }).first().waitFor();
    assert.equal(await input.inputValue(), text);
    const publication = await db.aiReview.findFirstOrThrow({ where: { lessonInstanceId: id, studentId, taskId, taskType: "lesson_writing", status: "published" } });
    const field = publication.final[taskId === hw ? "0" : "text"];
    assert.equal(field.text, text);
    assert.equal(field.spans.length, 1);
    assert.equal(field.spans[0].replacement, "I have");
    assert.deepEqual(await read(), before);
    await Promise.all([s, t, p].map(async (page) => { await page.reload(); await conn(page); }));
    await b(p, "Вид ученика").click();
    await Promise.all([visible(t), visible(s), visible(f)]);
    assert.deepEqual(await read(), before);
    assert.deepEqual(await db.homework.findUnique({ where: { lessonInstanceId: id } }), homework);
    assert.equal(await input.isEditable(), false);
    const edit = { type: "answer", taskId, key: taskId === hw ? "val" : "text",
      value: taskId === hw ? { 0: "Changed text." } : "Changed text.", homework: taskId === hw };
    for (const page of [s, t]) {
      const response = await page.request.post("/api/class/" + id + "/act", { data: edit });
      assert.equal(response.status(), 409);
      assert.equal((await response.json()).error, "answer locked");
    }
    assert.deepEqual(await read(), before);
    await visible(s);
    if (taskId === hw) {
      const again = await t.request.post("/api/class/" + id + "/act", { data: { type: "hwAgain", taskId, generation: 0, value: before.payload } });
      assert.equal(again.status(), 200);
      assert.deepEqual((await read()).payload, {});
      const stale = await s.request.post("/api/class/" + id + "/act", { data: edit });
      assert.equal(stale.status(), 400);
      assert.equal((await stale.json()).error, "stale assignment");
      const lesson = await db.lessonInstance.findUniqueOrThrow({ where });
      const snapshot = lesson.live.homeworkWritingV1.history[taskId][0];
      assert.equal(snapshot.lessonReviewId, publication.id);
      assert.deepEqual(snapshot.answer.payload, before.payload);
    }
  }
  await p.close();
  await db.$disconnect();
};
