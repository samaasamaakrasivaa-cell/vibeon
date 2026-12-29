// Trusted #632 callback. Two ordinary signed-in contexts, network isolated.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

// Default run covers the dashboard. Use mode "switch" or "retries" in separate fresh labs.
module.exports = async ({ teacher, student, lessonId }, mode = "entry") => {
  assert.ok(["entry", "switch", "retries", "continuity", "timeout"].includes(mode));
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
      await student.addInitScript(() =>
        Object.defineProperty(navigator, "onLine", { get: () => !window.offlineTest }),
      );
    }
    const link = "/class/" + lessonId;
    let other;
    if (mode === "switch") {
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
      await student.goto("/class/" + other.id + "?tab=lesson");
      await section(student).nth(1).click();
    } else {
      await student.goto("/student");
      const open = student.locator('[data-student-lesson-status=ACTIVE] a[href="' + link + '"]').first();
      await open.waitFor({ timeout: 13000 });
    }
    await teacher.goto(link + "?tab=lesson");
    const pupil = (status) =>
      teacher.locator('.cls-person[title$="— ' + status + '"]:not([title*="(вы)"])').first();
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
      await input(student).fill("isolated");
      await input(student).blur();
      const pointed = teacher.locator(".cls-toast");
      const posted = student.waitForResponse(
        (r) =>
          r.url().includes("/act") &&
          r.request().method() === "POST" &&
          r.request().postDataJSON()?.type === "point",
      );
      await student
        .locator('#task-roomGap button[title="Показать учителю это задание"]')
        .first()
        .click({ timeout: 7000 });
      assert.equal((await posted).status(), 200);
      await student.waitForTimeout(1600);
      assert.ok(await db.answer.count({ where: { lessonInstanceId: other.id, studentId, taskId: "roomGap" } }));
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
