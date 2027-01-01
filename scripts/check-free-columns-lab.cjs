// #632 synthetic teacher/learner callback.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
module.exports = async ({ teacher: t, student: s, lessonId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  try {
    const {
      templateId,
      studentId,
      teacherId: taskTeacher,
    } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
    await db.lessonTemplate.update({
      where: { id: templateId },
      data: { sections: [{ id: "a", title: "Discussion" }] },
    });
    const b = (p, name) => p.getByRole("button", { name, exact: true }).first();
    const dlg = t.locator("dialog[open]:visible").last();
    await t.goto("/builder/" + templateId);
    await t.waitForTimeout(650);
    await b(t, "Добавить задание").click();
    await b(dlg, "Свободная сортировка").click();
    await dlg.locator(".ted-title").fill("Discuss your choices");
    await dlg.getByLabel("Названия колонок").fill("Keep\nKeep");
    assert(await b(dlg, "Сохранить задание").isDisabled());
    await dlg.getByLabel("Названия колонок").fill("Keep\nDitch\nIt depends");
    await dlg.getByLabel("Предложенные варианты").fill("Night messages\nMorning walks");
    const download = t.waitForEvent("download");
    await b(dlg, "Скачать задание JSON").click();
    const raw = require("node:fs").readFileSync(await (await download).path());
    const exported = JSON.parse(raw.toString());
    assert.equal(exported.type, "freecolumns");
    assert.equal(exported.id, undefined);
    await b(dlg, "Сохранить задание").click();
    await dlg.waitFor({ state: "hidden" });
    const task = await db.task.findFirstOrThrow({ where: { templateId, type: "freecolumns" } });
    assert.equal(task.content, exported.content);
    const { unitId } = await db.lessonTemplate.findUniqueOrThrow({ where: { id: templateId } });
    const copy = await db.lessonTemplate.create({
      data: { unitId, title: "Discussion clone", sections: [{ id: "a", title: "Practice" }] },
    });
    const old = await db.task.create({
      data: {
        templateId: copy.id,
        section: "lesson",
        rubricId: "a",
        type: "columns",
        title: "Previous task",
        content: "Fruit: apple\nAnimal: dog",
        order: 1,
      },
    });
    const prior = await db.lessonInstance.create({
      data: {
        templateId: copy.id,
        teacherId: taskTeacher,
        studentId,
        status: "DONE",
        noBill: true,
        startsAt: new Date(Date.now() - 3600000),
        homework: { create: { manual: true, extraTaskIds: [old.id] } },
      },
    });
    const previous = await db.answer.create({
      data: {
        lessonInstanceId: prior.id,
        taskId: old.id,
        studentId,
        status: "REVIEWED",
        shownToStudent: true,
        payload: { place: { apple: 0, dog: 1 } },
        teacherReview: { ok: true, comment: "Retain me" },
      },
    });
    await t.goto("/builder/" + copy.id);
    await t.waitForTimeout(600);
    await b(t, "Импорт").click();
    await dlg
      .locator("input[type=file]")
      .setInputFiles({ name: "clone.json", mimeType: "application/json", buffer: raw });
    await dlg.locator("#imp-mode").waitFor();
    await dlg.getByText("Место вставки", { exact: true }).first().click();
    await dlg.locator("#imp-position").selectOption(old.id);
    await dlg.getByRole("button", { name: /Добавить в урок:/ }).click();
    await dlg.waitFor({ state: "hidden" });
    const rows = await db.task.findMany({ where: { templateId: copy.id }, orderBy: { order: "asc" } });
    assert.deepEqual(
      rows.map((x) => x.type),
      ["freecolumns", "columns"],
    );
    assert.equal(rows[0].content, task.content);
    assert.notEqual(rows[0].id, task.id);
    const previousCard = t.locator("article.tk").filter({ hasText: "Previous task" });
    await b(previousCard, "Удалить").click();
    await previousCard.waitFor({ state: "hidden" });
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: old.id } })).section, "archived:lesson");
    assert.deepEqual(await db.answer.findUnique({ where: { id: previous.id } }), previous);
    assert.deepEqual((await db.homework.findUniqueOrThrow({ where: { lessonInstanceId: prior.id } })).extraTaskIds, [
      old.id,
    ]);
    await b(t, "Отменить").click();
    await previousCard.waitFor();
    assert.deepEqual(await db.answer.findUnique({ where: { id: previous.id } }), previous);
    const card = (p) => p.locator("#task-" + task.id);
    const T = card(t),
      S = card(s);
    const open = async (p, tab) => {
      await p.goto("/class/" + lessonId + "?tab=" + tab + "&err=0");
      await card(p).waitFor();
      await p.waitForTimeout(600);
    };
    const answer = () =>
      db.answer.findFirstOrThrow({ where: { taskId: task.id, studentId, lessonInstanceId: lessonId } });
    const api = "/api/class/" + lessonId + "/act";
    const bin = (p, name) => p.locator('section[aria-label="' + name + '"]');
    await Promise.all([open(t, "lesson"), open(s, "lesson")]);
    await s.setViewportSize({ width: 375, height: 812 });
    assert(await S.evaluate((el) => el.scrollWidth <= el.clientWidth + 2));
    await b(S, "Night messages").press("Enter");
    await b(bin(S, "Ditch"), "Перенести сюда").press("Space");
    await bin(T, "Ditch").getByText("Night messages").waitFor();
    const plus = (name) => b(S, "Добавить вариант · " + name);
    assert.equal(await S.getByRole("button", { name: /Добавить вариант ·/ }).count(), 3);
    await plus("Keep").click();
    const draft = S.getByLabel("Свой вариант");
    await draft.fill("Weekend plans");
    await T.getByText(/Черновик.*Weekend plans/).waitFor();
    await s.reload();
    await draft.waitFor();
    assert.equal(await draft.inputValue(), "Weekend plans");
    await b(bin(S, "Keep"), "Добавить").click();
    await plus("Keep").click();
    await draft.fill("Tea break");
    await draft.press("Enter");
    await b(S, "Свой вариант · Tea break").click();
    await b(S, "Изменить").click();
    await s.context().setOffline(true);
    await draft.fill("Lunch break");
    await s.waitForTimeout(1100);
    await s.context().setOffline(false);
    await T.getByText(/Черновик.*Lunch break/).waitFor();
    await s.reload();
    assert.equal(await draft.inputValue(), "Lunch break");
    await b(S, "Сохранить").click();
    await bin(T, "Keep").getByText("Lunch break", { exact: false }).last().waitFor();
    await b(S, "Свой вариант · Lunch break").click();
    await b(S, "Удалить вариант").click();
    await bin(T, "Keep").getByText("Lunch break", { exact: false }).last().waitFor({ state: "hidden" });
    await bin(S, "Keep").getByText("Weekend plans", { exact: false }).last().click();
    await b(S, "Убрать из колонки").click();
    await bin(S, "Варианты").getByText("Weekend plans", { exact: false }).last().click();
    await b(bin(S, "It depends"), "Перенести сюда").click();
    await bin(T, "It depends").getByText("Weekend plans", { exact: false }).last().waitFor();
    await s.context().setOffline(true);
    await b(S, "Morning walks").click();
    await b(bin(S, "Keep"), "Перенести сюда").click();
    await s.waitForTimeout(1100);
    await s.context().setOffline(false);
    await bin(T, "Keep").getByText("Morning walks").waitFor();
    await b(S, "Завершить распределение").click();
    await T.getByText(/Без оценки.*Завершено/).waitFor();
    const first = await answer();
    assert.equal(first.status, "SUBMITTED");
    assert.deepEqual(first.payload.place.targets, [1, 0]);
    assert.equal(first.payload.place.own[0].to, 2);
    const stale = {
      type: "answer",
      taskId: task.id,
      key: "place",
      expected: first.payload.place,
      value: { ...first.payload.place, finished: false },
      testRound: "0",
    };
    assert.equal((await s.request.post(api, { data: stale })).status(), 409);
    s.once("dialog", (d) => d.accept());
    await S.getByTitle("Решить заново").click();
    await plus("Keep").waitFor();
    assert.deepEqual((await answer()).payload.rounds[0].p.place, first.payload.place);
    assert.equal((await s.request.post(api, { data: stale })).status(), 409);
    await T.getByTitle("Отправить в домашку").click();
    await T.locator("button.bd-on").waitFor();
    await Promise.all([open(t, "homework"), open(s, "homework")]);
    for (const name of ["Night messages", "Morning walks"]) {
      await b(S, name).click();
      await b(bin(S, "Keep"), "Перенести сюда").click();
    }
    await plus("Ditch").click();
    await draft.fill("Homework idea");
    await b(bin(S, "Ditch"), "Добавить").click();
    await b(S, "Завершить распределение").click();
    await T.getByText(/Без оценки.*Завершено/).waitFor();
    await Promise.all([t.reload(), s.reload()]);
    await bin(T, "Ditch").getByText("Homework idea", { exact: false }).last().waitFor();
    await S.getByText(/Без оценки.*Завершено/).waitFor();
    const hw = await answer();
    assert.equal(hw.status, "SUBMITTED");
    assert.equal(hw.teacherReview, null);
    assert.equal((await s.request.post(api, { data: { type: "retry", taskId: task.id } })).ok(), false);
    await b(T, "Другие действия задания").click();
    await b(T, "Задать заново").click();
    await b(dlg, "Задать заново").click();
    await dlg.waitFor({ state: "hidden" });
    await plus("Keep").waitFor();
    assert.equal(await draft.count(), 0);
    assert.equal(await S.getByText("Homework idea", { exact: false }).filter({ visible: true }).count(), 0);
    await S.getByText(/Прошлые выдачи/)
      .first()
      .click();
    await S.getByText("Homework idea", { exact: false }).last().waitFor();
    const live = (await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } })).live;
    assert.deepEqual(live.homeworkWritingV1.history[task.id].at(-1).answer.payload.place, hw.payload.place);
    assert.equal((await s.request.post(api, { data: { ...stale, homework: true } })).ok(), false);
  } finally {
    await db.$disconnect();
  }
};
