/** Only a disposable database and real teacher/student login, no external traffic. */
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { PrismaClient } = require("@prisma/client");
const { chromium } = require("playwright");
const db = new PrismaClient();
const base = process.env.BUILDER_TEST_URL || "http://127.0.0.1:3395";
const env = new URL(process.env.DATABASE_URL);
assert.equal(env.hostname, "127.0.0.1");
assert.match(env.pathname, /test|synthetic/);
assert.equal(new URL(base).hostname, "127.0.0.1");
assert.equal(process.env.BILLING_SCHEDULER, "off");
assert.equal(process.env.AI_PROVIDER, "mock");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, pass) {
  for (let i = 0; i < 80; i++) {
    let x = await fn();
    if (pass(x)) return x;
    await sleep(200);
  }
  throw Error("Expected persisted state not observed");
}
async function main() {
  assert(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_BIN || "/usr/bin/chromium",
    headless: true,
    args: [
      "--no-sandbox",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--disable-background-networking",
    ],
  });
  let courseId, instId, historicalId;
  const errors = [];
  async function login(email) {
    const ctx = await browser.newContext({ baseURL: base, locale: "ru-RU", viewport: { width: 1360, height: 900 } });
    await ctx.route("**/*", (route) =>
      new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
    );
    const p = await ctx.newPage();
    p.setDefaultTimeout(20000);
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto("/login");
    await p.locator("#email").fill(email);
    await p.locator("#password").fill("demo12345");
    await p.getByRole("button", { name: "Войти", exact: true }).click();
    await p.waitForURL(/\/(teacher|student)(\/|$)/);
    return p;
  }
  const teacher = await db.user.findUniqueOrThrow({ where: { email: "teacher@demo.vibeon" } });
  const studentUser = await db.user.findUniqueOrThrow({ where: { email: "student@demo.vibeon" } });
  const student = await db.student.findUniqueOrThrow({ where: { userId: studentUser.id } });
  try {
    const p = await login(teacher.email);
    const pupil = await login(studentUser.email);
    const button = (name, scope = p) => scope.getByRole("button", { name, exact: typeof name === "string" }).first();
    const modal = () => p.locator("dialog[open]:visible").last();
    const taskRows = (id) =>
      db.task.findMany({ where: { templateId: id }, orderBy: [{ order: "asc" }, { id: "asc" }] });
    const c = await db.course.create({
      data: {
        teacherId: teacher.id,
        title: "Synthetic import " + randomUUID(),
        units: {
          create: {
            title: "Unit",
            lessons: {
              create: {
                title: "Existing lesson",
                sections: [
                  { id: "a", title: "Lead-in" },
                  { id: "b", title: "Reading" },
                ],
                teacherInfo: { notes: "ORIGINAL PRIVATE" },
              },
            },
          },
        },
      },
      include: { units: { include: { lessons: true } } },
    });
    courseId = c.id;
    const l = c.units[0].lessons[0];
    const types = ["image", "text", "wordset", "video", "audio", "link", "mark", "vocab", "speak"];
    const privateKey = "HIDDEN-SAMPLE-KEY";
    const tasks = types.map((type) => ({
      type,
      title: "Material " + type,
      content: type === "wordset" ? "house — дом — A big house." : "Explore " + type,
      options: {
        ...(type === "image" ? { images: [{ src: "https://example.org/a.png" }] } : {}),
        teacherKey: privateKey,
        ...(["video", "audio"].includes(type)
          ? { src: "https://example.org/demo." + (type === "video" ? "mp4" : "mp3"), script: "Sample transcript" }
          : {}),
        ...(type === "link" ? { url: "https://example.org/resource" } : {}),
      },
    }));
    await db.task.createMany({
      data: tasks.map((task, order) => ({ ...task, order, section: "lesson", templateId: l.id, rubricId: "a" })),
    });
    const rows = await taskRows(l.id);
    const field = (scope) => scope.locator('textarea[aria-label="Пишите здесь…"]').first();
    const previous = await db.lessonInstance.create({
      data: {
        templateId: l.id,
        studentId: student.id,
        teacherId: teacher.id,
        noBill: true,
        status: "DONE",
        startsAt: new Date(Date.now() - 86400000),
        finishedAt: new Date(),
      },
    });
    historicalId = previous.id;
    await db.answer.createMany({
      data: rows.map((row) => ({
        lessonInstanceId: previous.id,
        studentId: student.id,
        taskId: row.id,
        status: "REVIEWED",
        attempts: 2,
        teacherReview: { comment: "kept", ok: true },
        shownToStudent: true,
        payload:
          row.type === "text"
            ? { worked: true }
            : {
                val: { 0: "prior writing" },
                checked: true,
                ...(row.type === "speak" ? { rec: { transcript: "Prior speech" } } : {}),
              },
      })),
    });
    const snapshot = () => db.answer.findMany({ where: { lessonInstanceId: previous.id }, orderBy: { id: "asc" } });
    const before = await snapshot();
    const lesson = await db.lessonInstance.create({
      data: {
        templateId: l.id,
        studentId: student.id,
        teacherId: teacher.id,
        noBill: true,
        status: "PLANNED",
        startsAt: new Date(),
      },
    });
    instId = lesson.id;
    const path = "/class/" + lesson.id + "?tab=lesson&err=0";
    await Promise.all([p.goto(path), pupil.goto(path)]);
    const slot = (page, row) => field(page.locator("#task-" + row.id));
    const saved = (row) =>
      db.answer.findFirst({ where: { lessonInstanceId: lesson.id, taskId: row.id, studentId: student.id } });
    const write = async (row, text) => {
      const box = slot(pupil, row);
      await box.fill(text);
      await box.blur();
      await until(
        () => saved(row),
        (r) => r?.payload?.val?.[0] === text,
      );
    };
    const edit = async (row) => {
      const card = p.locator("#task-" + row.id);
      await button("Другие действия задания", card).click();
      await button("Редактировать задание", card).click();
      await modal()
        .locator("label")
        .filter({ hasText: /поле для ответа/i })
        .locator("input")
        .evaluate((el) => el.click());
    };
    for (const row of rows) {
      console.log("Editing", row.type);
      await edit(row);
      await button("Сохранить задание", modal()).click();
      await Promise.race([
        modal().waitFor({ state: "hidden" }),
        modal()
          .locator(".alert")
          .first()
          .waitFor()
          .then(async () => {
            throw Error(await modal().locator(".alert").first().innerText());
          }),
      ]);
      await slot(pupil, row).waitFor();
      await slot(p, row).waitFor();
      assert.deepEqual(await snapshot(), before);
      assert(!(await pupil.content()).includes(privateKey));
      if (row.type === "image") {
        assert.equal(await slot(pupil, row).inputValue(), "prior writing");
        const stale = await pupil.request.post(base + "/api/class/" + lesson.id + "/act", {
          data: { type: "answer", taskId: row.id, key: "val", value: { 0: "stale tab" } },
        });
        assert.equal(stale.status(), 409);
      }
      if (row.type === "text") assert.equal(await slot(pupil, row).inputValue(), "");
      const message = "Writing " + row.type;
      await write(row, message);
      await until(
        () => slot(p, row).inputValue(),
        (value) => value === message,
      );
      if (row.type === "speak") {
        // The classroom carries forward the reviewed speech from the prior lesson.
        const plan = await saved(row);
        assert.equal(plan.status, "REVIEWED");
        assert.equal(plan.payload.rec.transcript, "Prior speech");
      }
      assert.deepEqual(await snapshot(), before);
      assert.equal((await saved(rows[0])).payload.val[0], "Writing image");
      console.log("PASS", row.type);
    }
    assert.deepEqual(errors, []);
    assert.equal(await db.delivery.count(), 0);
  } finally {
    if (instId) await db.lessonInstance.deleteMany({ where: { id: instId } });
    if (historicalId) await db.lessonInstance.deleteMany({ where: { id: historicalId } });
    if (courseId) await db.course.deleteMany({ where: { id: courseId } });
    await browser.close();
  }
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
