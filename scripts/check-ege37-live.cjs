// Trusted synthetic lab fixture. Use only in the pinned mock environment.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const app = require("node:module").createRequire("/app/package.json");
const { PrismaClient } = app("@prisma/client");
module.exports = async ({ teacher, student, lessonId, taskId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  const db = new PrismaClient();
  const { teacherId, studentId, templateId } = await db.lessonInstance.findUniqueOrThrow({
    where: { id: lessonId },
  });
  const prompt = (focus) =>
    "From: Mia\nHow are you? Where do you live? What do you like doing at weekends?\nI am organising a " +
    focus +
    ".\nAsk three questions about the " +
    focus +
    ". Write 100–140 words.";
  const a = prompt("volunteer group"),
    b = prompt("school concert");
  const text =
    "Dear Mia,\nThanks for writing. I am fine. I live in a small town. I love cycling at weekends because my friends and I can explore nearby places. We sometimes take a picnic and spend the day by the river. My brother usually brings his camera and takes photos of all the birds we see along the way. Recently we found a new path across a beautiful meadow. I has a new bike for the summer.\nWho will perform at the concert? Where will the concert take place? How much will tickets cost?\nHope to hear from you soon!\nBest wishes,\nAlex";
  const images = [];
  fs.mkdirSync(process.env.UPLOAD_DIR + "/2026/12", { recursive: true });
  for (const [i, caption] of [a, b].entries()) {
    const path = "2026/12/" + String(i).repeat(24) + ".png";
    const bytes = await app("sharp")({
      create: { width: 220, height: 140, channels: 3, background: i ? "blue" : "red" },
    })
      .png()
      .toBuffer();
    fs.writeFileSync(process.env.UPLOAD_DIR + "/" + path, bytes, { flag: "wx" });
    await db.upload.create({
      data: { path, ownerId: teacherId, name: "slot.png", mime: "image/png", size: bytes.length },
    });
    images.push({ src: "/api/files/" + path, caption });
  }
  const options = { layout: "carousel", answer: true, images };
  await db.task.update({ where: { id: taskId }, data: { type: "image", options } });
  await db.homework.update({ where: { lessonInstanceId: lessonId }, data: { taskIds: [taskId] } });
  const payload = { hwDraft: true, val: { 0: "", 1: text } };
  const answer = await db.answer.create({
    data: { lessonInstanceId: lessonId, taskId, studentId, payload, status: "DRAFT" },
  });
  const base = "/api/homework/" + lessonId + "/";
  const query = base + "ege37?taskId=" + taskId + "&slot=1";
  const read = async (page) => {
    const r = await page.request.get(query);
    assert.equal(r.status(), 200);
    return r.json();
  };
  const sourceId = "ege:lesson:" + JSON.stringify([{ taskId, slide: 1 }]);
  const edit = "/homework/" + lessonId + "?edit=" + taskId;
  const click = (name) => teacher.getByRole("button", { name, exact: true }).last().click({ timeout: 12000 });
  const act = async (name, action) => {
    const waiting = teacher.waitForResponse(
      (r) =>
        r.url().endsWith("/ege37") &&
        r.request().method() === "POST" &&
        r.request().postDataJSON().action === action,
      { timeout: 15000 },
    );
    await click(name);
    const r = await waiting;
    assert.equal(r.status(), 200);
    return r.json();
  };
  teacher.on("dialog", (dialog) => dialog.accept());
  await teacher.goto("/class/" + lessonId + "?tab=homework&err=0#task-" + taskId);

  await teacher.getByRole("link", { name: "Открыть проверку по критериям" }).click({ timeout: 15000 });
  await click("Проверить ошибки с ИИ");
  await click("Принять");
  await click("ЕГЭ 37 · Личное письмо");
  const confirm = "Подтвердить полный ответ и сохранить пометки приватно";
  const assess = "Подтвердить условие и проверить ЕГЭ 37";
  const accepted = await act(confirm, "language");
  assert.equal(accepted.draft.language.field.spans.length, 1);
  assert.deepEqual(accepted.draft.language.decisions, [true]);
  await teacher.getByLabel("Точная тема А4").waitFor({ timeout: 15000 });
  await act(assess, "assess");
  await teacher.getByLabel(/Дескриптор К3/).selectOption("basic");
  const publish = teacher.getByRole("button", { name: "Опубликовать ЕГЭ 37" });
  const old = await act("Сохранить разбор", "save");
  const reopen = async () => {
    await click("ЕГЭ 37 · Личное письмо");
    await publish.waitFor({ timeout: 10000 });
    assert(await publish.isEnabled());
    assert.equal(await teacher.getByText(/Пометки изменились. Возьмите/).count(), 0);
  };
  await teacher.reload();
  await reopen();
  await teacher.getByText("Принято", { exact: true }).first().waitFor({ timeout: 5000 });
  await teacher.goto(edit);
  await reopen();
  assert.deepEqual((await read(teacher)).draft, old.draft);
  // An explicit fresh check with a still undecided AI note is a real conflict.
  await teacher.goto(edit);
  await click("Проверить ошибки с ИИ");
  await teacher.getByRole("button", { name: "Принять", exact: true }).first().waitFor({ timeout: 10000 });
  await click("ЕГЭ 37 · Личное письмо");
  await teacher.getByText(/Пометки изменились. Возьмите/).waitFor({ timeout: 5000 });
  assert.equal(await publish.count(), 0);
  await click("Восстановить сохранённые пометки ЕГЭ 37");
  await publish.waitFor({ timeout: 5000 });
  assert(await publish.isEnabled());
  await click("Отклонить");
  await teacher.getByText(/Пометки изменились. Возьмите/).waitFor({ timeout: 5000 });
  assert.equal(await publish.count(), 0);
  const post = async (language) =>
    teacher.request.post(base + "ege37", {
      data: {
        taskId,
        slot: "1",
        attempt: (await read(teacher)).attempt,
        previous: old.previous,
        action: "publish",
        confirmed: true,
        language,
        facts: { ...old.draft.facts, descriptor: "basic" },
      },
    });
  const changed = { ...old.draft.language, field: { text, spans: [] }, decisions: [], groups: [] };
  assert.equal((await post(changed)).status(), 409);
  assert.deepEqual(await read(student), {});
  await click("Взять текущие пометки редактора");
  const current = await act(confirm, "language");
  assert.deepEqual(current.draft.language.field.spans, []);
  assert.equal((await post(old.draft.language)).status(), 409);
  await act(assess, "assess");
  await teacher.getByLabel(/Дескриптор К3/).selectOption("basic");
  await act("Сохранить разбор", "save");
  await teacher.reload();
  await reopen();
  assert.equal(await teacher.getByRole("button", { name: "Отклонить", exact: true }).count(), 0);
  const homework = await student.context().newPage();
  const classroom = "/class/" + lessonId + "?tab=homework&err=0#task-" + taskId;
  const check = (page, url) =>
    Promise.all([
      page.waitForResponse(
        (r) => r.url().includes("/ege37?") && r.url().includes("view=published") && r.status() === 200,
        { timeout: 16000 },
      ),
      page.goto(url),
    ]);
  await check(student, classroom);
  await check(homework, "/homework/" + lessonId + "?task=" + taskId);
  const preview = await teacher.context().newPage();
  await check(preview, classroom.replace("?tab", "?preview=student&tab"));
  const publishedView = async () => (await teacher.request.get(query + "&view=published")).json();
  assert.deepEqual(await publishedView(), {});
  const tabs = [student, homework, preview];
  for (const page of tabs) assert.equal(await page.getByText("ЕГЭ 37 · 6 из 6").count(), 0);
  await act("Опубликовать ЕГЭ 37", "publish");
  await Promise.all(
    tabs.map((page) => page.getByText("ЕГЭ 37 · 6 из 6").first().waitFor({ timeout: 12000 })),
  );
  const visible = await read(student);
  assert.deepEqual(visible.report.field.spans, []);
  assert.deepEqual(await publishedView(), visible);
  await act(assess, "assess");
  assert.deepEqual(await read(student), visible);
  assert.deepEqual(await publishedView(), visible);
  // A privately edited correction survives a new visit but cannot replace the published report.
  await teacher.goto(edit);
  await click("Проверить ошибки с ИИ");
  await click("Изменить");
  await teacher.getByLabel("Предлагаемый вариант").fill("I have got");
  await click("Сохранить пометку");
  await click("ЕГЭ 37 · Личное письмо");
  await click("Взять текущие пометки редактора");
  const revised = await act(confirm, "language");
  assert.equal(revised.draft.language.field.spans[0].replacement, "I have got");
  await teacher.reload();
  await click("ЕГЭ 37 · Личное письмо");
  await teacher
    .getByRole("list", { name: "Пометки к ответу" })
    .getByText(/I have got/)
    .first()
    .waitFor({ timeout: 10000 });
  assert.deepEqual((await read(teacher)).draft.language, revised.draft.language);
  assert.deepEqual(await read(student), visible);
  assert.deepEqual(await publishedView(), visible);
  const latest = await db.answer.findUniqueOrThrow({ where: { id: answer.id } });
  assert.equal(latest.status, "DRAFT");
  assert.deepEqual(latest.payload, payload);
  await homework.close();
  await preview.close();
  await db.$disconnect();
};
