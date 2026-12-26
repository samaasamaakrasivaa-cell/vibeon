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
    const upload = async (data) => {
      await button("Импорт").click();
      await modal()
        .locator("input[type=file]")
        .setInputFiles({
          name: "fixture.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(data)),
        });
      await modal().locator("#imp-mode").waitFor();
    };
    const add = async () => {
      await button(/Добавить в урок:/, modal()).click();
      await modal().waitFor({ state: "hidden", timeout: 30000 });
    };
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
    const types = ["text", "wordset", "video", "audio", "link", "mark", "vocab", "speak"];
    const privateKey = "HIDDEN-SAMPLE-KEY";
    const tasks = types.map((type) => ({
      type,
      title: "Material " + type,
      content: type === "wordset" ? "house — дом — A big house." : "Explore " + type,
      options: {
        answer: true,
        limitWords: 3,
        teacherKey: privateKey,
        aipre: true,
        ...(["video", "audio"].includes(type)
          ? { src: "https://example.org/demo." + (type === "video" ? "mp4" : "mp3"), script: "Sample transcript" }
          : {}),
        ...(type === "link" ? { url: "https://example.org/resource" } : {}),
      },
    }));
    await p.goto("/builder/" + l.id);
    await upload({ importKind: "exercises", tasks });
    await add();
    const rows = await taskRows(l.id);
    assert.equal(rows.length, tasks.length);
    for (const row of rows) {
      assert.equal(row.options.answer, true);
      assert.equal(row.options.teacherKey, privateKey);
      assert.equal(row.options.limitWords, 3);
      assert.equal(row.options.aipre, true);
    }
    console.log("PASS import 8 types");
    const card = p.locator("article.tk").filter({ hasText: "Material text" }).first();
    const field = (scope) => scope.locator('textarea[aria-label="Пишите здесь…"]').first();
    const edit = async () => button("Редактировать задание", card).click();
    await edit();
    const toggle = modal().locator("label").filter({ hasText: "Поле для ответа" }).locator("input");
    assert(await toggle.isChecked());
    await field(modal().locator(".ted-prev")).waitFor();
    await button("Ученик увидит", modal()).click();
    assert(!(await modal().locator(".ted-prev").innerText()).includes(privateKey));
    await toggle.evaluate((el) => el.click());
    assert.equal(await field(modal().locator(".ted-prev")).count(), 0);
    await button("Сохранить задание", modal()).click();
    await modal().waitFor({ state: "hidden" });
    assert(!(await taskRows(l.id))[0].options.answer);
    await edit();
    await toggle.evaluate((el) => el.click());
    await button("Сохранить задание", modal()).click();
    await modal().waitFor({ state: "hidden" });
    assert((await taskRows(l.id))[0].options.answer);
    console.log("PASS previews, toggle, edit");
    const dialogue = await db.task.create({
      data: {
        section: "lesson",
        rubricId: "a",
        order: 10,
        type: "speak",
        templateId: l.id,
        title: "Dialogue practice",
        content: "Say hello",
        options: { answer: true, aiTalk: true },
      },
    });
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
    await slot(pupil, rows[0]).waitFor();
    assert(!(await pupil.content()).includes(privateKey));
    for (const row of rows) await slot(pupil, row).waitFor();
    const mark = rows.find((row) => row.type === "mark");
    await write(dialogue, "Plan first");
    const dialogCard = pupil.locator("#task-" + dialogue.id);
    await button("Начать разговор", dialogCard).click();
    const reply = dialogCard.locator("form input");
    await reply.fill("Hello there");
    await reply.press("Enter");
    await until(
      () => saved(dialogue),
      (a) => a?.payload?.talk?.length >= 3,
    );
    await write(dialogue, "Plan after");
    const turn = await saved(dialogue);
    assert.equal(turn.payload.talk[1].text, "Hello there");
    assert.equal(turn.payload.val[0], "Plan after");
    assert(!turn.payload.talkFinished);
    console.log("PASS mock dialogue with plan before and after turn");
    const wordset = rows.find((row) => row.type === "wordset");
    const example = pupil.locator("#task-" + wordset.id + " textarea.tk-winput");
    await example.fill("A small house.");
    await example.blur();
    await until(
      () => saved(wordset),
      (a) => a?.payload?.["wordExample:0"]?.text === "A small house.",
    );
    await write(wordset, "A written answer");
    assert.equal((await saved(wordset)).payload["wordExample:0"].text, "A small house.");
    console.log("PASS word example and written answer coexist");
    await write(rows[0], "I has a plan.");
    await until(
      () => slot(p, rows[0]).inputValue(),
      (x) => x === "I has a plan.",
    );
    console.log("PASS live sync and hidden key");
    await pupil.setViewportSize({ width: 390, height: 820 });
    const speaking = rows.find((r) => r.type === "speak");
    await write(speaking, "I has an idea.");
    const plan = await saved(speaking);
    assert.equal(plan.status, "DRAFT");
    assert(!plan.payload.rec && !plan.payload.recording && !plan.payload.talkFinished);
    await pupil.reload();
    await slot(pupil, speaking).waitFor();
    assert.equal(await slot(pupil, speaking).inputValue(), "I has an idea.");
    const bounds = await slot(pupil, speaking).boundingBox();
    assert(bounds.width > 100 && bounds.x + bounds.width <= 391);
    console.log("PASS mobile speaking plan, reload, no recording or grade");
    const review = p.locator("#task-" + speaking.id);
    await review.getByText("Исправленная версия", { exact: true }).click();
    await button("Проверить язык плана с ИИ", review).click();
    await button("Отклонить", review).click();
    await button("Проверить язык плана с ИИ", review).click();
    await button("Принять", review).click();
    const corrected = review.locator("textarea.tk-fixedit");
    assert.equal(await corrected.inputValue(), "I have an idea.");
    await corrected.fill("I have a better idea.");
    await button("Отправить ученику", review).click();
    const annotated = await until(
      () => saved(speaking),
      (x) => x.payload.corrSent?.[0] === "I have a better idea.",
    );
    assert.equal(annotated.status, "DRAFT");
    assert.equal(annotated.teacherReview, null);
    const voice = pupil.locator("#task-" + speaking.id);
    await button("Записать ответ", voice).click();
    await button("Остановить запись", voice).waitFor();
    await sleep(1400);
    await button("Остановить запись", voice).click();
    const recorded = await until(
      () => saved(speaking),
      (x) => x.payload.recording,
    );
    assert.equal(recorded.payload.val[0], "I has an idea.");
    if (!(await slot(pupil, speaking).isVisible()))
      await voice.getByText("Исправленная версия", { exact: true }).click();
    await write(speaking, "Changed plan");
    assert.equal((await saved(speaking)).payload.recording, recorded.payload.recording);
    assert.equal((await saved(speaking)).status, recorded.status);
    console.log("PASS mock language edits and independent microphone recording");
    const hw = rows.find((r) => r.type === "vocab");
    const homework = await db.lessonInstance.create({
      data: {
        templateId: l.id,
        studentId: student.id,
        teacherId: teacher.id,
        noBill: true,
        status: "DONE",
        startsAt: new Date(),
        finishedAt: new Date(),
        homework: { create: { manual: true, taskIds: [hw.id, mark.id] } },
      },
    });
    historicalId = homework.id;
    await pupil.goto("/class/" + homework.id + "?tab=homework&err=0");
    const box = slot(pupil, hw);
    const answer = () => db.answer.findFirst({ where: { lessonInstanceId: homework.id, taskId: hw.id } });
    const long = "word ".repeat(1800) + "end";
    await box.fill(long);
    await box.blur();
    await until(answer, (r) => r?.payload?.val?.[0] === long && r.payload.hwDraft);
    await pupil.reload();
    await box.waitFor();
    assert.equal(await box.inputValue(), long);
    await box.fill(" ");
    await box.blur();
    await until(answer, (r) => r?.payload?.val?.[0] === " ");
    const submit = pupil.locator("#task-" + hw.id + " [data-hw-submit]").first();
    assert(await submit.isDisabled());
    await box.fill("I has a plan.");
    await box.blur();
    await until(answer, (r) => r?.payload?.val?.[0] === "I has a plan.");
    await submit.click();
    await until(answer, (r) => r?.status === "NEEDS_REVIEW" && !r.payload.hwDraft);
    console.log("PASS homework long text, empty, draft, explicit submit");
    {
      const response = () => db.answer.findFirst({ where: { lessonInstanceId: homework.id, taskId: mark.id } });
      const box = slot(pupil, mark);
      await box.fill("First write, then highlight.");
      await box.blur();
      await until(response, (a) => a?.payload?.hwDraft);
      const submit = pupil.locator("#task-" + mark.id + " [data-hw-submit]").first();
      assert(await submit.isDisabled());
      await pupil
        .locator("#task-" + mark.id + " [data-w]")
        .first()
        .press("Enter");
      const selected = await until(response, (a) => Object.values(a?.payload?.sel ?? {}).some(Boolean));
      console.log("PASS saved colour", JSON.stringify(selected.payload.sel));
      await submit.click();
      await until(response, (a) => a?.status === "NEEDS_REVIEW");
      console.log("PASS mandatory highlight then submit");
    }
    await p.goto("/homework/" + homework.id + "?edit=" + hw.id);
    await button("Проверить ошибки с ИИ").click();
    await button("Отклонить").click();
    assert.equal((await answer()).teacherReview, null);
    console.log("PASS homework mock suggestions stay unpublished");
    const act = (page, data) => page.request.post(base + "/api/class/" + homework.id + "/act", { data });
    const snapshot = await answer();
    assert(!(await act(pupil, { type: "hwRemove", taskId: hw.id })).ok());
    assert((await act(p, { type: "hwRemove", taskId: hw.id })).ok());
    assert(
      !(await act(pupil, { type: "answer", homework: true, taskId: hw.id, key: "val", value: { 0: "stale" } })).ok(),
    );
    assert((await act(p, { type: "hw", on: true, taskId: hw.id })).ok());
    assert.deepEqual((await answer()).payload, snapshot.payload);
    assert((await act(p, { type: "hwAgain", generation: 0, taskId: hw.id, value: snapshot.payload })).ok());
    const renewed = await answer();
    assert.deepEqual(renewed.payload, {});
    assert.equal(renewed.status, "DRAFT");
    const after = await db.lessonInstance.findUniqueOrThrow({ where: { id: homework.id } });
    assert.deepEqual(after.live.homeworkWritingV1.history[hw.id][0].answer.payload, snapshot.payload);
    console.log("PASS assignment permissions, withdrawal, stale write blocked, reissue retains history");
    await p.goto("/builder/" + l.id);
    await edit();
    await toggle.evaluate((el) => el.click());
    await button("Сохранить задание", modal()).click();
    await modal().locator(".alert").first().waitFor({ timeout: 5000 });
    assert((await taskRows(l.id))[0].options.answer);
    assert.equal((await saved(rows[0])).payload.val[0], "I has a plan.");
    console.log("PASS used material protected");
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
