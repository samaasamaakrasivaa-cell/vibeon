const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher, student, lessonId, taskId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  const db = new PrismaClient();
  const { studentId, teacherId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  const prompt =
    "From: Emma\nHow are you? Where are you? What do you like?\nAsk three questions about the school. Write 100–140 words.";
  const text =
    "Dear Emma,\nThanks for writing. I am fine. I am at home. I like music." +
    " We study English and enjoy music every morning.".repeat(9) +
    "\nIs it big? How many students are there? Where is it?\nWrite soon!\nBest wishes,\nAlex";
  const images = [0, 1].map((i) => ({
    src: "/api/files/2026/12/" + String(i).repeat(24) + ".png",
    caption: i ? prompt : prompt.replace("Emma", "Amy"),
  }));
  for (const { src } of images)
    await db.upload.create({
      data: { path: src.slice(11), ownerId: teacherId, name: "test.png", mime: "image/png", size: 200 },
    });
  await db.task.update({ where: { id: taskId }, data: { type: "image", options: { answer: true, images } } });
  await db.homework.update({ where: { lessonInstanceId: lessonId }, data: { taskIds: [taskId] } });
  const payload = { val: { 0: text, 1: text } };
  const answer = await db.answer.upsert({
    where: { lessonInstanceId_taskId_studentId: { lessonInstanceId: lessonId, taskId, studentId } },
    create: { lessonInstanceId: lessonId, taskId, studentId, payload, status: "SUBMITTED" },
    update: { payload, status: "SUBMITTED" },
  });
  const base = "/api/homework/" + lessonId + "/";
  for (const slot of ["0", "1"]) {
    const linked = "ege:lesson:" + JSON.stringify([{ taskId, slide: Number(slot) }]);
    for (const route of ["ege-condition", "speaking4", "ege37"]) {
      const path = base + route + "?" + (route === "ege37" ? "taskId" : "task") + "=" + taskId + "&slot=" + slot;
      const response = await teacher.request.get(path);
      assert.equal(response.status(), 200);
      assert.equal((await response.json()).linked, linked);
      const learner = await student.request.get(path);
      if (route === "ege37") assert.deepEqual(await learner.json(), {});
      else assert.equal(learner.status(), 403);
    }
  }
  const url = "/homework/" + lessonId;
  await teacher.goto(url + "?edit=" + taskId);
  const click = (name) => teacher.getByRole("button", { name, exact: true }).last().click({ timeout: 12000 });
  await click("ЕГЭ 37 · Личное письмо");
  await click("Подтвердить полный ответ и сохранить пометки приватно");
  await teacher.getByLabel("Имя адресата").waitFor({ timeout: 15000 });
  assert.equal(await teacher.getByLabel("Имя адресата").inputValue(), "Emma");
  await click("Ввести вручную");
  await teacher.getByLabel("Полное условие").fill(prompt);
  const assessed = teacher.waitForResponse((r) => r.url().endsWith("/ege37") && r.request().method() === "POST");
  await click("Подтвердить условие и проверить ЕГЭ 37");
  assert.equal((await assessed).status(), 200);

  await teacher.getByText("ЕГЭ 37 · 6 из 6").waitFor({ timeout: 12000 });
  const path = base + "ege37?taskId=" + taskId + "&slot=1";
  assert.deepEqual(await (await student.request.get(path)).json(), {});
  assert.equal((await student.request.post(base + "ege37", { data: {} })).status(), 403);
  const saved = teacher.waitForResponse((r) => r.url().endsWith("/ege37") && r.request().method() === "POST");
  await click("Сохранить разбор");
  assert.equal((await saved).status(), 200);
  teacher.on("dialog", (dialog) => dialog.accept());
  await teacher.getByLabel(/Дескриптор К3/).selectOption("basic");
  await click("Опубликовать ЕГЭ 37");
  await teacher.getByText("Опубликовано ученику.").waitFor({ timeout: 12000 });
  await student.goto(url + "?task=" + taskId);
  await student.getByText("ЕГЭ 37 · 6 из 6").waitFor({ timeout: 12000 });
  assert.deepEqual((await db.answer.findUniqueOrThrow({ where: { id: answer.id } })).payload, payload);
  assert.deepEqual(await (await student.request.get(path.replace("slot=1", "slot=0"))).json(), {});
  await teacher.goto(url + "?edit=" + taskId);
  await click("Проверить работу по критериям");
  const opened = (name) =>
    teacher.waitForResponse(
      (r) =>
        r.url().endsWith("/" + name) &&
        r.request().method() === "POST" &&
        r.request().postDataJSON().action === "read",
      { timeout: 13000 },
    );
  const writing = opened("ege-condition");
  await click("ЕГЭ · Writing №38");
  await click("Оценить с помощью ИИ");
  const a = await writing;
  assert.equal(a.status(), 200);
  assert.equal((await a.json()).originalImages[0], images[1].src);
  const speaking = opened("speaking4");
  await click("ЕГЭ · Speaking №4");
  const b = await speaking;
  assert.equal(b.status(), 200);
  assert.equal((await b.json()).originalImages[0], images[1].src);

  const options = [
    "Opening hours — 42%",
    "Study spaces — 28%",
    "Fiction collection — 15%",
    "Music collection — 9%",
    "Games — 6%",
  ];
  const opening = [
    "38.1 Imagine that you are doing a project on local libraries in Testland.",
    "You found data from a survey conducted among Testland students.",
    "The survey question: What should local libraries prioritise?",
    "Choose one option.",
  ];
  const plan = [
    "Write 200-250 words. Use the following plan:",
    "- make an opening statement on the subject of the project;",
    "- select and report two or three facts;",
    "- make comparisons and give comments;",
    "- outline a possible problem and suggest a solution;",
    "- conclude with your opinion and reasons.",
  ];
  const condition = { variant: "38.1", text: [...opening, ...plan].join("\n"), data: options.join("\n") };

  const speech = {
    topic: "Outdoor activities",
    situation: "Leave a voice message to your friend.",
    plan: "describe the photos\nmention advantages\nmention disadvantages\nexpress your opinion",
    question: "Which do you prefer and why?",
    photos: [
      { who: "a cyclist", action: "riding a bike", place: "park", details: "" },
      { who: "a runner", action: "running", place: "trail", details: "" },
    ],
  };
  for (const route of ["speaking4", "ege-condition"]) {
    for (const slot of ["0", "1"]) {
      const url = base + route;
      const sourceId = "ege:lesson:" + JSON.stringify([{ taskId, slide: Number(slot) }]);
      const data = { taskId, slot, sourceId };
      const read = await teacher.request.post(url, { data: { ...data, action: "read" } });
      assert.equal(read.status(), 200);
      const { sourceRevision, originalImages } = await read.json();
      assert.deepEqual(originalImages, [images[Number(slot)].src]);
      const confirmed = await teacher.request.post(url, {
        data: {
          ...data,
          action: "confirm",
          sourceRevision,
          condition: route === "speaking4" ? speech : condition,
        },
      });
      assert.equal(confirmed.status(), 200);
    }
    for (const slot of ["0", "1"]) {
      const result = await (await teacher.request.get(base + route + "?task=" + taskId + "&slot=" + slot)).json();
      assert.equal(result.confirmed.sourceId, "ege:lesson:" + JSON.stringify([{ taskId, slide: Number(slot) }]));
      assert(!result.linked);
    }
  }

  await db.answer.update({ where: { id: answer.id }, data: { attempts: { increment: 1 } } });
  assert.deepEqual(await (await student.request.get(path)).json(), {});
  await db.$disconnect();
};
