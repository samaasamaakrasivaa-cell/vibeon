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
    await Promise.all([
      student.goto("/class/" + lessonId + "?tab=lesson"),
      other.goto("/class/" + second.id + "?tab=lesson"),
    ]);
    await teacher.waitForFunction(
      () => document.querySelectorAll('.cls-person.on:not([title*="(вы)"])').length === 2,
      null,
      { timeout: 16000 },
    );
    await show();
    await Promise.all([input(student).waitFor({ timeout: 12000 }), input(other).waitFor({ timeout: 12000 })]);
    await teacher
      .getByText(/Открыто 2\/2/)
      .first()
      .waitFor({ timeout: 12000 });
    await Promise.all([input(student).fill("first"), input(other).fill("second")]);
    await Promise.all([input(student).blur(), input(other).blur()]);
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
