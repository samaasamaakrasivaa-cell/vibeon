// #632 synthetic teacher and learner with ordinary logins.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
module.exports = async ({ teacher: t, student: s, lessonId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  try {
    const { templateId, teacherId, studentId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
    const { unitId } = await db.lessonTemplate.update({
      where: { id: templateId },
      data: { sections: [{ id: "a", title: "Choices" }] },
    });
    const b = (p, name) => p.getByRole("button", { name, exact: true }).first();
    const d = t.locator("dialog[open]:visible").last();
    const ideas = [
      "I need my phone for work.",
      "My friends expect instant replies.",
      "I use it to relax.",
      "I might miss an emergency.",
      "I learn things online.",
      "Everyone else does it.",
    ];
    await t.goto("/builder/" + templateId);
    await t.waitForTimeout(600);
    await b(t, "Добавить задание").click();
    await b(d, "Свободное ранжирование").click();
    await d
      .locator(".ted-title")
      .fill("Rank these excuses for not reducing screen time from most to least convincing.");
    const field = d.getByLabel(/Варианты по одному/);
    await field.fill(ideas[0]);
    assert(await b(d, "Сохранить задание").isDisabled());
    await field.fill(ideas.join("\n"));
    const file = t.waitForEvent("download");
    await b(d, "Скачать задание JSON").click();
    const raw = require("node:fs").readFileSync(await (await file).path());
    assert.equal(JSON.parse(raw.toString()).content, ideas.join("\n"));
    await b(d, "Сохранить задание").click();
    await d.waitFor({ state: "hidden" });
    const task = await db.task.findFirstOrThrow({ where: { templateId, type: "freerank" } });
    const copy = await db.lessonTemplate.create({
      data: { unitId, title: "Clone", sections: [{ id: "a", title: "Copy" }] },
    });
    await t.goto("/builder/" + copy.id);
    await t.waitForTimeout(500);
    await b(t, "Импорт").click();
    await d.locator("input[type=file]").setInputFiles({ name: "rank.json", mimeType: "application/json", buffer: raw });
    await d.locator("#imp-mode").waitFor();
    await d.getByRole("button", { name: /Добавить в урок:/ }).click();
    await d.waitFor({ state: "hidden" });
    const cloned = await db.task.findFirstOrThrow({ where: { templateId: copy.id, type: "freerank" } });
    assert.equal(cloned.content, task.content);
    assert.notEqual(cloned.id, task.id);
    const card = (p) => p.locator("#task-" + task.id);
    const T = card(t),
      S = card(s);
    const open = async (p, tab, id = lessonId) => {
      await p.goto("/class/" + id + "?tab=" + tab + "&err=0");
      await card(p).waitFor();
      await p.waitForTimeout(550);
    };
    const answer = () =>
      db.answer.findFirstOrThrow({ where: { studentId, lessonInstanceId: lessonId, taskId: task.id } });
    const endpoint = "/api/class/" + lessonId + "/act";
    const invalid = {
      type: "answer",
      key: "place",
      value: { own: [], draft: null, order: [0, 0, 0, 0, 0, 0], finished: true },
      expected: null,
      testRound: "0",
      taskId: task.id,
    };
    await Promise.all([open(t, "lesson"), open(s, "lesson")]);
    assert.equal((await s.request.post(endpoint, { data: invalid })).ok(), false);
    assert.equal(
      (
        await t.request.post(endpoint, {
          data: { ...invalid, value: { own: [], draft: null, order: [0, 1, 2, 3, 4, 5], finished: true } },
        })
      ).ok(),
      false,
    );
    const rows = (p) => p.locator("ol li");
    // Reproduce a partial drop target. The browser scrolls between press and
    // release, which used to cancel HTML dragstart without saving an answer.
    await s.setViewportSize({ width: 390, height: 844 });
    await open(s, "lesson");
    await rows(S).first().dragTo(rows(S).nth(2));
    await rows(T).nth(2).getByText(ideas[0], { exact: true }).waitFor();
    assert.deepEqual((await answer()).payload.place.order, [1, 2, 0, 3, 4, 5]);
    // Start each viewport on a settled lesson and verify the saved order
    // before the next gesture. Resizing during a tap can suppress its click.
    await s.setViewportSize({ width: 1360, height: 900 });
    await open(s, "lesson");
    await rows(S).nth(2).getByText(ideas[0], { exact: true }).waitFor();
    await rows(S)
      .nth(1)
      .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await rows(S).nth(2).dragTo(rows(S).first());
    await rows(T).first().getByText(ideas[0], { exact: true }).waitFor();
    assert.deepEqual((await answer()).payload.place.order, [0, 1, 2, 3, 4, 5]);
    await rows(S).first().dragTo(rows(S).nth(2));
    await rows(T).nth(2).getByText(ideas[0], { exact: true }).waitFor();
    assert.deepEqual((await answer()).payload.place.order, [1, 2, 0, 3, 4, 5]);
    await s.setViewportSize({ width: 375, height: 810 });
    await open(s, "lesson");
    await rows(S).nth(2).getByText(ideas[0], { exact: true }).waitFor();
    assert(await S.evaluate((el) => el.scrollWidth <= el.clientWidth + 2));
    const up = b(S, "Выше · " + ideas[0]);
    if (await s.evaluate(() => navigator.maxTouchPoints > 0)) await up.tap();
    else await up.press("Enter");
    await rows(T).nth(1).getByText(ideas[0], { exact: true }).waitFor();
    await s.reload();
    await rows(S).nth(1).getByText(ideas[0], { exact: true }).waitFor();
    const fieldOwn = S.getByLabel("Свой пункт");
    for (const text of ["Remove me", "I read the news."]) {
      await b(S, "+ Свой пункт").click();
      await fieldOwn.fill(text);
      await b(S, "Добавить").click();
    }
    await b(S, "Выше · I read the news.").click();
    await b(S, "Выше · Remove me").click();
    await b(S, "Удалить · Remove me").click();
    await b(S, "Изменить · I read the news.").click();
    await s.context().setOffline(true);
    await fieldOwn.fill("I use maps.");
    await s.waitForTimeout(1050);
    await s.context().setOffline(false);
    await T.getByText(/Черновик.*I use maps/).waitFor();
    await s.reload();
    assert.equal(await fieldOwn.inputValue(), "I use maps.");
    await b(S, "Сохранить").click();
    await b(S, "Выше · I use maps.").click();
    await rows(T).nth(5).getByText("I use maps.", { exact: false }).last().waitFor();
    await s.reload();
    await b(S, "Ниже · I use maps.").click();
    await rows(T).nth(6).getByText("I use maps.", { exact: false }).last().waitFor();
    await T.getByTitle("Отправить в домашку").click();
    await T.locator("button.bd-on").waitFor();
    await Promise.all([open(t, "homework"), open(s, "homework")]);
    await b(S, "Выше · " + ideas[5]).click();
    await b(S, "+ Свой пункт").click();
    await fieldOwn.fill("Reading for class");
    await fieldOwn.press("Enter");
    await b(S, "Выше · Reading for class").click();
    await b(S, "Завершить ранжирование").click();
    await T.getByText(/Без оценки.*Завершено/).waitFor();
    const hw = await answer();
    assert.equal(hw.status, "SUBMITTED");
    assert.equal(hw.teacherReview, null);
    assert.deepEqual(hw.payload.place.order, [1, 0, 2, 3, 5, 4, 7, 6]);
    assert.deepEqual(hw.payload.place.own, ["I use maps.", "Reading for class"]);
    await t.reload();
    await rows(T).nth(4).getByText(ideas[5], { exact: true }).waitFor();
    await b(T, "Другие действия задания").click();
    await b(T, "Задать заново").click();
    await b(d, "Задать заново").click();
    await d.waitFor({ state: "hidden" });
    await b(S, "Завершить ранжирование").waitFor();
    const live = (await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } })).live;
    assert.deepEqual(live.homeworkWritingV1.history[task.id].at(-1).answer.payload.place, hw.payload.place);
    const peer = await db.student.create({ data: { teacherId, name: "Other learner", status: "ACTIVE" } });
    const meeting = await db.lessonInstance.create({
      data: { studentId: peer.id, teacherId, templateId, noBill: true, status: "DONE", startsAt: new Date() },
    });
    await open(t, "lesson", meeting.id);
    await T.getByText(/ответа пока нет/).waitFor();
    assert.equal((await s.request.get("/class/" + meeting.id)).status(), 404);
  } finally {
    await db.$disconnect();
  }
};
