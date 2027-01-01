// Trusted #632 callback. Two ordinary signed-in contexts, network isolated.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

// Each mode needs a fresh #632 fixture. "switch" checks two existing answers.
// "carry" checks the different case of a current meeting without its own row.
module.exports = async ({ teacher, student, lessonId }, mode = "entry") => {
  assert.ok(["entry", "switch", "retries", "continuity", "timeout", "carry"].includes(mode));
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  const lesson = () => db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });

  const section = (page) => page.locator("aside nav button.bld-sec");
  const input = (page) => page.locator("#task-roomGap input.tk-gap").first();
  try {
    const { templateId } = await lesson();
    const sections = ["Start", "Read", "Write"].map((title, i) => ({ id: "room" + i, title }));
    await db.lessonTemplate.update({ where: { id: templateId }, data: { sections } });
    await db.task.createMany({
      data: sections.map(({ id, title }, order) => ({
        templateId,
        id: order === 1 ? "roomGap" : id,
        title,
        rubricId: id,
        order,
        type: "gap",
        content: "We [went] home.",
        section: "lesson",
      })),
    });
    const { teacherId, studentId } = await lesson();
    await db.materialAccess.create({ data: { studentId, templateId, source: "pin" } });
    await db.lessonInstance.update({
      where: { id: lessonId },
      data: { status: "PLANNED", startsAt: new Date(Date.now() - 120000) },
    });
    for (const p of [teacher, student]) await p.setViewportSize({ width: 1360, height: 850 });
    if (mode === "continuity") {
      // Same disconnected Chromium network model as check-class-continuity.
      await student.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => !window.offlineTest }));
    }
    const link = "/class/" + lessonId;
    const gapRow = (id) =>
      db.answer.findUniqueOrThrow({
        where: { lessonInstanceId_taskId_studentId: { lessonInstanceId: id, taskId: "roomGap", studentId } },
        select: { id: true, payload: true, status: true, attempts: true, teacherReview: true },
      });
    let other, prior, current;
    if (mode === "switch" || mode === "carry") {
      other = await db.lessonInstance.create({
        data: {
          teacherId,
          studentId,
          templateId,
          status: "DONE",
          noBill: true,
          startsAt: new Date(Date.now() - 5 * 86400000),
        },
      });
      if (mode === "carry")
        return await checkContinuation({ db, teacher, student, lessonId, templateId, teacherId, studentId, other });
      await db.answer.createMany({
        data: [
          [other.id, "previous"],
          [lessonId, "current"],
        ].map(([lessonInstanceId, value]) => ({
          lessonInstanceId,
          studentId,
          taskId: "roomGap",
          status: "DRAFT",
          payload: { val: { "0:1": value } },
        })),
      });
      current = await gapRow(lessonId);
      await student.goto("/class/" + other.id + "?tab=lesson");
      await section(student).nth(1).click();
    } else {
      await student.goto("/student");
      const open = student.locator('[data-student-lesson-status=ACTIVE] a[href="' + link + '"]').first();
      await open.waitFor({ timeout: 13000 });
    }
    await teacher.goto(link + "?tab=lesson");
    const pupil = (status) => teacher.locator('.cls-person[title$="— ' + status + '"]:not([title*="(вы)"])').first();
    await pupil("на платформе").waitFor({ timeout: 24000 });
    await section(teacher).nth(1).click();
    const here = teacher.getByRole("button", { name: "Перенести сюда", exact: true });
    assert.equal(await here.count(), 1);
    assert.equal(await teacher.locator('.cls-person.on[title$="на платформе"]').count(), 0);
    const show = async () => {
      const sent = teacher.waitForResponse(
        (r) =>
          r.url().includes("/act") &&
          r.request().method() === "POST" &&
          r.request().postDataJSON()?.patch?.spotlight?.taskId === "roomGap",
        { timeout: 9000 },
      );
      await teacher.locator('#task-roomGap button[title="Показать ученику"]').first().click({ timeout: 8000 });
      assert.equal((await sent).status(), 200);
    };
    if (mode === "switch") {
      assert.equal(await input(student).inputValue(), "previous");
      assert.equal(await input(teacher).inputValue(), "current");
      await input(student).fill("isolated");
      await input(student).blur();
      const pointed = teacher.locator(".cls-toast");
      const posted = student.waitForResponse(
        (r) =>
          r.url().includes("/act") && r.request().method() === "POST" && r.request().postDataJSON()?.type === "point",
      );
      await student
        .locator('#task-roomGap button[title="Показать учителю это задание"]')
        .first()
        .click({ timeout: 7000 });
      assert.equal((await posted).status(), 200);
      await student.waitForTimeout(1600);
      assert.ok(await db.answer.count({ where: { lessonInstanceId: other.id, studentId, taskId: "roomGap" } }));
      prior = await gapRow(other.id);
      assert.equal(prior.payload.val["0:1"], "isolated");
      assert.notEqual(current.id, prior.id);
      assert.equal(await pointed.count(), 0);
      await section(student).nth(2).click();
      await show();
      const accept = student.getByRole("button", { name: "Перейти в класс", exact: true });
      await accept.waitFor({ timeout: 13000 });
      await teacher
        .getByText(/Ждём подтверждения/)
        .first()
        .waitFor({ timeout: 7000 });
      assert.equal(new URL(student.url()).pathname, "/class/" + other.id);
      assert.equal(await section(student).nth(2).getAttribute("aria-current"), "location");
      assert.notEqual(await input(teacher).inputValue(), "isolated");
      assert.equal(await input(teacher).inputValue(), "current");
      assert.deepEqual(await gapRow(lessonId), current);
      assert.equal(await teacher.getByText(/Открыто 1\/1/).count(), 0);
      await student.evaluate(() => {
        const elem = document.createElement("dialog");
        elem.id = "blocking-dialog";
        elem.open = true;
        elem.textContent = "In progress";
        document.body.append(elem);
      });
      await accept.click({ timeout: 7000 });
      await student.getByText("Сначала завершите сохранение", { exact: false }).first().waitFor({ timeout: 6000 });
      assert.equal(new URL(student.url()).pathname, "/class/" + other.id);
      assert.equal(await teacher.getByText(/Открыто 1\/1/).count(), 0);
      await student.evaluate(() => document.getElementById("blocking-dialog").remove());
      await accept.click({ timeout: 7000 });
    } else if (mode === "retries") {
      await student.context().setOffline(true);
      await here.click();
      await student.waitForTimeout(1400);
      assert.equal(new URL(student.url()).pathname, "/student");
      await student.context().setOffline(false);
      await student.reload();
    } else if (mode === "continuity") {
      await here.click();
    } else if (mode === "timeout") {
      await student.goto("about:blank");
      const start = Date.now();
      await show();
      await teacher
        .getByText(/Открыто 0\/1/)
        .first()
        .waitFor({ timeout: 5000 });
      await teacher
        .getByText(/Время ожидания истекло/)
        .first()
        .waitFor({ timeout: 68000 });
      assert.ok(Date.now() - start >= 59000);
      assert.equal(await teacher.getByText(/Открыто 1\/1/).count(), 0);
      await student.goto("/student");
      await student.waitForTimeout(3000);
      assert.equal(new URL(student.url()).pathname, "/student");
      return;
    } else await show();
    await student.waitForURL("**/class/" + lessonId + "**", { timeout: 34000 });
    await input(student).waitFor({ timeout: 13000 });
    await teacher
      .getByText(/Открыто 1\/1/)
      .first()
      .waitFor({ timeout: 12000 });
    await pupil("в классе").waitFor({ timeout: 14000 });
    assert.equal(await teacher.locator('.cls-person.on[title$="в классе"]:not([title*="(вы)"])').count(), 1);
    if (mode === "switch") {
      assert.equal(await input(student).inputValue(), "current");
      assert.deepEqual(await gapRow(other.id), prior);
    }
    if (mode === "continuity") {
      const marker = await student.evaluate(() => (window.checkPage = Math.random()));
      const first = "online-" + crypto.randomUUID().slice(0, 8);
      const pending = "pending-" + crypto.randomUUID().slice(0, 8);
      const note = "note-" + crypto.randomUUID().slice(0, 8);
      const read = (value) =>
        teacher.waitForFunction((v) => document.querySelector("#task-roomGap input.tk-gap")?.value === v, value, {
          timeout: 16000,
        });
      await input(student).fill(first);
      await read(first);
      let successful = 0;
      student.on("response", (res) => {
        const req = res.request();
        if (
          res.ok() &&
          res.url().endsWith("/act") &&
          req.method() === "POST" &&
          req.postDataJSON()?.type === "answer" &&
          req.postData()?.includes(pending)
        )
          successful++;
      });
      await student.context().setOffline(true);
      try {
        await student.evaluate(() => {
          window.offlineTest = true;
          window.dispatchEvent(new Event("offline"));
        });
        await input(student).fill(pending);
        await student.waitForTimeout(2800);
        assert.equal(await input(student).inputValue(), pending);
        assert.equal(await input(teacher).inputValue(), first);
      } finally {
        await student.context().setOffline(false);
      }
      await student.evaluate(() => {
        window.offlineTest = false;
        window.dispatchEvent(new Event("online"));
      });
      await read(pending);
      await input(student).blur();
      await section(student).nth(2).click();
      await show();
      await input(student).waitFor({ timeout: 10000 });
      await teacher.locator("#cls-snote textarea").fill(note);
      await student.waitForFunction((v) => document.querySelector("#cls-snote textarea")?.value === v, note, {
        timeout: 12000,
      });
      await student.waitForTimeout(5400);
      assert.equal(await student.evaluate(() => window.checkPage), marker);
      assert.equal(await input(student).inputValue(), pending);
      assert.equal((await lesson()).studentNote, note);
      const rows = await db.answer.findMany({
        where: { lessonInstanceId: lessonId, studentId, taskId: "roomGap" },
      });
      assert.equal(rows.length, 1);
      assert.ok(JSON.stringify(rows[0].payload).includes(pending));
      assert.equal(successful, 1);
      return;
    }
    await section(student).nth(2).click();
    await here.waitFor({ timeout: 7000 });
    await student.waitForTimeout(5500);
    assert.equal(await section(student).nth(2).getAttribute("aria-current"), "location");
    await show();
    await input(student).waitFor({ timeout: 10000 });
    await input(student).fill("typing");
    await teacher.waitForFunction(
      () => document.querySelector("#task-roomGap input.tk-gap")?.value === "typing",
      null,
      { timeout: 8000 },
    );
    await input(student).blur();
    await section(teacher).first().click();
    await student
      .locator('#task-roomGap button[title="Показать учителю это задание"]')
      .first()
      .click({ timeout: 7000 });
    await teacher.locator(".cls-toast").first().waitFor({ timeout: 8000 });
    await input(teacher).waitFor({ timeout: 6000 });
    await student.waitForTimeout(1500);
    assert.ok(await db.answer.count({ where: { lessonInstanceId: lessonId, studentId, taskId: "roomGap" } }));
    if (mode === "switch") {
      const updated = await gapRow(lessonId);
      assert.equal(updated.id, current.id);
      assert.equal(updated.payload.val["0:1"], "typing");
      assert.deepEqual(await gapRow(other.id), prior);
    }
    if (mode === "entry") {
      // Keep the socket alive, but stop returning an authenticated trace.
      const pattern = "**/api/class/*/template*";
      const pause = (route) => route.abort();
      await student.route(pattern, pause);
      await pupil("в классе").waitFor({ state: "hidden", timeout: 26000 });
      await pupil("на платформе").waitFor({ timeout: 5500 });
      await student.unroute(pattern, pause);
      await student.evaluate(() => window.dispatchEvent(new Event("focus")));
      await pupil("в классе").waitFor({ timeout: 12000 });
      assert.equal(await input(student).inputValue(), "typing");
    }
  } finally {
    await db.$disconnect();
  }
};

// Same pupil and pin. The two identical prompts have independent IDs and
// histories. A third identical prompt without a source must remain blank.
async function checkContinuation({ db, teacher, student, lessonId, templateId, teacherId, studentId, other }) {
  const retry = "roomGap",
    homework = "roomIssue",
    copy = "roomCopy";
  await db.task.createMany({
    data: [homework, copy].map((id, i) => ({
      id,
      templateId,
      section: "lesson",
      rubricId: "room1",
      type: "gap",
      order: 3 + i,
      title: id,
      content: "We [went] home.",
    })),
  });
  await db.answer.createMany({
    data: [retry, homework].map((taskId) => ({
      studentId,
      taskId,
      lessonInstanceId: other.id,
      status: "DRAFT",
      payload: { val: { "0:1": "past-" + taskId } },
    })),
  });
  const rows = (id) =>
    db.answer.findMany({
      where: { lessonInstanceId: id, taskId: { in: [retry, homework, copy] } },
      orderBy: { taskId: "asc" },
    });
  const source = await rows(other.id);
  const pages = [teacher, student];
  const card = (p, id) => p.locator("#task-" + id);
  const field = (p, id) => card(p, id).locator("input.tk-gap").first();
  async function open(p, id, tab = "lesson") {
    await p.goto("/class/" + id + "?tab=" + tab + "&err=0");
    if (tab === "lesson") await p.locator("aside nav button.bld-sec").nth(1).click();
    await field(p, homework).waitFor();
  }
  async function snapshot(p, id, sid, assigned = false) {
    const own = p === student;
    const result = await p.request.get(
      "/api/class/" + id + "/answers?templateId=" + templateId + (own ? "&scope=own" : ""),
    );
    assert.equal(result.status(), 200);
    const data = await result.json();
    if (own) {
      assert.equal(data.scopes[retry].assigned, false);
      assert.equal(data.scopes[homework].assigned, assigned);
    }
    return own ? data.answers : data[sid];
  }
  for (const p of pages) {
    await open(p, lessonId);
    const answers = await snapshot(p, lessonId, studentId);
    for (const task of [retry, homework]) {
      assert.equal(await field(p, task).inputValue(), "past-" + task);
      assert.equal(answers[task].val["0:1"], "past-" + task);
    }
    assert.equal(await field(p, copy).inputValue(), "");
    assert.equal(answers[copy], undefined);
  }
  assert.deepEqual(await rows(lessonId), []);
  assert.deepEqual(await rows(other.id), source);

  // A deliberate retry starts an empty round, even after reloading the class.
  student.once("dialog", (dialog) => dialog.accept());
  await Promise.all([
    student.waitForResponse((r) => r.url().endsWith("/act") && r.request().postDataJSON()?.type === "retry" && r.ok()),
    card(student, retry).getByTitle("Решить заново").click(),
  ]);
  for (const p of pages) {
    await open(p, lessonId);
    assert.equal(await field(p, retry).inputValue(), "");
    assert.equal(await field(p, homework).inputValue(), "past-" + homework);
  }
  const attempts = await rows(lessonId);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].taskId, retry);
  assert.equal(attempts[0].status, "DRAFT");
  assert.equal(attempts[0].payload.val, undefined);
  assert.equal(attempts[0].payload.rounds.length, 1);
  assert.deepEqual(attempts[0].payload.rounds[0].p, source.find((row) => row.taskId === retry).payload);

  // A new assignment uses only the current meeting's answer.
  await card(teacher, homework).getByTitle("Отправить в домашку").click();
  await card(teacher, homework).locator("button.bd-on").waitFor();
  for (const p of pages) {
    await open(p, lessonId, "homework");
    assert.equal(await field(p, homework).inputValue(), "");
    await open(p, lessonId);
    assert.equal(await field(p, homework).inputValue(), "");
    assert.equal(await field(p, retry).inputValue(), "");
    const answers = await snapshot(p, lessonId, studentId, true);
    assert.equal(answers[homework]?.val, undefined);
    assert.equal(answers[retry]?.val, undefined);
  }
  const peer = await db.student.create({ data: { teacherId, name: "Other pupil", status: "ACTIVE" } });
  const separate = await db.lessonInstance.create({
    data: { teacherId, templateId, studentId: peer.id, startsAt: new Date(), noBill: true },
  });
  await open(teacher, separate.id);
  const peerAnswers = await snapshot(teacher, separate.id, peer.id);
  for (const task of [retry, homework, copy]) {
    assert.equal(await field(teacher, task).inputValue(), "");
    assert.equal(peerAnswers[task], undefined);
  }
  assert.equal(
    (await student.request.get("/api/class/" + separate.id + "/answers?scope=own&templateId=" + templateId)).status(),
    403,
  );
  assert.deepEqual(await rows(separate.id), []);
  assert.deepEqual(await rows(other.id), source);
  const saved = await rows(lessonId);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, attempts[0].id);
  assert.deepEqual(saved[0].payload, attempts[0].payload);
}
