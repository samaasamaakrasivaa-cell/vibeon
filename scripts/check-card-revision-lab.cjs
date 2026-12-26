// Pinned agent-lab scenario. The worker owns login and checks isolation.
const assert = require("node:assert/strict");
module.exports = async ({ teacher, student, lessonId }) => {
  const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
  const db = new PrismaClient();
  try {
    const { teacherId, studentId, templateId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
    await db.lessonTemplate.update({
      where: { id: templateId },
      data: {
        sections: [
          { id: "a", title: "Lead-in" },
          { id: "b", title: "Practice" },
        ],
      },
    });
    const l = await db.lessonInstance.create({
      data: { teacherId, studentId, templateId, noBill: true, status: "PLANNED", startsAt: new Date() },
    });
    const card = await db.task.create({
      data: {
        templateId,
        section: "lesson",
        rubricId: "a",
        title: "Draft exercise",
        type: "gap",
        content: "A [wrong].\nB [other].\nC [stay].",
        options: { teacherKey: "private-teacher-reference" },
      },
    });
    const prior = await db.answer.create({
      data: {
        lessonInstanceId: lessonId,
        studentId,
        taskId: card.id,
        status: "REVIEWED",
        shownToStudent: true,
        attempts: 3,
        teacherReview: { comment: "old review", ok: true },
        payload: { val: { "0:1": "wrong" }, checked: true },
      },
    });
    const draft = await db.answer.create({
      data: {
        lessonInstanceId: l.id,
        studentId,
        taskId: card.id,
        payload: { val: { "0:1": "right", "1:1": "other", "2:1": "stay" } },
      },
    });
    const writing = await db.task.create({ data: {
      templateId, section: "lesson", rubricId: "a", title: "Published writing", type: "open",
      content: "How was your day?", options: {},
    } });
    const scope = { lessonInstanceId: l.id, studentId, taskId: writing.id };
    const written = await db.answer.create({ data: { ...scope, payload: { val: { 0: "Good" } } } });
    const publication = { ...scope, teacherId, taskType: "lesson_writing", model: "teacher",
      input: { source: "internal-proof" }, draft: { private: "unpublished-secret" },
      final: { 0: { text: "Good", spans: [{ start: 0, end: 4, kind: "comment", note: "Add details" }] } } };
    const saved = await db.aiReview.create({ data: { ...publication, status: "published", approvedAt: new Date() } });
    await db.aiReview.create({ data: { ...publication, status: "draft", final: { 0: { text: "draft-secret", spans: [] } } } });
    const button = (where, name) => where.getByRole("button", { name, exact: true }).first();
    const url = "/class/" + l.id + "?tab=lesson&err=0";
    await Promise.all([teacher.goto(url), student.goto(url)]);
    const old = teacher.locator("#task-" + card.id);
    await student.locator("#task-" + card.id).waitFor();
    await student
      .locator("#task-" + card.id + " input.tk-gap")
      .nth(1)
      .focus();
    await button(old, "Другие действия задания").click();
    await button(old, "Редактировать задание").click();
    const d = teacher.locator("dialog[open]:visible").last();
    await d.locator(".tedta").fill("A [right].\nB [new].\nC [stay].");
    await button(d, "Сохранить задание").click();
    await d.getByText(/Пункт 2 — очистить/).click();
    await button(d, "Сохранить новую версию").click();
    await d.waitFor({ state: "hidden" });
    const next = await db.task.findFirstOrThrow({ where: { templateId, section: "lesson", title: card.title } });
    assert.notEqual(card.id, next.id);
    for (const page of [student, teacher]) {
      const box = page.locator("#task-" + next.id);
      await box.locator(".tk-gap.ok").first().waitFor();
      assert.deepEqual(await box.locator("input.tk-gap").evaluateAll((xs) => xs.map((x) => x.value)), [
        "right",
        "",
        "stay",
      ]);
    }
    assert(
      await student
        .locator("#task-" + next.id + " input.tk-gap")
        .nth(1)
        .evaluate((el) => el === document.activeElement),
    );
    assert(!(await student.content()).includes("private-teacher-reference"));
    const stale = await student.request.post("/api/class/" + l.id + "/act", {
      data: { type: "answer", taskId: card.id, key: "val", value: { "0:1": "late" } },
    });
    assert(!stale.ok());
    assert.deepEqual((await db.answer.findUniqueOrThrow({ where: { id: draft.id } })).payload, draft.payload);
    assert.deepEqual(await db.answer.findUniqueOrThrow({ where: { id: prior.id } }), prior);
    const writingBox = teacher.locator("#task-" + writing.id);
    await button(writingBox, "Другие действия задания").click();
    await button(writingBox, "Редактировать задание").click();
    await d.locator(".ted-title").fill("New writing version");
    await button(d, "Сохранить задание").click();
    await d.getByText(/Останутся в истории — 1/).waitFor();
    await button(d, "Сохранить новую версию").click();
    await d.waitFor({ state: "hidden" });
    const fresh = await db.task.findFirstOrThrow({ where: { templateId, title: "New writing version" } });
    for (const page of [student, teacher]) {
      await page.locator("#task-" + fresh.id).waitFor();
      const history = page.locator("details").filter({ hasText: "Опубликованные пометки" }).first();
      await history.locator("summary").first().click();
      await history.getByText("How was your day?", { exact: false }).first().waitFor();
      await history.locator(".pl-error-mark").first().click();
      await history.getByText("Add details").first().waitFor();
      assert(!/draft-secret|internal-proof|unpublished-secret/.test(await page.content()));
    }
    assert.equal(await db.answer.count({ where: { taskId: fresh.id, NOT: { payload: { equals: {} } } } }), 0);
    assert.deepEqual(await db.answer.findUnique({ where: { id: written.id } }), written);
    assert.deepEqual(await db.aiReview.findUnique({ where: { id: saved.id } }), saved);
    await teacher.goto("/builder/" + templateId);
    const active = teacher.locator("article.tk").filter({ hasText: card.title }).first();
    await button(active, "Редактировать задание").click();
    await d.locator(".ted-title").fill("Revised title");
    await button(d, "Сохранить задание").click();
    await button(d, "Сохранить новую версию").click();
    await d.waitFor({ state: "hidden" });
    const latest = await db.task.findFirstOrThrow({ where: { templateId, section: "lesson", title: "Revised title" } });
    await student.locator("#task-" + latest.id).waitFor();
    assert.deepEqual(await db.answer.findUniqueOrThrow({ where: { id: prior.id } }), prior);
  } finally {
    await db.$disconnect();
  }
};
