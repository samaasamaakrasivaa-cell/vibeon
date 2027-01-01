const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher, student, lessonId, taskId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  const db = new PrismaClient();
  const { studentId, teacherId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  const prompt =
    "From: Maya\nWhat do you sew and how often? Who helps you and how old are they? Where do you sew and why?\nI made a costume for the parade. Ask three questions about the costume. Write 100–140 words.";
  const text = `Dear Maya,

Thanks for your email.

You asked me about sewing. I make bags out of old curtains. My sister often helps me with the handles. I work in the kitchen because the table is large enough to spread the fabric out and there is plenty of light by the window. Last winter we made matching bags for our neighbours and filled them with homemade biscuits. They loved the surprise and asked us to make another pair for their grandchildren. We spent a lovely afternoon choosing ribbons and buttons together. One boy picked a bright yellow button shaped like a sunflower, while his brother insisted on a green ribbon to match his new woollen winter coat.

You mentioned the costume you made for the parade. How long did it take to make? Which materials did you use? What colour was it originally?

I must go now because the bell has just rung. Write back soon.

Best wishes,
Kim`;
  await db.task.update({ where: { id: taskId }, data: { type: "essay", content: prompt, options: {} } });
  await db.homework.update({ where: { lessonInstanceId: lessonId }, data: { taskIds: [taskId] } });
  const payload = { text };
  const answer = await db.answer.upsert({
    where: { lessonInstanceId_taskId_studentId: { lessonInstanceId: lessonId, taskId, studentId } },
    create: { lessonInstanceId: lessonId, taskId, studentId, payload, status: "SUBMITTED" },
    update: { payload, status: "SUBMITTED" },
  });
  const base = "/api/homework/" + lessonId + "/";
  const url = "/homework/" + lessonId;
  await teacher.goto(url + "?edit=" + taskId);
  const click = (name) => teacher.getByRole("button", { name, exact: true }).last().click({ timeout: 12000 });
  await click("ЕГЭ 37 · Личное письмо");
  await click("Подтвердить полный ответ и сохранить пометки приватно");
  await teacher.getByLabel("Имя адресата").waitFor({ timeout: 15000 });
  assert.equal(await teacher.getByLabel("Имя адресата").inputValue(), "Maya");

  const publish = teacher.getByRole("button", { name: "Опубликовать ЕГЭ 37" });
  const inspect = teacher.getByRole("button", { name: "Подтвердить условие и проверить ЕГЭ 37" });
  assert(await inspect.isDisabled());
  await teacher.getByLabel(/Сверены три смысловых/).check();
  assert(await inspect.isEnabled());
  const assessed = teacher.waitForResponse(
    (r) => r.url().endsWith("/ege37") && r.request().method() === "POST",
  );
  await click("Подтвердить условие и проверить ЕГЭ 37");
  assert.equal((await assessed).status(), 200);
  await teacher.reload();
  await click("ЕГЭ 37 · Личное письмо");
  await teacher.getByText("ЕГЭ 37 · 6 из 6").waitFor({ timeout: 12000 });
  const path = base + "ege37?taskId=" + taskId + "&slot=text";
  assert.deepEqual(await (await student.request.get(path)).json(), {});
  assert.equal((await student.request.post(base + "ege37", { data: {} })).status(), 403);
  assert(await publish.isDisabled());
  const latest = await (await teacher.request.get(path)).json();
  const facts = latest.draft.facts;
  facts.descriptor = "basic";
  facts.aspects[0].sign = facts.aspects[1].sign = "±";
  facts.components = ["Thanks", "", "Dear Maya", "", ""].map((quote) => ({ met: !!quote, quote }));
  const send = () =>
    teacher.request.post(base + "ege37", {
      data: {
        action: "publish",
        language: latest.draft.language,
        attempt: latest.attempt,
        previous: latest.previous,
        slot: "text",
        taskId,
        confirmed: true,
        facts,
      },
    });
  assert.equal((await send()).status(), 422);
  const question = { quote: "What colour was", intent: "colour", accepted: true, why: "synthetic", fix: "" };
  facts.questions.push(question);
  assert.equal((await send()).status(), 422);
  assert.deepEqual(await (await student.request.get(path)).json(), {});
  question.quote = "What colour was it originally?";
  question.accepted = false;
  question.why = "Вопрос заканчивается за пределами допуска.";
  assert.equal((await send()).status(), 200);
  const report = (await (await student.request.get(path)).json()).report;
  assert.equal(report.score.total, 0);
  assert.equal(report.score.count, 2);
  assert.equal(report.score.evidenceQ[2].quote, question.quote);
  await student.goto(url + "?task=" + taskId);
  await student.getByText("ЕГЭ 37 · 0 из 6").waitFor({ timeout: 12000 });
  await db.$disconnect();
};
