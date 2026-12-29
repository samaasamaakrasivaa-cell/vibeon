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
  const payload = { val: { 0: "A separate response.", 1: text } };
  const answer = await db.answer.create({
    data: { lessonInstanceId: lessonId, taskId, studentId, payload, status: "SUBMITTED" },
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
  const shown = teacher.locator("#task-" + taskId + " img.tk-img").first();
  await shown.waitFor({ state: "visible", timeout: 12000 });
  assert.equal(await shown.getAttribute("src"), images[0].src);
  const before = await read(teacher);
  assert.equal(before.linked, sourceId);
  await teacher.goto(edit);
  await click("Проверить ошибки с ИИ");
  await click("Отклонить");
  await click("ЕГЭ 37 · Личное письмо");
  const auto = teacher.waitForResponse(
    (r) => r.url().endsWith("/ege-condition") && r.request().method() === "POST",
    { timeout: 15000 },
  );
  const language = await act("Подтвердить полный ответ и сохранить пометки приватно", "language");
  assert.deepEqual(language.draft.language.field.spans, []);
  const first = await (await auto).json();
  assert.deepEqual(first.originalImages, [images[1].src]);
  assert.equal(await teacher.getByLabel("Точная тема А4").inputValue(), "the school concert");
  // Simulate the two rows left by cardRevision for an already submitted assignment.
  await db.task.create({
    data: {
      templateId,
      title: "Reordered",
      type: "image",
      section: "homework",
      options: { ...options, images: [...images].reverse() },
    },
  });
  await db.task.update({ where: { id: taskId }, data: { section: "archived:homework" } });
  await teacher.reload();
  await click("ЕГЭ 37 · Личное письмо");
  await teacher.getByLabel("Точная тема А4").waitFor({ timeout: 15000 });
  assert.equal(await teacher.getByLabel("Точная тема А4").inputValue(), "the school concert");
  const original = await act("Подтвердить условие и проверить ЕГЭ 37", "assess");
  assert.equal(original.draft.prompt.sourceRevision, first.sourceRevision);
  assert.equal(original.draft.prompt.sourceId, sourceId);
  assert.equal(original.draft.facts.questions.length, 3);
  assert.equal((await read(teacher)).attempt, before.attempt);
  assert.deepEqual(await read(student), {});
  await teacher.getByLabel(/Дескриптор К3/).selectOption("basic");
  await act("Опубликовать ЕГЭ 37", "publish");
  const previous = await read(student);
  assert.equal(previous.report.score.total, 6);
  await click("Ввести вручную");
  await teacher.getByLabel("Полное условие").fill(a);
  const newDraft = await act("Подтвердить условие и проверить ЕГЭ 37", "assess");
  assert.equal(newDraft.draft.prompt.focus, "the volunteer group");
  assert.notEqual(newDraft.draft.prompt.sourceRevision, first.sourceRevision);
  assert.deepEqual(newDraft.draft.language.field.spans, []);
  // Mock emits mechanical proposals. The teacher rejects the three off-topic questions.
  for (let i = 0; i < 3; i++)
    await teacher.locator('section[aria-label="ЕГЭ 37"] input[type=checkbox]').nth(i).uncheck();
  await teacher.getByText("ЕГЭ 37 · 5 из 6").waitFor({ timeout: 10000 });
  await act("Сохранить разбор", "save");
  assert.deepEqual(await read(student), previous);
  assert.deepEqual((await db.answer.findUniqueOrThrow({ where: { id: answer.id } })).payload, payload);
  const plain = await db.task.create({
    data: { templateId, title: "Unpaired", type: "essay", section: "homework", content: "Write a letter." },
  });
  await db.homework.update({ where: { lessonInstanceId: lessonId }, data: { taskIds: [taskId, plain.id] } });
  await db.answer.create({
    data: { lessonInstanceId: lessonId, taskId: plain.id, studentId, payload: { text }, status: "SUBMITTED" },
  });
  const get = await teacher.request.get(base + "ege37?taskId=" + plain.id + "&slot=text");
  assert.equal(get.status(), 200);
  const current = await get.json();
  assert(!current.linked);
  const post = async (data) =>
    teacher.request.post(base + "ege37", {
      data: { taskId: plain.id, slot: "text", attempt: current.attempt, confirmed: true, ...data },
    });
  const saved = await post({ action: "language", previous: null, language: language.draft.language });
  assert.equal(saved.status(), 200);
  assert.equal((await post({ action: "assess", previous: (await saved.json()).previous })).status(), 409);
  assert.equal(await db.aiReview.count({ where: { taskId: plain.id, status: "published" } }), 0);
  await db.$disconnect();
};
