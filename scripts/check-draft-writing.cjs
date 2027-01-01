// Ordinary authenticated browsers in the isolated #632 lab only.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher, student, lessonId, taskId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  const db = new PrismaClient();
  const { studentId, templateId, teacherId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  const images = [{ src: "/api/files/sentinel" }, { src: "/api/files/sentinel" }];
  await db.task.update({ where: { id: taskId }, data: { type: "image", title: "Practice 2", options: { answer: true, images } } });
  const essay = await db.task.create({ data: { templateId, section: "homework", type: "essay", title: "Letter", content: "Write a letter.", order: 2 } });
  const hw = await db.homework.update({ where: { lessonInstanceId: lessonId }, data: { taskIds: [taskId, essay.id] } });
  const url = "/class/" + lessonId + "?tab=homework&err=0#task-" + taskId;
  const endpoint = "/api/class/" + lessonId + "/writing";
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const card = (page, id = taskId) => page.locator("#task-" + id);
  const text = "I has a cat." + " word".repeat(135);
  const ai = "Проверить с ИИ";
  const base = { homework: true, studentId, taskId, values: { 0: text, 1: "" },
    answerScope: { revision: null, generation: 0, assigned: true } };
  const post = (p, data) => p.request.post(endpoint, { data: { ...base, ...data } });
  const answer = (id = taskId) => db.answer.findUniqueOrThrow({ where: {
    lessonInstanceId_taskId_studentId: { lessonInstanceId: lessonId, studentId, taskId: id } } });
  // The fields are server rendered. Wait for both live subscriptions before the first edit.
  const connected = page => page.locator(".cls-crumb small:not([role=status])").first().waitFor({ state: "attached", timeout: 15000 });
  await Promise.all([teacher.goto(url), student.goto(url)]);
  await Promise.all([connected(teacher), connected(student)]);
  const t = card(teacher), s = card(student);
  await t.getByText(/Упражнение ещё не заполнено/).waitFor();
  assert.equal(await button(t, ai).count(), 0);
  await s.locator("textarea").first().fill(text);
  await button(t, ai).waitFor();
  await t.getByText(/139 слов/).waitFor();
  assert.equal(await t.getByText(/ещё не заполнено/).count(), 0);
  assert.equal(await button(s, ai).count(), 0);
  assert(await s.locator("[data-hw-submit]").isDisabled());
  // Keep the real mock AI request and version, then add one proposal to reject.
  await teacher.route("**/writing", async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.suggestions[0].push({ kind: "grammar", start: 8, end: 11, replacement: "dog", ai: true });
    await route.fulfill({ response, json });
  }, { times: 1 });

  await button(t, ai).click();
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
  const published = await post(student, { type: "read" }).then(r => r.json());
  assert.equal(published.fields[0].spans[0].replacement, "I have");
  assert.equal(published.fields[0].spans.length, 1);
  assert.equal((await post(student, { type: "publish", ...published })).status(), 403);
  assert.equal((await post(teacher, { type: "read", homework: false })).status(), 404);
  const other = await db.student.create({ data: { teacherId, name: "Other", billRule: "manual", price: 0, status: "ACTIVE" } });
  assert.equal((await post(teacher, { type: "read", studentId: other.id })).status(), 404);
  const before = await answer();
  assert.equal(before.status, "DRAFT");
  assert.equal(before.payload.hwDraft, true);
  assert.equal(before.teacherReview, null);
  assert.deepEqual(await db.homework.findUnique({ where: { id: hw.id } }), hw);
  const values = { 0: "We have a cat.", 1: "" };
  assert.equal(await s.locator("textarea").first().isEditable(), false);
  const stale = await student.request.post("/api/class/" + lessonId + "/act", {
    data: { type: "answer", taskId, key: "val", value: values, generation: 0, homework: true },
  });
  assert.equal(stale.status(), 409);
  assert.equal((await post(student, { type: "read", values })).status(), 409);
  assert.deepEqual((await answer()).payload, before.payload);
  assert.equal(await db.aiReview.count({ where: { lessonInstanceId: lessonId, taskId, taskType: "lesson_writing" } }), 1);
  const letter = Array(139).fill("word").join(" ");
  await card(student, essay.id).locator("textarea").first().fill(letter);
  await button(card(teacher, essay.id), "Проверить вручную").click();
  await button(card(teacher, essay.id), "Добавить пометку").waitFor();
  assert.equal((await answer(essay.id)).payload.hwDraft, true);
  await card(teacher, essay.id).getByRole("link", { name: "Открыть проверку по критериям" }).waitFor();
  const review = "/api/homework/" + lessonId;
  const change = async data => {
    const { version, answerKey } = await teacher.request.get(review).then(r => r.json());
    return (await teacher.request.post(review, { data: { ...data, version, answerKey } })).status();
  };
  assert.equal(await change({ type: "accept", feedback: {} }), 422);
  assert.equal(await change({ type: "comment", taskId: essay.id, comment: "Check the opening." }), 200);
  assert.equal((await answer(essay.id)).payload.hwDraft, true);
  assert.equal((await student.request.get(review).then(r => r.json())).tasks.find(x => x.id === essay.id).comment, "Check the opening.");
  await card(student, essay.id).locator("[data-hw-submit]").click();
  await card(student, essay.id).locator("[data-hw-submit]").waitFor({ state: "detached" });
  await teacher.reload();
  await card(teacher, essay.id).getByRole("link", { name: "Проверить", exact: true }).waitFor();
  assert.equal((await post(teacher, { type: "read", taskId: essay.id, values: { text: letter } })).status(), 409);
  assert.equal(await change({ type: "accept", feedback: {} }), 200);
  const approved = await answer(essay.id);
  assert.equal(approved.status, "REVIEWED");
  assert.equal(approved.payload.text, letter);
  assert.equal((await post(teacher, { type: "read", taskId: essay.id, values: { text: letter } })).status(), 409);
  assert.deepEqual((await answer(essay.id)).teacherReview, approved.teacherReview);
  await db.task.update({ where: { id: taskId }, data: { section: "archived:homework" } });
  assert.equal((await post(teacher, { type: "read", values })).status(), 404);
  assert.equal((await answer()).payload.hwDraft, true);
  await db.$disconnect();
};
