// #632 callback. Real class controls and synthetic accounts only.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher: t, student: s, lessonId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  try {
    const { templateId, studentId, teacherId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
    const { unitId } = await db.lessonTemplate.update({ where: { id: templateId },
      data: { sections: [{ id: "read", title: "Reading" }] } });
    const other = await db.lessonTemplate.create({ data: { unitId, title: "Winter Memories" } });
    const exercise = (type, content, order) => db.task.create({ data: { templateId, title: "Reading " + order,
      section: "lesson", rubricId: "read", type, order, content, options: { checkMode: "instant" } } });
    const tf = await exercise("tf", "Birds fly — T", 1);
    const gap = await exercise("gap", "We [went] home.", 2);
    const copy = await exercise("tf", tf.content, 3);
    const partial = await exercise("tf", "Snow is white — T\nIce is hot — F", 4);
    await db.task.update({ where: { id: partial.id }, data: { options: { checkMode: "button" } } });
    const card = (page, task) => page.locator("#task-" + task.id);
    const open = async (page, id, tab) => {
      await page.goto("/class/" + id + "?tab=" + tab + "&err=0");
      await card(page, tf).waitFor();
    };
    const lessonTab = async page => {
      await page.locator(".cls-tabs button").first().click();
      if (page === s) {
        const exit = s.locator("dialog[open]").getByRole("button", { name: "Выйти", exact: true });
        await Promise.race([exit.waitFor(), s.locator(".cls-tabs button[aria-current=page]").first().filter({ hasText: "Урок" }).waitFor()]);
        if (await exit.isVisible()) await exit.click();
      }
      await page.locator(".cls-tabs button[aria-current=page]").filter({ hasText: "Урок" }).waitFor();
    };
    const selected = page => card(page, tf).locator('.tk-tf button[aria-pressed=true]');
    const field = page => card(page, gap).locator("input.tk-gap").first();
    const expectAnswers = async page => {
      await selected(page).waitFor();
      assert.equal(await selected(page).innerText(), "True");
      await page.waitForFunction(id => document.querySelector("#task-" + id + " input.tk-gap")?.value === "went", gap.id);
      for (const task of [tf, gap]) await page.locator("#task-" + task.id + ".tk-donebg").waitFor();
    };
    await open(t, lessonId, "lesson");
    for (const task of [tf, gap, partial]) {
      await card(t, task).getByTitle("Отправить в домашку").click();
      await card(t, task).locator("button.bd-on").waitFor();
    }
    await open(s, lessonId, "homework");
    await t.locator(".cls-tabs button").nth(1).click();
    await card(s, tf).locator(".tk-tf button").first().click();
    await selected(t).waitFor();
    await card(s, partial).locator(".tk-tf button").first().click();
    await card(s, partial).getByRole("button", { name: "Проверить", exact: true }).click();
    await t.locator("#task-" + partial.id + ".tk-donebg").waitFor();
    await t.locator(".cls-tabs button").first().click();
    await t.locator("#task-" + partial.id + ".tk-donebg").waitFor();
    await selected(t).waitFor();
    // Reverse direction in the same attempt, while the teacher is on homework.
    await lessonTab(s);
    await t.locator(".cls-tabs button").nth(1).click();
    await field(s).fill("went");
    await field(s).blur();
    await expectAnswers(t);
    for (const page of [t, s]) {
      await page.locator(".cls-tabs button").nth(1).click();
      await expectAnswers(page);
      await lessonTab(page);
      await expectAnswers(page);
      await page.reload();
      await expectAnswers(page);
    }
    const source = () => db.answer.findMany({ where: { lessonInstanceId: lessonId, studentId, taskId: { in: [tf.id, gap.id] } },
      orderBy: { taskId: "asc" }, select: { id: true, payload: true, status: true, teacherReview: true, attempts: true } });
    const saved = await source();
    assert.equal(saved.length, 2);
    await t.locator("header button").filter({ hasText: "Другой урок" }).click();
    const dialog = t.locator("dialog[open]").last();
    await dialog.getByText(other.title, { exact: true }).click();
    await dialog.getByText("Завершить — урок пройден").click();
    await dialog.getByRole("button", { name: /Закрепить.*Winter/ }).click();
    await t.waitForFunction(() => document.querySelector("header .cls-crumb b")?.innerText.includes("Winter Memories"));
    await open(t, lessonId, "homework");
    await expectAnswers(t);
    const meeting = (sid, offset) => db.lessonInstance.create({ data: { studentId: sid, teacherId, templateId,
      startsAt: new Date(Date.now() - offset), status: "DONE", noBill: true } });
    // #666 independent work has a different store, even for the very same task ID.
    const independent = async () => {
      await s.goto("/class/" + lessonId + "?tab=lesson");
      await s.locator("header button").filter({ hasText: "Уроки курса" }).click();
      await s.locator('dialog[open] [data-material="' + templateId + '"]').click();
      const choices = s.locator("#self-section-0 .tk-tf").first().locator("button");
      await choices.first().waitFor();
      return choices;
    };
    const previousRevision = await db.materialAttempt.create({ data: {
      studentId, templateId, taskId: tf.id, revision: "previous-fixture", version: 1, payload: { ans: { 0: "T" } },
    } });
    await (await independent()).nth(1).click();
    await s.getByText("Сохранено", { exact: true }).first().waitFor();
    assert.equal(await (await independent()).nth(1).getAttribute("aria-pressed"), "true");
    const personal = () => db.materialAttempt.findMany({ where: { studentId, templateId, taskId: tf.id }, orderBy: { revision: "asc" } });
    const privateRows = await personal();
    assert.equal(privateRows.length, 2);
    assert.deepEqual(privateRows.find(x => x.revision === previousRevision.revision), previousRevision);
    assert.equal(privateRows.find(x => x.revision !== previousRevision.revision).payload.ans[0], "F");
    assert.deepEqual(await source(), saved);
    const next = await meeting(studentId, 2000);
    for (const page of [t, s]) {
      await open(page, next.id, "lesson");
      await expectAnswers(page);
      await page.locator("#task-" + partial.id + ".tk-donebg").waitFor();
      assert.equal(await card(page, partial).locator(".tk-tf button[aria-pressed=true]").count(), 1);
      assert.equal(await card(page, copy).locator(".tk-tf button[aria-pressed=true]").count(), 0);
      await page.reload();
      await expectAnswers(page);
      await page.locator("#task-" + partial.id + ".tk-donebg").waitFor();
    }
    const endpoint = "/api/class/" + next.id + "/answers?templateId=" + templateId;
    assert.equal((await (await t.request.get(endpoint)).json())[studentId][tf.id].ans[0], "T");
    assert.equal((await (await s.request.get(endpoint + "&scope=own")).json()).answers[tf.id].ans[0], "T");
    // Older deployments stored assignments per pin in live.hwByTemplate.
    const previous = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId }, include: { homework: true } });
    await db.lessonInstance.update({ where: { id: lessonId }, data: {
      live: { ...previous.live, hwHistoryRestored: false, hwByTemplate: { [templateId]: { extraTaskIds: [tf.id, gap.id, partial.id] } } },
      homework: { update: { extraTaskIds: [] } },
    } });
    for (const page of [t, s]) {
      await page.reload();
      await expectAnswers(page);
    }
    // A new assignment cannot be satisfied by a carried answer.
    for (const task of [tf, partial]) {
      await card(t, task).getByTitle("Отправить в домашку").click();
      await card(t, task).locator("button.bd-on").waitFor();
    }
    for (const page of [t, s]) {
      await open(page, next.id, "homework");
      assert.equal(await selected(page).count(), 0);
      await card(page, partial).waitFor();
      assert.equal(await card(page, partial).locator(".tk-tf button[aria-pressed=true]").count(), 0);
      assert.equal(await page.locator("#task-" + partial.id + ".tk-donebg").count(), 0);
    }
    await card(s, tf).locator(".tk-tf button").nth(1).click();
    await selected(t).waitFor();
    await t.locator(".cls-tabs button").first().click();
    assert.equal(await selected(t).innerText(), "False");
    const peer = await db.student.create({ data: { teacherId, name: "Synthetic peer", status: "ACTIVE" } });
    const unrelated = await meeting(peer.id, 1000);
    await open(t, unrelated.id, "lesson");
    assert.equal(await selected(t).count(), 0);
    await t.reload();
    await card(t, tf).waitFor();
    assert.equal(await selected(t).count(), 0);
    assert.equal(await db.materialAttempt.count({ where: { studentId: peer.id } }), 0);
    assert.deepEqual(await personal(), privateRows);
    assert.equal((await s.request.get("/class/" + unrelated.id)).status(), 404);
    assert.deepEqual(await source(), saved);
  } finally { await db.$disconnect(); }
};
