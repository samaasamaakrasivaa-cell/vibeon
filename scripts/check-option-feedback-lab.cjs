// #632 callback. Exercise real answers through the signed-in class, including the HW tab.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
module.exports = async ({ teacher: t, student: s, lessonId, taskId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  try {
    const { templateId, studentId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
    const make = (type, content, order) => db.task.create({ data: {
      type, templateId, section: "lesson", title: "Practice " + order, content, order, options: { tags: { topicName: "Reading" } },
    } });
    const test = await make("test", "Pick two\nA. East*\nB. Wet\nC. North*\nD. Dry", 1);
    const tasks = { open: "Why?\nWhere?", essay: "My holiday", record: "Read aloud", tf: "Ice melts — T",
      pairs: "east — E\nwest — W", columns: "A: one, two\nB: three, four", textorder: "Start\nEnd",
      sentence: "I like tea", letters: "tea — drink", speak: "Discuss\nWhy?", dictation: "Listen", crossword: "tea — drink",
      picture: "tea — drink", mark: "Find [tea]" };
    const header = [];
    for (const [type, content] of Object.entries(tasks)) header.push(await make(type, content, header.length + 2));
    const inline = [];
    for (const [type, content] of Object.entries({ gap: "A [day]", drag: "A [day]", dropdown: "A [day*/days]",
      translate: "День → Day", transform: "Like → Love" })) inline.push(await make(type, content, inline.length + 20));
    const error = await make("errors", "He [go/goes] home", 30);
    const instant = await make("test", "Pick one\nA. East*\nB. Wet", 31);
    await db.task.update({ where: { id: instant.id }, data: { options: { checkMode: "instant" } } });
    const path = "/class/" + lessonId + "?err=0&tab=";
    const url = "/api/class/" + lessonId + "/difficulties";
    const card = (page, id) => page.locator("#task-" + id);
    const options = page => card(page, test.id);
    const flags = async () => (await (await t.request.get(url)).json()).flags;
    const answer = () => db.answer.findFirstOrThrow({ where: { lessonInstanceId: lessonId, taskId: test.id, studentId } });
    // The isolated lab has loopback connectivity even when Chromium reports no external network.
    for (const p of [t, s]) {
      await p.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
    }
    const navigate = async tab => {
      for (const p of [t, s]) {
        await p.goto(path + tab);
        await options(p).locator(".tk-opt input").first().waitFor();
      }
    };
    await navigate("lesson");
    for (const row of header) {
      assert.equal(await card(t, row.id).locator("[data-difficulty]").count(), 1, row.type);
      assert.equal(await card(t, row.id).locator(".tk-toolbar [data-difficulty]").count(), 1, row.type);
    }
    for (const row of inline) assert.equal(await card(t, row.id).locator(".tk-tries-dots[data-difficulty]").count(), 1, row.type);
    const whole = card(t, header[0].id).locator(".tk-toolbar [data-difficulty]");
    await whole.click();
    await card(t, header[0].id).locator("[data-difficulty][aria-pressed=true]").waitFor();
    assert.equal((await flags())[0].whole, true);
    assert.equal(await db.answer.count({ where: { taskId: header[0].id } }), 0);
    await whole.click();
    await card(t, header[0].id).locator("[data-difficulty][aria-pressed=false]").waitFor();
    await card(s, error.id).getByText("go", { exact: true }).click();
    await card(t, error.id).locator(".tk-tries-dots[data-difficulty]").waitFor();
    assert.equal(await card(t, error.id).locator("[data-difficulty]").count(), 1);
    const instantChoices = card(s, instant.id).locator(".tk-opt input");
    await instantChoices.nth(1).check();
    await card(t, instant.id).locator("[data-option='1']").click();
    await card(t, instant.id).locator("[data-menu-flag]").click();
    await card(t, instant.id).locator(".tk-flag-badge").waitFor();
    await instantChoices.first().check();
    await card(t, instant.id).locator(".tk-opt.ok").waitFor();
    await card(t, instant.id).locator(".tk-flag-badge").waitFor();
    assert.equal(await card(t, instant.id).locator("[data-difficulty]").count(), 1);
    await card(t, instant.id).locator("[data-menu-flag]").click();
    await card(t, instant.id).locator(".tk-flag-badge").waitFor({ state: "detached" });
    await options(t).getByTitle("Отправить в домашку").click();
    await options(t).locator("button.bd-on").waitFor();
    await navigate("homework");
    const choices = options(s).locator(".tk-opt input");
    await choices.nth(1).check();
    await choices.nth(3).check();
    assert.equal(await options(t).locator("[data-option]").count(), 0);
    await options(s).getByRole("button", { name: "Проверить", exact: true }).click();
    await options(t).locator(".tk-opt.bad").first().waitFor();
    const before = await answer();
    for (const p of [t, s]) {
      assert.equal(await options(p).locator(".tk-opt.bad").count(), 2);
      assert.equal(await options(p).locator(".tk-opt.ok").count(), 2);
    }
    const trigger = (page, i) => options(page).locator('[data-option="' + i + '"]');
    assert.equal(await options(t).locator("[data-difficulty]").count(), 2);
    for (const i of [1, 3]) {
      const target = trigger(t, i);
      await target.press("Enter");
      await options(t).getByRole("button", { name: /Отметить как затруднение/ }).click();
      await target.locator(".tk-flag-badge").waitFor();
      await target.press("Escape");
    }
    assert.deepEqual((await flags()).map(f => f.option).sort(), [1, 3]);
    assert.deepEqual(await answer(), before);
    assert.equal(await options(s).locator("[data-option]").count(), 0);
    await trigger(t, 3).click();
    await options(t).getByText("Добавить комментарий", { exact: false }).click();
    const input = options(t).locator(".tk-tries-note");
    await input.fill("Think about direction");
    await input.press("Enter");
    await trigger(s, 3).click();
    await options(s).getByText("Think about direction").waitFor();
    assert.equal(await trigger(s, 1).count(), 0);
    const after = await answer();
    for (const key of ["status", "attempts", "teacherReview"]) assert.deepEqual(after[key], before[key]);
    const { gnotes, ...payload } = after.payload;
    assert.deepEqual(payload, before.payload);
    assert.equal(gnotes["test:0:0:3"], "Think about direction");
    await navigate("lesson");
    for (const p of [t,s]) await p.reload();
    await t.evaluate(() => dispatchEvent(new Event("online")));
    await trigger(t, 1).locator(".tk-flag-badge").waitFor();
    await trigger(s, 3).click();
    await options(s).getByText("Think about direction").waitFor();
    assert.equal(await s.locator("[data-difficulty],.tk-flag-badge").count(), 0);
    await trigger(t, 1).click();
    await options(t).getByRole("button", { name: /Снять отметку/ }).click();
    await trigger(t, 1).locator(".tk-flag-badge").waitFor({ state: "detached" });
    assert.deepEqual((await flags()).map(f => f.option), [3]);
    await navigate("homework");
    const gap = card(s, taskId).locator("input.tk-gap").first();
    // Wait for the assignment refresh triggered by the live answer. It can reorder cards.
    await Promise.all([
      t.waitForResponse(r => r.status() === 200 && new URL(r.url()).pathname === "/class/" + lessonId &&
        r.request().headers().rsc === "1"),
      (async () => {
        await gap.fill("two");
        await gap.blur();
      })(),
    ]);
    // A streaming RSC response can stay open. Check the actual teacher UI before interacting.
    await t.waitForFunction(id => document.querySelector("#task-" + id + " input.tk-gap")?.value === "two", taskId);
    // The answer arrives over realtime first. Only refreshed server props set the saved status.
    await card(t, taskId).getByText("Начато", { exact: true }).waitFor();
    const dots = card(t, taskId).locator(".tk-tries-dots[data-difficulty]");
    await dots.waitFor({ state: "visible" });
    await dots.scrollIntoViewIfNeeded();
    // The native popover is mounted through a portal after the trigger ref is set.
    await t.waitForFunction(id => {
      const button = document.querySelector("#task-" + id + " .tk-tries-dots[data-difficulty]");
      return button?.popoverTargetElement?.matches(".hw-gap-popover");
    }, taskId);
    await dots.click();
    await t.locator(".hw-gap-popover [data-menu-flag]").click();
    await dots.locator(".tk-flag-badge").waitFor();
    await t.locator(".hw-gap-popover textarea").fill("Look again");
    await t.locator(".hw-gap-popover button[aria-label=Отправить]").click();
    await t.locator(".hw-gap-popover").getByText("Look again").waitFor();
    await s.reload();
    await card(s, taskId).locator(".tk-tries-dots").click();
    await s.locator(".hw-gap-popover").getByText("Look again").waitFor();
    assert.equal(await s.locator("[data-menu-flag]").count(), 0);
  } finally { await db.$disconnect(); }
};
