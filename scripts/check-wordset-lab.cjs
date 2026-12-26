// #632 worker supplies normal teacher and learner browser sessions on disposable data.
const assert = require("node:assert/strict");
module.exports = async ({ teacher, student, lessonId }) => {
  const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
  const db = new PrismaClient();
  try {
    assert.equal(process.env.AI_PROVIDER, "mock");
    const original = await db.lessonInstance.findUniqueOrThrow({
      where: { id: lessonId },
      include: { template: true },
    });
    const { teacherId, studentId } = original;
    const { id: templateId } = await db.lessonTemplate.create({
      data: { unitId: original.template.unitId, title: "Vocabulary", sections: [{ id: "a", title: "Practice" }] },
    });
    const active = await db.lessonInstance.create({
      data: { templateId, studentId, teacherId, noBill: true, startsAt: new Date() },
    });
    const prev = await db.lessonInstance.create({
      data: {
        templateId,
        studentId,
        teacherId,
        noBill: true,
        startsAt: new Date(Date.now() - 86400000),
        status: "DONE",
      },
    });
    const legacy = await db.task.create({
      data: {
        templateId,
        section: "lesson",
        rubricId: "a",
        type: "wordset",
        title: "Legacy words",
        content: "tulip — a spring flower — A tulip blooms.",
      },
    });
    const prior = await db.answer.create({
      data: {
        lessonInstanceId: prev.id,
        studentId,
        taskId: legacy.id,
        payload: { "wordExample:0": { word: "tulip", tr: "a spring flower", text: "My tulip is red." } },
        status: "REVIEWED",
        teacherReview: { comment: "Original" },
        shownToStudent: true,
      },
    });
    const btn = (p, name) => p.getByRole("button", { name, exact: typeof name === "string" }).first();
    const dialog = teacher.locator("dialog[open]:visible").last();
    const upload = async (tasks) => {
      await btn(teacher, "Импорт").click();
      await dialog.locator("input[type=file]").setInputFiles({
        name: "words.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ importKind: "exercises", tasks })),
      });
      await dialog.locator("#imp-mode").waitFor();
    };
    const set = {
      type: "wordset",
      title: "Word lab",
      entries: [
        {
          word: "take part",
          definition: "to join an activity",
          translation: "участвовать",
          examples: ["I take part every week.", "Do you take part?"],
        },
        { word: "cat", translation: "кошка" },
        { word: "mindful", definition: "paying attention" },
      ],
      wordset: { translation: true, definition: true, examples: true },
    };
    const calls = () => db.aiCall.count({ where: { teacherId, kind: "word-card" } });
    const count = await calls();
    await teacher.goto("/builder/" + templateId);
    await upload([set, { type: "wordset", title: "Legacy RU", content: "sound — звук — I heard a sound." }]);
    await btn(dialog, /Добавить в урок:/).click();
    await dialog.waitFor({ state: "hidden" });
    const one = () => db.task.findFirstOrThrow({ where: { templateId, title: "Word lab", section: "lesson" } });
    const added = await one();
    assert(added.content.startsWith("@wordset/v1 "));
    await upload([set]);
    await btn(dialog, /Добавить в урок:/).click();
    await dialog.getByRole("alert").waitFor();
    assert.equal(await db.task.count({ where: { templateId, title: "Word lab" } }), 1);
    await btn(dialog, "Close").click();
    const article = teacher.locator("article.tk").filter({ hasText: "Word lab" }).first();
    await btn(article, "Редактировать задание").click();
    const preview = dialog.locator(".ted-prev");
    await preview.getByText("to join an activity").first().waitFor();
    await teacher.setViewportSize({ width: 375, height: 812 });
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 2), "wordset editor overflow");
    await teacher.setViewportSize({ width: 1360, height: 900 });
    const toggle = (name) => dialog.getByRole("switch", { name, exact: true });
    await toggle("Примеры").click();
    assert.equal(await preview.locator(".tk-wexample").count(), 0);
    await toggle("Примеры").click();
    await toggle("Русский перевод").click();
    assert(await toggle("English definition").isDisabled());
    assert(await btn(dialog, "Сохранить задание").isDisabled());
    await toggle("Русский перевод").click();
    assert.equal(await calls(), count);
    await btn(dialog, "Сгенерировать недостающие примеры").click();
    await dialog.getByText(/Добавлено 1 \/ 2/).waitFor();
    await preview.getByText(/sleeps on the sofa/).waitFor();
    assert.equal(await preview.locator(".tk-wexample").count(), 3);
    await btn(dialog, "Сохранить задание").click();
    await btn(dialog, "Сохранить новую версию").click();
    await dialog.waitFor({ state: "hidden" });
    const task = await one();
    const url = "/class/" + active.id;
    await Promise.all([teacher, student].map((p) => p.goto(url + "?tab=lesson&err=0")));
    const card = (p) => p.locator("#task-" + task.id + " .tk-wcard").first();
    for (const p of [teacher, student]) {
      await card(p).waitFor();
      assert.equal(await card(p).locator(".tk-wdefinition").innerText(), "to join an activity");
      assert.equal(await card(p).locator(".tk-wtranslation").innerText(), "участвовать");
      assert.deepEqual(await card(p).locator(".tk-wexample").allTextContents(), set.entries[0].examples);
    }
    const sentence = "I take part in a club.";
    await card(student).locator("textarea.tk-winput").fill(sentence);
    await card(student).locator("textarea.tk-winput").blur();
    await teacher.waitForFunction(
      (id) => document.querySelector("#task-" + id + " textarea.tk-winput")?.value === "I take part in a club.",
      task.id,
    );
    await card(teacher).locator(".wplus").click();
    await card(teacher).locator(".wsaved").waitFor();
    const saved = await db.word.findFirstOrThrow({ where: { studentId, word: "take part" } });
    assert.equal(saved.definition, "to join an activity");
    assert.equal(saved.translation, "участвовать");
    assert.equal(saved.example, set.entries[0].examples.join("\n"));
    assert.equal(saved.ownExample, sentence);
    const emptySet = await db.task.create({
      data: {
        templateId,
        section: "lesson",
        rubricId: "a",
        type: "wordset",
        title: "Explicitly empty examples",
        content:
          '@wordset/v1 {"translation":true,"definition":false,"examples":false,"entries":[{"word":"book","translation":"бронировать"}]}',
      },
    });
    await student.reload();
    const emptyCard = student.locator("#task-" + emptySet.id);
    await emptyCard.locator(".wplus").click();
    await emptyCard.locator(".wsaved").waitFor();
    await card(student).locator(".wsaved").waitFor();
    assert.equal(await card(student).locator("textarea.tk-winput").inputValue(), sentence);
    const another = await db.lessonInstance.create({
      data: { templateId, studentId, teacherId, noBill: true, startsAt: new Date(Date.now() + 3600000) },
    });
    await student.goto("/class/" + another.id + "?tab=lesson&err=0");
    await card(student).locator(".wsaved").waitFor();
    assert.equal(
      (await db.word.findUniqueOrThrow({ where: { id: saved.id } })).sourceLessonId,
      saved.sourceLessonId,
    );
    await student.setViewportSize({ width: 375, height: 812 });
    for (const p of [teacher, student]) {
      await p.goto(url + "?tab=words");
      const row = p.locator(".tk-wcard").filter({ hasText: "paying attention" }).first();
      await row.waitFor();
      assert.equal(await row.locator(".tk-wtranslation").count(), 0);
      assert(await row.evaluate((node) => node.scrollWidth <= node.clientWidth + 2));
      if (p === teacher) {
        const done = teacher.waitForResponse(
          (r) => r.url().endsWith("/act") && r.request().postData()?.includes('"training"'),
        );
        await btn(p, "В домашку").click();
        assert((await done).ok());
      }
      await btn(p, "Тренировать новые слова").click();
      await p.locator("button.wcard").first().click();
      await p
        .locator("button.wcard")
        .first()
        .getByText(/to join an activity|звук|a spring flower|кошка|paying attention|бронировать/)
        .first()
        .waitFor();
    }
    await student.goto(url + "?tab=homework&err=0");
    await btn(student, "Начать").click();
    await student.locator("button.wcard").first().click();
    await student
      .locator("button.wcard")
      .first()
      .getByText(/to join an activity|звук|a spring flower|кошка|paying attention|бронировать/)
      .first()
      .waitFor();
    await student.goto("/student/words?tab=list");
    await student.getByText("to join an activity").first().waitFor();
    await student.getByText("бронировать", { exact: true }).first().scrollIntoViewIfNeeded();
    await student.waitForTimeout(500);
    const unfilled = await db.word.findFirstOrThrow({ where: { studentId, word: "book" } });
    assert.equal(unfilled.example, "");
    assert.equal(unfilled.definition, null);
    assert.equal(await calls(), count);
    await teacher.goto("/builder/" + templateId);
    await teacher.getByRole("button", { name: "Добавить задание", exact: true }).last().click();
    await btn(dialog, "Набор слов").click();
    await dialog.locator(".ted-title").fill("Joined lists");
    await dialog.getByText("Объединить два списка EN и RU").click();
    await dialog.getByLabel("EN", { exact: true }).fill("tulip — a flower — One tulip blooms.\nTulip — a plant");
    await dialog.getByLabel("RU", { exact: true }).fill("tulip — тюльпан — I like this tulip.\nbee — пчела");
    const combine = btn(dialog, "Заменить черновик по предпросмотру");
    assert(await combine.isDisabled());
    await dialog.getByText(/Есть разные значения/).click();
    await combine.click();
    assert.equal(await preview.locator(".tk-wcard").count(), 2);
    assert.equal(await preview.locator(".tk-wexample").count(), 2);
    await btn(dialog, "Сохранить задание").click();
    await dialog.waitFor({ state: "hidden" });
    const merged = await db.task.findFirstOrThrow({ where: { templateId, title: "Joined lists" } });
    assert(merged.content.includes("a flower; a plant"));
    assert(merged.content.includes("тюльпан"));
    assert.deepEqual(await db.answer.findUnique({ where: { id: prior.id } }), prior);
    assert.deepEqual(await db.task.findUnique({ where: { id: legacy.id } }), legacy);
  } finally {
    await db.$disconnect();
  }
};
