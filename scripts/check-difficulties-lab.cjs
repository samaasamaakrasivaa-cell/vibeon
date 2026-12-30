// Trusted callback for #632. Seed only the lab DB, then exercise the signed-in pages.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
const { randomUUID } = require("node:crypto");
module.exports = async ({ teacher: t, student: s, lessonId, taskId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  try {
    const { templateId, studentId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
    const create = (type, title, content, order) => db.task.create({ data: {
      type, templateId, section: "lesson", title, content, order, options: { tags: { topicName: "Past tense" } },
    } });
    const test = await create("test", "Two choices", "First\nA. went*\nB. goes\n\nSecond\nA. came*\nB. comes", 1);
    const gap = await create("gap", "Two gaps", "We [went] and [came] back.", 2);
    const essay = await create("essay", "One essay", "Describe your day", 3);
    const path = "/class/" + lessonId;
    const url = "/api/class/" + lessonId + "/difficulties";
    const card = (p, task) => p.locator("#task-" + task.id);
    const flag = (task, index) => card(t, task).locator('[data-difficulty="' + index + '"]');
    const marked = (task, index, on) => t.waitForFunction(([id, i, expected]) => {
      const el = document.querySelector('#task-' + id + ' [data-difficulty="' + i + '"]');
      return el && !el.disabled && (el.dataset.marked ?? el.getAttribute("aria-pressed")) === String(expected);
    }, [task.id, index, on], { timeout: 8000 });
    const clickFlag = async (task, index) => {
      const trigger = flag(task, index);
      if (await trigger.getAttribute("aria-expanded") === null) return trigger.click();
      if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
      await trigger.locator("..").locator('[data-menu-flag="' + index + '"]').click();
    };
    const toggle = async (task, index, on) => {
      const response = t.waitForResponse(r => r.url().endsWith(url) && r.request().method() === "POST", { timeout: 6000 });
      await clickFlag(task, index);
      assert.equal((await response).status(), 200);
      await marked(task, index, on);
    };
    const read = async () => (await (await t.request.get(url)).json()).flags;
    const answer = () => db.answer.findFirst({ where: { lessonInstanceId: lessonId, studentId, taskId: test.id },
      select: { payload: true, status: true, aiDraft: true, attempts: true, teacherReview: true } });
    let privateRequests = 0;
    await s.addInitScript(() => {
      window.privateEvent = false;
      const original = EventSource.prototype.addEventListener;
      EventSource.prototype.addEventListener = function (type, listener, settings) {
        return original.call(this, type, event => {
          if (/class-difficulty|itemId|itemTopic|difficulties/.test(event.data)) window.privateEvent = true;
          listener(event);
        }, settings);
      };
    });
    s.on("request", r => { if (r.url().endsWith(url)) privateRequests++; });
    for (const p of [s, t]) {
      p.setDefaultTimeout(8000);
      await p.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
      await p.goto(path);
      await card(p, test).waitFor();
    }
    await marked(test, 0, false);
    assert.equal(await flag(essay, 0).count(), 1);
    assert.equal(await card(t, gap).locator("[data-difficulty]").count(), 2);
    await toggle(test, 0, true);
    assert.equal(await answer(), null);
    // The teacher noticed a spoken error before the learner selected the correct option.
    const options = card(s, test).locator(".tk-opt input");
    await options.nth(0).check();
    await options.nth(3).check();
    await card(s, test).getByRole("button", { name: "Проверить", exact: true }).click();
    await card(t, test).locator(".tk-opt.bad").first().waitFor();
    await card(t, test).locator(".tk-opt.ok").first().waitFor();
    await marked(test, 0, true);
    const before = await answer();
    assert(before?.payload.checked);
    await toggle(test, 1, true);
    await toggle(test, 0, false);
    await t.reload();
    await marked(test, 1, true);
    await marked(test, 0, false);
    assert.deepEqual(await answer(), before);
    const [saved] = await read();
    assert.equal(saved.title, test.title);
    assert.equal(saved.topicName, "Past tense");
    assert.equal(saved.index, 1);
    assert.equal(saved.option, 1);
    assert.equal((await t.request.post(url, { data: { ...saved, option: 0, on: true } })).status(), 409);
    assert.equal((await s.request.get(url)).status(), 403);
    assert.equal((await s.request.post(url, { data: { ...saved, on: false } })).status(), 403);
    assert.equal((await t.request.post(url, { data: { ...saved, sid: "unrelated", on: true } })).status(), 403);
    const html = await (await s.request.get(path)).text();
    const own = await (await s.request.get("/api/class/" + lessonId + "/answers?scope=own&templateId=" + templateId)).text();
    for (const body of [html, own]) assert(!body.includes(saved.id) && !body.includes(saved.itemId));
    assert.equal(privateRequests, 0);
    assert.equal(await s.evaluate(() => window.privateEvent), false);
    assert.equal(await s.locator("[data-difficulty]").count(), 0);
    await t.setViewportSize({ width: 375, height: 812 });
    await marked(test, 1, true);
    assert((await flag(test, 1).boundingBox()).width >= 28);
    assert(await t.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await t.route("**/difficulties", r => r.request().method() === "POST" ? r.abort() : r.continue());
    await clickFlag(gap, 0);
    await card(t, gap).locator('[aria-invalid="true"][data-difficulty]').waitFor();
    assert.equal((await read()).length, 1);
    await t.unroute("**/difficulties");
    await toggle(gap, 0, true);
    await t.evaluate(() => dispatchEvent(new Event("online")));
    await t.waitForTimeout(1500);
    await marked(gap, 0, true);
    await marked(gap, 1, false);
    s.once("dialog", dialog => dialog.accept());
    await card(s, test).getByRole("button", { name: "Решить заново" }).click();
    await marked(test, 1, false);
    assert.equal((await t.request.post(url, { data: { ...saved, on: false } })).status(), 409);
    await toggle(test, 1, true);
    assert.equal((await read()).filter(f => f.task === test.id).length, 2);
    assert.equal((await answer()).payload.rounds.length, 1);
    await db.task.update({ where: { id: gap.id }, data: { title: "Replacement", content: "Another [item].", options: { builderRevision: randomUUID() } } });
    await t.reload();
    await marked(gap, 0, false);
    const archive = t.locator("details").filter({ hasText: "Затруднения" }).first();
    await archive.locator("summary").click();
    assert((await archive.innerText()).includes("Two gaps"));
    assert((await archive.innerText()).includes("Архив"));
    await archive.getByRole("button", { name: /Two choices/ }).click();
    await t.waitForFunction(id => document.activeElement === document.querySelector('#task-' + id + ' [data-difficulty="1"]'), test.id);
    const prior = await read();
    await db.task.update({ where: { id: gap.id }, data: { section: "archived:lesson" } });
    await t.reload();
    await marked(test, 1, true);
    assert.equal((await read()).length, prior.length);
    const lesson = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
    const oldAnswer = await answer();
    await db.lessonInstance.update({ where: { id: lessonId }, data: { live: { ...lesson.live, homeworkWritingV1: {
      version: 1, exercises: {}, history: { [test.id]: [{ at: new Date().toISOString(), answer: oldAnswer }] },
    } } } });
    await t.reload();
    await marked(test, 1, false);
    await toggle(test, 0, true);
    assert.equal((await read()).find(f => f.generation === 1)?.task, test.id);
    assert.deepEqual(await answer(), oldAnswer);
    await t.goto(path + "?tab=homework");
    await t.locator("#task-" + taskId).waitFor({ state: "attached" });
    assert.equal(await t.locator("#task-" + taskId + " [data-difficulty]").count(), 1);
    assert.equal(await db.answer.count({ where: { lessonInstanceId: lessonId, taskId } }), 0);
  } finally { await db.$disconnect(); }
};
