// Trusted #632 callback. Two ordinary signed-in contexts, network isolated.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher, student, lessonId }) => {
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
    const bcrypt = require("node:module").createRequire("/app/package.json")("bcryptjs");
    const password = crypto.randomUUID();
    const email = crypto.randomUUID() + "@example.invalid";
    const user = await db.user.create({
      data: {
        name: "Second",
        role: "STUDENT",
        email,
        emailVerifiedAt: new Date(),
        consentAt: new Date(),
        passwordHash: await bcrypt.hash(password, 12),
      },
    });
    const peer = await db.student.create({
      data: { teacherId, userId: user.id, name: "Second", billRule: "manual", price: 0, status: "ACTIVE" },
    });
    const ctx = await student
      .context()
      .browser()
      .newContext({ baseURL: "http://127.0.0.1:3100", locale: "ru-RU", serviceWorkers: "block" });
    await ctx.route("**/*", (route) =>
      new URL(route.request().url()).origin === "http://127.0.0.1:3100" ? route.continue() : route.abort(),
    );
    const other = await ctx.newPage();
    await other.goto("/student");
    await other.locator("#email").fill(email);
    await other.locator("#password").fill(password);
    await other.getByRole("button", { name: "Войти", exact: true }).click();
    await other.waitForURL(/\/student(\/|$)/);
    await other.goto("/student/profile");
    await teacher.goto("/class/" + lessonId + "?tab=lesson");
    await section(teacher).nth(1).click();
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
    await show();
    const ping = async (p) =>
      (await (await p.request.post("/api/activity", { data: { presence: true } })).json()).invite;
    const id = await ping(student);
    assert.ok(id);
    assert.equal(await ping(other), undefined);
    const post = async (p) => p.request.post("/api/class/invite", { data: { id, stage: "delivered" } });
    assert.equal((await post(teacher)).status(), 403);
    assert.equal((await (await post(other)).json()).invitation, undefined);
    const group = await db.group.create({
      data: { teacherId, title: "Practice group", members: { create: [{ studentId }, { studentId: peer.id }] } },
    });
    const slotId = crypto.randomUUID();
    await db.lessonInstance.update({ where: { id: lessonId }, data: { slotId, groupId: group.id } });
    const second = await db.lessonInstance.create({
      data: {
        teacherId,
        studentId: peer.id,
        slotId,
        groupId: group.id,
        templateId,
        startsAt: (await lesson()).startsAt,
        noBill: true,
        status: "PLANNED",
      },
    });
    await db.materialAccess.create({ data: { studentId: peer.id, templateId, source: "pin" } });
    await teacher.reload();
    await section(teacher).nth(1).click();
    await show();
    assert.equal((await (await post(student)).json()).invitation, undefined);
    const news = await ping(other);
    assert.ok(news && news !== id);
    const resolve = async (p) =>
      (await (await p.request.post("/api/class/invite", { data: { id: news, stage: "delivered" } })).json())
        .invitation;
    assert.equal((await resolve(student)).lesson, lessonId);
    assert.equal((await resolve(other)).lesson, second.id);
    // The stock pair gateway reserves encoded assets (including the
    // dynamic class JS chunk) for the original two accounts. Keep it intact.
    // The additional logged-in browser exercises only the authorized public
    // SSE and HTTP contract. Never synthesize a DOM-applied acknowledgement.
    await student.goto("/class/" + lessonId + "?tab=lesson");
    await other.evaluate((id) => {
      window.liveForTest = new EventSource("/api/class/" + id + "/events");
      window.liveForTest.addEventListener("room", (e) => {
        window.traceForTest = JSON.parse(e.data).trace;
      });
      window.liveForTest.addEventListener("live", (e) => {
        window.pointerForTest = JSON.parse(e.data).spotlight?.taskId;
      });
    }, second.id);
    await other.waitForFunction(() => !!window.traceForTest, null, { timeout: 10000 });
    const confirm = async () =>
      other.evaluate(async (id) => {
        const res = await fetch("/api/class/" + id + "/template", {
          headers: { "X-Room-Trace": window.traceForTest, "X-Class-State": "initial" },
        });
        return res.status;
      }, second.id);
    assert.equal(await confirm(), 200);
    await teacher.waitForFunction(
      () => document.querySelectorAll('.cls-person.on:not([title*="(вы)"])').length === 2,
      null,
      { timeout: 13000 },
    );
    await show();
    await other.waitForFunction(() => window.pointerForTest === "roomGap", null, { timeout: 6000 });
    await input(student).waitFor({ timeout: 12000 });
    await teacher
      .getByText(/Открыто 1\/2/)
      .first()
      .waitFor({ timeout: 12000 });
    assert.equal(await teacher.getByText(/Открыто 2\/2/).count(), 0);
    const write = student.waitForRequest(
      (r) => r.url().endsWith("/act") && r.method() === "POST" && r.postDataJSON()?.type === "answer",
    );
    await input(student).fill("first");
    const body = (await write).postDataJSON();
    assert.equal(body.taskId, "roomGap");
    assert.ok(JSON.stringify(body.value).includes("first"));
    const value = JSON.parse(JSON.stringify(body.value).replace("first", "second"));
    const result = await other.request.post("/api/class/" + second.id + "/act", {
      data: {
        type: "answer",
        taskId: "roomGap",
        key: body.key,
        value,
        generation: body.generation,
        taskRevision: body.taskRevision,
      },
    });
    assert.equal(result.status(), 200);
    await input(student).blur();
    await student.waitForTimeout(2200);
    const saved = async (lessonInstanceId, studentId) =>
      JSON.stringify(
        (
          await db.answer.findUniqueOrThrow({
            where: { lessonInstanceId_taskId_studentId: { lessonInstanceId, studentId, taskId: "roomGap" } },
          })
        ).payload,
      );
    const left = await saved(lessonId, studentId),
      right = await saved(second.id, peer.id);
    assert.ok(left.includes("first") && !left.includes("second"));
    assert.ok(right.includes("second") && !right.includes("first"));
    await ctx.close();
  } finally {
    await db.$disconnect();
  }
};
