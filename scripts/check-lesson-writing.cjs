// Run in the pinned #632 lab only. Uses its ordinary browser sessions and isolated mock provider.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher, student, lessonId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  const db = new PrismaClient();
  const { templateId, teacherId, studentId, homework } = await db.lessonInstance.findUniqueOrThrow({
    where: { id: lessonId }, include: { homework: true },
  });
  const tasks = {};
  for (const [order, type] of ["open", "essay", "image", "text", "speak"].entries()) {
    tasks[type] = await db.task.create({ data: {
      templateId, type, title: type, order, content: type === "open" ? "What happened?\nWhat next?" : "What happened?",
      options: { answer: true, ...(type === "image" ? { images: [{ src: "/api/files/sentinel" }] } : {}) },
    } });
  }
  const url = "/class/" + lessonId + "?tab=lesson#task-" + tasks.open.id;
  const endpoint = "/api/class/" + lessonId + "/writing";
  const card = (p, type) => p.locator("#task-" + tasks[type].id);
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const ai = "Проверить с ИИ";
  // The fields are server rendered. Wait for both live subscriptions before the first edit.
  const connected = page => page.locator(".cls-crumb small:not([role=status])").first().waitFor({ state: "attached", timeout: 15000 });
  await Promise.all([teacher.goto(url), student.goto(url)]);
  await Promise.all([connected(teacher), connected(student)]);
  assert.equal(await button(card(teacher, "speak"), ai).count(), 0);
  assert(await button(card(teacher, "open"), ai).isDisabled());
  const text = "I has a cat.";
  const answerScope = { revision: null, assigned: false, generation: 0 };
  const base = { answerScope, taskId: tasks.open.id, studentId, values: { 0: text, 1: "" } };
  const post = (p, data) => p.request.post(endpoint, { data: { ...base, ...data } });
  for (const type of ["open", "essay", "image", "text"]) {
    const t = card(teacher, type), s = card(student, type);
    await s.locator("textarea").first().fill(text);
    await teacher.waitForFunction(id => document.querySelector("#task-" + id + " textarea")?.value === "I has a cat.", tasks[type].id);
    assert.equal(await button(s, ai).count(), 0);
    if (type === "essay") {
      await teacher.route("**/writing", route => route.fulfill({ status: 504, json: {} }), { times: 1 });
      await button(t, ai).click();
      await t.getByText(/Проверка ИИ недоступна/).waitFor();
      await button(t, "Проверить вручную").click();
      await button(t, "Добавить пометку").waitFor();
      await button(t, "Закрыть без отправки").click();
    }
    // Keep the real mock AI request and version, then add one proposal to reject.
    if (type === "open") await teacher.route("**/writing", async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.suggestions[0].push({ kind: "grammar", start: 8, end: 11, replacement: "dog", ai: true });
      await route.fulfill({ response, json });
    }, { times: 1 });

    await button(t, ai).click();
    await button(t, "Отклонить").first().waitFor();
    assert(await button(t, "Отправить ученику").isDisabled());
    if (type !== "open") {
      if (type === "image") {
        await t.locator(".pl-correction").getByRole("button", { name: "Изменить", exact: true }).click();
        await teacher.getByLabel("Предлагаемый вариант").fill("I have got");
        await button(teacher, "Сохранить пометку").click();
        await t.getByText("I have got", { exact: true }).waitFor();
      } else await button(t, "Отклонить").click();
      await button(t, "Закрыть без отправки").click();
      continue;
    }
    assert.equal((await post(student, { type: "ai" })).status(), 403);
    assert.equal((await post(student, { type: "read" }).then(r => r.json())).fields, null);
    const draft = await post(teacher, { type: "read" }).then(r => r.json());
    await button(t, "Отклонить").last().click();
    await button(t, "Принять").click();
    await button(t, "Отправить ученику").click();
    await t.getByText("Пометки отправлены ученику.").waitFor();
    const publishedMark = parent => parent.locator('section[aria-label="Опубликованные пометки"] .pl-error-mark');
    await Promise.all([publishedMark(t).waitFor(), publishedMark(s).waitFor()]);
    assert.equal(await publishedMark(s).count(), 1);
    await button(teacher, "Вид ученика").click();
    const frame = teacher.frameLocator(".cls-preview iframe");
    const preview = frame.locator("#task-" + base.taskId);
    await publishedMark(preview).waitFor({ timeout: 12000 });
    assert.equal(await button(preview, ai).count(), 0);
    assert.equal(await button(preview, "Отправить ученику").count(), 0);
    await Promise.all([teacher.reload(), student.reload()]);
    await Promise.all([connected(teacher), connected(student)]);
    await Promise.all([publishedMark(t).waitFor(), publishedMark(s).waitFor()]);
    await button(t, "Проверить вручную").click();
    await button(t, "Отправить ученику").click();
    await t.getByText("Пометки отправлены ученику.").waitFor();
    await publishedMark(t).waitFor();
    await s.locator(".pl-error-mark").first().click();
    await s.getByText("I have", { exact: true }).first().waitFor();
    const previous = await post(student, { type: "read" }).then(r => r.json());
    assert.equal((await post(teacher, { type: "publish", fields: previous.fields, version: draft.version })).status(), 409);
    assert.equal((await post(student, { type: "publish", ...previous })).status(), 403);
    assert.equal(previous.fields[0].spans[0].replacement, "I have");
    assert.equal(previous.fields[0].spans.length, 1);
    const act = (page, data) => page.request.post("/api/class/" + lessonId + "/act", {
      data: { taskId: base.taskId, ...data },
    });
    assert.equal(await s.locator("textarea").first().isEditable(), false);
    assert.equal(await s.locator("textarea").nth(1).isEditable(), true);
    await s.locator("textarea").nth(1).fill("Next answer");
    await teacher.waitForFunction(id => document.querySelectorAll("#task-" + id + " textarea")[1]?.value === "Next answer", tasks.open.id);
    await student.reload();
    await publishedMark(s).waitFor();
    for (const page of [student, teacher]) {
      assert.equal((await act(page, { type: "answer", key: "val", value: { 0: "Forged" } })).status(), 409);
    }
    assert.equal((await act(student, { type: "retry" })).status(), 400);
    const retry = await act(teacher, { type: "retry" });
    assert.equal(retry.status(), 200);
    const { retryResult } = await retry.json();
    assert.deepEqual(retryResult.rounds[0].p.val, { 0: text, 1: "Next answer" });
    assert.equal((await act(student, { type: "answer", key: "val", value: base.values })).status(), 409);
    const testRound = "pass:" + retryResult.testPass;
    assert.equal((await act(student, { type: "answer", key: "val", value: base.values, testRound })).status(), 200);
    assert.equal((await post(student, { type: "read" }).then(r => r.json())).fields, null);
    await student.reload();
    await connected(student);
    await s.locator("textarea").first().fill("We have a cat.");
    await teacher.waitForFunction(id => document.querySelector("#task-" + id + " textarea")?.value === "We have a cat.", tasks.open.id);
    assert.equal((await post(teacher, { type: "publish", ...previous })).status(), 409);
    assert.equal(await s.locator(".pl-error-mark").count(), 0);
  }
  assert.deepEqual(await db.homework.findUnique({ where: { lessonInstanceId: lessonId } }), homework);
  // A continued lesson can show the prior text but must not inherit its publication.
  const continued = await db.lessonInstance.create({ data: {
    teacherId, templateId, studentId, startedAt: new Date(), startsAt: new Date(Date.now() - 3600000), noBill: true,
  } });
  const lessonUrl = "/class/" + continued.id + "?tab=lesson#task-" + base.taskId;
  const request = (page, data) => page.request.post("/api/class/" + continued.id + "/writing", {
    data: { ...base, values: { 0: "We have a cat.", 1: "" }, ...data },
  });
  await teacher.goto(lessonUrl);
  await button(card(teacher, "open"), ai).click();
  await card(teacher, "open").getByText(/Новых замечаний нет/).waitFor();
  const carried = await request(teacher, { type: "read" }).then(r => r.json());
  assert.equal(carried.fields, null);
  const assignment = await db.homework.create({ data: {
    lessonInstanceId: continued.id, extraTaskIds: [base.taskId], manual: true,
  } });
  const assigned = { ...answerScope, assigned: true };
  // The still-open panel and a fresh request must both refuse to check the old text.
  await button(card(teacher, "open"), "Отправить ученику").click();
  await card(teacher, "open").getByText(/Ответ или пометки изменились/).waitFor();
  assert.equal((await request(teacher, { type: "ai", answerScope: assigned })).status(), 409);
  assert.equal((await request(student, { type: "read", answerScope: assigned })).status(), 409);
  const key = { taskId: base.taskId, lessonInstanceId: continued.id, studentId };
  const priorReview = { payload: { val: { 0: "We have a cat." } },
    status: "REVIEWED", attempts: 1, teacherReview: { ok: true, comment: "Prior review" }, shownToStudent: true,
  };
  const current = await db.answer.upsert({ where: { lessonInstanceId_taskId_studentId: key },
    create: { ...key, ...priorReview }, update: priorReview });
  const fields = { 0: { text: "We have a cat.", spans: [] }, 1: { text: "", spans: [] } };
  const publish = { type: "publish", answerScope: assigned, fields };
  assert.equal((await request(teacher, { ...publish, version: carried.version })).status(), 409);
  const fresh = await request(teacher, { type: "read", answerScope: assigned }).then(r => r.json());
  assert.equal((await request(teacher, { ...publish, version: fresh.version })).status(), 200);
  assert.deepEqual((await request(student, { type: "read", answerScope: assigned }).then(r => r.json())).fields, fields);
  const publication = await db.aiReview.findFirstOrThrow({ where: { lessonInstanceId: continued.id, taskType: "lesson_writing" } });
  const legacy = await teacher.request.post("/api/class/" + continued.id + "/act", {
    data: { type: "review", taskId: base.taskId, aiReviewId: publication.id, ok: false },
  });
  assert.equal(legacy.status(), 400);
  assert.equal((await legacy.json()).error, "review");
  assert.deepEqual(await db.aiReview.findUnique({ where: { id: publication.id } }), publication);
  assert.deepEqual(await db.homework.findUnique({ where: { id: assignment.id } }), assignment);
  const saved = await db.answer.findUniqueOrThrow({ where: { id: current.id } });
  for (const key of ["payload", "status", "attempts", "teacherReview", "shownToStudent"]) assert.deepEqual(saved[key], current[key]);
  await db.lessonInstance.update({ where: { id: continued.id }, data: { live: { hidden: [base.taskId] } } });
  assert.equal((await request(student, { type: "read", answerScope: assigned })).status(), 404);
  const second = await db.student.create({ data: { teacherId, name: "Second", billRule: "manual", price: 0, status: "ACTIVE" } });
  assert.equal((await post(teacher, { type: "ai", studentId: second.id })).status(), 404);
  const group = { teacherId, templateId, slotId: "test-writing", startedAt: new Date(), startsAt: new Date(), noBill: true };
  const firstLesson = await db.lessonInstance.create({ data: { ...group, studentId } });
  const secondLesson = await db.lessonInstance.create({ data: { ...group, studentId: second.id } });
  await db.answer.create({ data: { lessonInstanceId: secondLesson.id, studentId: second.id, taskId: base.taskId, payload: { val: base.values } } });
  const secondUrl = "/class/" + secondLesson.id + "?tab=lesson#task-" + tasks.open.id;
  await teacher.goto(secondUrl);
  await button(card(teacher, "open"), ai).click();
  await button(card(teacher, "open"), "Принять").waitFor();
  const other = await student.request.post("/api/class/" + firstLesson.id + "/writing", {
    data: { ...base, studentId: second.id, type: "read" },
  });
  assert.equal(other.status(), 404);
  await teacher.goto("/class/" + secondLesson.id + "?preview=student&tab=lesson");
  assert.equal(await button(teacher, ai).count(), 0);
  assert.equal(await button(teacher, "Пометки учителя").count(), 0);
  await db.$disconnect();
};
