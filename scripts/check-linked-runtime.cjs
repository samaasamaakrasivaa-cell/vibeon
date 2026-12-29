const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher, student, lessonId, taskId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  assert.notEqual(process.env.EGE_LINKED_SOURCE, "1");
  const db = new PrismaClient();
  const { studentId, teacherId, templateId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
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
  const payload = { hwDraft: true, val: { 0: "", 1: text } };
  const answer = await db.answer.upsert({
    where: { lessonInstanceId_taskId_studentId: { lessonInstanceId: lessonId, taskId, studentId } },
    create: { lessonInstanceId: lessonId, taskId, studentId, payload, status: "DRAFT" },
    update: { payload, status: "DRAFT" },
  });

  // #632 forbids OWNER_EMAIL. Exercise ordinary role denial, then inject only
  // the synthetic policy row, never admin credentials or a fake owner login.
  for (const page of [teacher,student]) {
    const reply = await page.request.get("/admin/linked-source");
    assert.equal(reply.status(),404);
  }
  const address = "/class/" + lessonId + "?tab=homework&err=0#task-" + taskId;
  const key = "platform:linked-source:v1";
  const version = () => crypto.randomUUID();
  const open = async () => {
    await teacher.goto(address);
    await teacher.locator("#task-"+taskId).first().waitFor({timeout:12000});
  };
  const noPartial = async () => {
    await open();
    await teacher.waitForTimeout(1000);
    assert.equal(await teacher.getByRole("link", { name: "Открыть проверку по критериям" }).count(),0);
  };
  await student.goto("/class/" + lessonId + "?tab=homework");
  const marker = await student.evaluate(() => window.runtimeTest = Math.random());
  await noPartial();
  const originalTeacher = teacher;
  const teacherMarker = await originalTeacher.evaluate(() => window.runtimeTest = Math.random());
  const freshPage = async () => {
    teacher = await originalTeacher.context().newPage();
    await teacher.setViewportSize({width:1360,height:850});
  };
  const first = version();
  assert.equal((await db.aiCache.createMany({data:[{key,value:{enabled:true,version:first}}],skipDuplicates:true})).count,1);
  await freshPage();
  await open();
  await teacher.getByRole("link", { name: "Открыть проверку по критериям" }).click({ timeout: 15000 });
  const click = (name) => teacher.getByRole("button", { name, exact: true }).last().click({ timeout: 12000 });
  const trigger = teacher.getByRole("button", { name: "Проверить работу по критериям", exact: true });
  await trigger.waitFor({ timeout: 15000 });
  assert.equal(await trigger.count(), 1);
  assert.equal(await teacher.getByRole("button", { name: "Принять упражнение" }).count(), 0);
  const endpoint = "/api/homework/" + lessonId;
  const read = async (page) => (await page.request.get(endpoint)).json();
  const post = async (page, data) => (await page.request.post(endpoint, { data })).status();
  const slotB = (view) => view.tasks.find(task => task.id === taskId).ege38Slots?.["1"];
  const replace = images => db.task.update({where:{id:taskId},data:{options:{answer:true, images}}});
  const before = await read(teacher);
  const stale = { type:"publishLanguage", taskId, slot:"1", attemptKey:slotB(before).attemptKey,
    version:before.version, answerKey:before.answerKey, batchId:before.batchId,
    feedback:{correct:false, fields:{"0":{text:"",spans:[]},"1":{text,spans:[]}}} };
  await replace([...images].reverse());
  assert.equal(await post(teacher, stale),409);
  await replace(images);
  assert.equal(slotB(await read(teacher)).languageReady,false);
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

  // Browser has saved B's language review. Exercise the same authenticated
  // endpoints for assessment and approval with an explicit synthetic condition.
  const initial = await read(teacher);
  assert.ok(slotB(initial).resumePartial);
  const condition = {
  variant: "38.1", text: "38.1 You are doing a project on how to improve Planet Z libraries. You found data from a survey conducted among Planet Z students. Comment on the survey data.\n"
    + "The survey question: What should libraries prioritise? Choose one option.\n"
    + "Use the following plan:\n– make an opening statement on the subject of the project;\n– select and report two or three facts;\n"
    + "– make comparisons and give comments;\n– outline a possible problem and suggest a solution;\n– conclude with your opinion and reasons.",
  data: "Opening hours — 42%\nStudy spaces — 28%\nFiction collection — 15%\nMusic collection — 9%\nGames — 6%",
};
  const context = ({version, answerKey, batchId}) => ({version, answerKey, batchId, taskId, slot:"1"});
  const confirmed = await teacher.request.post(endpoint+"/ege-condition", {data:{
    ...a.request().postDataJSON(), action:"confirm", condition, sourceRevision:(await a.json()).sourceRevision,
  }});
  assert.equal(confirmed.status(),200);
  const conditionBinding = (await confirmed.json()).binding;
  assert.ok(conditionBinding);
  assert.equal(await post(teacher, {...context(initial), type:"assessEge38", condition, conditionBinding}), 200);
  const assessed = await read(teacher);
  const draft = slotB(assessed).draft;
  assert.ok(draft?.id);
  const approve = {...context(assessed), type:"publishEge38", assessmentId:draft.id,
    marks:draft.marks, comments:draft.comments, choices:draft.review?.suggested};
  const updated = await db.aiCache.updateMany({
    where:{key,value:{equals:{version:first,enabled:true}}}, data:{value:{enabled:false,version:version()}}
  });
  assert.equal(updated.count,1);
  const after = await read(teacher);
  assert.equal(after.linkedCriteria, false);
  assert.equal(slotB(after).draft.id, draft.id);
  assert.equal(slotB(after).resumePartial, true);
  assert.equal(slotB(await read(student))?.draft, undefined);
  assert.equal(await post(student, approve), 403);
  assert.equal(await post(teacher, {...approve, version:initial.version}), 409);
  assert.equal(await post(teacher, {...approve, slot:"0"}), 409);
  await replace([images[0], {...images[1], caption:"Replaced source"}]);
  assert.equal(await post(teacher, approve), 409);
  assert.equal(slotB(await read(student))?.published, undefined);
  await replace(images);
  // Edit the shared template. Only the other, unreviewed assignment can move.
  const other = await db.lessonInstance.create({data:{teacherId,studentId,templateId,noBill:true,
    status:"PLANNED",startsAt:new Date(),homework:{create:{taskIds:[taskId],manual:true}}}});
  await teacher.close();
  await freshPage();
  await teacher.goto("/class/"+other.id+"?tab=homework&err=0");
  const card = teacher.locator("#task-"+taskId).first();
  const button = (root,name) => root.getByRole("button",{name,exact:true}).first().click({timeout:8000});
  await button(card,"Другие действия задания");
  await button(card,"Редактировать задание");
  const dialog = teacher.locator("dialog[open]:visible").last();
  await button(dialog,"down");
  await button(dialog,"Сохранить задание");
  await dialog.getByRole("checkbox",{name:"Обновить открытые ДЗ (1)"}).check({timeout:8000});
  await button(dialog,"Сохранить новую версию");
  await dialog.waitFor({state:"hidden",timeout:8000});
  const assignment = async id => (await db.homework.findUniqueOrThrow({where:{lessonInstanceId:id}})).taskIds;
  assert.deepEqual(await assignment(lessonId),[taskId]);
  const [next] = await assignment(other.id);
  assert.ok(next && next !== taskId);
  const revision = await db.task.findUniqueOrThrow({where:{id:next}});
  assert.equal(revision.options.images[0].src,images[1].src);
  assert.equal(await db.answer.count({where:{lessonInstanceId:lessonId,taskId:next}}),0);
  const state = await teacher.request.get(endpoint+"/ege-condition?task="+taskId+"&slot=1");
  assert.equal(state.status(),200);
  assert.equal((await state.json()).confirmed.binding,conditionBinding);
  assert.equal(slotB(await read(teacher)).draft.id,draft.id);
  await open();
  await teacher.getByRole("link",{name:"Открыть проверку по критериям"}).click({timeout:10000});
  await click("Проверить работу по критериям");
  await click("ЕГЭ · Writing №38");
  await click("Оценить с помощью ИИ");
  await click("Утвердить оценку");
  const published = teacher.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method()==="POST"
    && r.request().postDataJSON().type==="publishEge38",{timeout:12000});
  await click("Утвердить и показать ученику");
  assert.equal((await published).status(),200);
  assert.equal(await post(teacher, approve), 409);
  assert.equal(slotB(await read(student)).published.total, draft.total);
  assert.equal(slotB(await read(teacher)).publishedDraftId, draft.id);
  await teacher.close();

  assert.equal(await originalTeacher.evaluate(() => window.runtimeTest),teacherMarker);
  assert.equal(await student.evaluate(() => window.runtimeTest),marker);
  const latest = await db.answer.findUniqueOrThrow({ where: { id: answer.id } });
  assert.equal(latest.status, "DRAFT");
  assert.deepEqual(latest.payload, payload);
  for (const path of ["ege-condition", "speaking4"]) {
    const req = await student.request.get(
      "/api/homework/" + lessonId + "/" + path + "?task=" + taskId + "&slot=1",
    );
    assert.equal(req.status(), 403);
  }
  await db.$disconnect();
};
