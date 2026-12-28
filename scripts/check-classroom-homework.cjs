const assert = require("node:assert/strict");
// Run only with a disposable local DB, local uploads and the isolated app from the runbook.
const { chromium } = require("playwright");
const { PrismaClient } = require("@prisma/client");
const { createHash, randomUUID } = require("node:crypto");
const db = new PrismaClient();
const baseURL = process.env.HOMEWORK_PRIORITY_READ_ONLY === "1" ? "http://127.0.0.1:3395" : "http://127.0.0.1:3394",
  day = (n) => new Date(Date.now() + n * 86400000);
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const btn = (p, name) => p.getByRole("button", { name, exact: typeof name === "string" }).first();
const click = async (p, name) => btn(p, name).click();
const choosePriority = async (d, name, value) =>
  d.getByRole("button", { name: `${name} · ${value}`, exact: true }).click();
const text = (p, name) => p.getByText(name, { exact: true }).first();

const fit = async (p) => assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
const dialog = (p) => p.locator('[role="dialog"]:visible,dialog[open]:visible').last();

async function run(test) {
  const key = randomUUID(),
    errors = [],
    created = [];
  let browser, owner;
  const url = new URL(process.env.DATABASE_URL);
  assert(!url.searchParams.has("host") && !url.searchParams.has("hostaddr"));
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert.equal(process.env.AI_PROVIDER, "mock");
  try {
    assert.equal(new URL(process.env.DATABASE_URL).pathname, "/homework_synthetic");
    assert.equal(new URL(process.env.DATABASE_URL).hostname, "127.0.0.1");
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_BIN,
      headless: true,
      args: [
        "--no-sandbox",
        ...(test === "voice-filter" ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] : []),
      ],
    });
    const user = async (name, teacher = false, lang = "RU", narrow = false) => {
      const token = randomUUID();
      const record = await db.user.create({
        data: {
          name,
          email: key + name + "@example.test",
          lang,
          role: teacher ? "TEACHER" : "STUDENT",
          sessions: { create: { tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: day(1) } },
          ...(teacher ? { teacherProfile: { create: { trialUntil: day(8) } } } : {}),
        },
      });
      created.push(record.id);
      if (teacher) owner = record.id;
      const ctx = await browser.newContext({
        baseURL,
        viewport: narrow ? { width: 390, height: 844 } : { width: 1400, height: 850 },
        locale: lang === "RU" ? "ru-RU" : "en-GB",
        hasTouch: narrow,
        isMobile: narrow,
      });
      await ctx.addCookies([{ name: "vo_session", value: token, url: baseURL }]);
      await ctx.route("**/*", (r) => (new URL(r.request().url()).origin === baseURL ? r.continue() : r.abort()));
      const page = await ctx.newPage();
      page.setDefaultTimeout(12000);
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("dialog", (d) => d.accept());
      return { page, id: record.id };
    };
    const { page: t, id: teacherId } = await user("Tutor", true);
    const { page: a, id: uid } = await user("Alex"),
      { page: b, id: uidb } = await user("Ben", false, "EN", true);
    const group = await db.group.create({ data: { teacherId, title: "Demo group" } });
    const pupil = (name, userId) =>
      db.student.create({
        data: { name, userId, teacherId, status: "ACTIVE", groups: { create: { groupId: group.id } } },
      });
    const A = await pupil("Alex", uid),
      B = await pupil("Ben", uidb);
    const course = await db.course.create({ data: { teacherId, title: "Demo course" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Demo unit" } });
    const lesson = async (title) => (await db.lessonTemplate.create({ data: { unitId: unit.id, title } })).id;
    const templateId = await lesson("Unit one"),
      nextId = await lesson("Unit two");
    let order = 0;
    const task = async (title, type, content, section = "homework", tpl = templateId) =>
      (await db.task.create({ data: { templateId: tpl, title, type, content, section, order: order++ } })).id;
    const gap = await task("First", "gap", "Read [one].\nRead [two]."),
      trans = await task("Second", "translate", "Line one → Line\nLine two → Other"),
      speech = await task("Third", "record", "Describe the picture."),
      four = await task("Fourth", "gap", "Question [example]."),
      five = await task("Fifth", "gap", "Question [more].", "lesson");
    await task("Reading", "text", "Reading. ".repeat(120), "lesson", nextId);
    const ids = [gap, trans, speech];
    const add = async (studentId, grouped = true, future = false) =>
      (
        await db.lessonInstance.create({
          data: {
            teacherId,
            studentId,
            templateId: future ? nextId : templateId,
            ...(grouped ? { slotId: future ? "future" + key : key, groupId: group.id } : {}),
            status: future ? "PLANNED" : "DONE",
            startsAt: day(future ? 2 : grouped ? -2 : -3),
            ...(!future
              ? {
                  live: {
                    private539: "NOTPUBLIC539",
                    homeworkBatchesV1: [{ id: key, taskIds: ids, issuedAt: day(-2).toISOString() }],
                  },
                  homework: { create: { taskIds: ids, manual: true } },
                }
              : {}),
          },
        })
      ).id;
    const la = await add(A.id),
      lb = await add(B.id),
      na = await add(A.id, true, true),
      nb = await add(B.id, true, true),
      solo = await add(A.id, false);
    const open = async (p, id, tab = "homework") => {
      const res = await p.goto("/class/" + id + "?tab=" + tab + "&err=0", { waitUntil: "domcontentloaded" });
      assert.equal(res.status(), 200);
      assert(!(await res.text()).includes("NOTPUBLIC539"));
      await p.waitForTimeout(600);
      await fit(p);
    };
    const card = (p, id) => p.locator("#task-" + id);
    const act = async (p, type, fn, expected = 200) => {
      const wait = p.waitForResponse((r) => r.url().endsWith("/act") && r.request().postDataJSON().type === type);
      await fn();
      const r = await wait;
      assert.equal(r.status(), expected, type + " status " + r.status());
      await p.waitForTimeout(600);
    };
    const current = async (id) =>
      await db.lessonInstance.findUnique({ where: { id }, include: { homework: true, answers: true } });
    if (["short", "short-conflict", "short-fast"].includes(test)) {
      assert.equal(process.env.HOMEWORK_P3_STUDY_HISTORY, "on");
      const { syncHomeworkSeries, loadHomeworkEvidence } = require("../src/lib/homework-evidence");
      const { observedHomeworkReport } = require("../src/lib/roadmap/homework-report-source");
      const issued = new Date(Date.now() - 3_600_000);
      const batch = issued.toISOString();
      await db.homework.delete({ where: { lessonInstanceId: solo } });
      await db.lessonInstance.update({
        where: { id: la },
        data: { live: { homeworkBatchesV1: [{ id: batch, issuedAt: batch, taskIds: ids }] } },
      });
      await db.$transaction((tx) => syncHomeworkSeries(tx, la, issued));
      const history = async () => {
        const owner = await db.user.findUniqueOrThrow({ where: { id: uid }, select: { notify: true } });
        return Object.values(owner.notify?.homeworkPlanMetricsV1?.history ?? {}).filter(
          (entry) => entry.kind === "short" && entry.lessonId === la,
        );
      };
      const waitForCount = async (count, opened = false) => {
        for (let i = 0; i < 80; i++) {
          const entries = await history();
          if (entries.length === count && (!opened || entries.filter((e) => e.openedAt).length === count)) return;
          await sleep(100);
        }
        assert.fail("Short-session history was not confirmed");
      };
      const productive = async () => {
        const result = await observedHomeworkReport(teacherId, [{ id: A.id, userId: uid }],
          { from: +issued - 1000, to: Date.now() + 16 * 60_000 }, {});
        return result?.sessions?.productive;
      };
      const edit = async (page, taskId, index, value, linked, status = 200) => {
        const wait = page.waitForResponse((response) => {
          if (!response.url().endsWith("/act")) return false;
          const body = response.request().postDataJSON();
          return body.type === "answer" && body.taskId === taskId && body.key === "val";
        });
        await card(page, taskId).locator(taskId === gap ? ".tk-gapw input" : ".tk-line").nth(index).fill(value);
        const response = await wait;
        assert.equal(response.status(), status, "answer status " + response.status());
        assert.equal(!!response.request().postDataJSON().shortExposure, linked);
        await sleep(650);
      };
      const ordinary = await a.context().newPage();
      await open(ordinary, la);
      await open(a, la);
      await click(a, "Что я могу сделать сейчас?");
      await click(a, "5 минут");
      await waitForCount(1);
      const panel = a.locator("section").filter({ has: btn(a, "5 минут") }).last();
      if (test === "short-fast") {
        await a.reload();
        await panel.locator("button.primary").first().waitFor();
        assert.equal((await history()).length, 1);
        assert.equal((await history())[0].openedAt, undefined);
        let delayed = false, delayedRestore = false;
        await a.route("**/class/**", async route => {
          const request = route.request();
          if (request.headers()["next-action"] && request.postData()?.includes('"filter"')) {
            delayedRestore = true;
            await sleep(550);
          }
          if (request.headers()["next-action"] && request.postData()?.includes('"open"')) {
            delayed = true;
            await sleep(350);
          }
          await route.continue();
        });
        await panel.locator("button.primary").first().click();
        await edit(a, gap, 0, "immediate", true);
        assert(delayed && delayedRestore);
        assert.equal((await history()).filter(e => e.openedAt).length, 1);
        assert.equal(await productive(), 1);
        await a.goto("/student");
        const link = a.locator('a.primary[href*="' + la + '"]').first();
        await link.click();
        await a.waitForURL("**/class/" + la + "?**");
        const step = new URL(a.url()).hash.slice(6);
        await edit(a, step, 0, "immediate from dashboard", true);
        assert.equal(await productive(), 2);
        await a.goto("/student");
        let slowFilter = false;
        await a.route("**/student", async route => {
          const request = route.request();
          if (request.headers()["next-action"] && request.postData()?.includes('"filter"')) {
            slowFilter = true;
            await sleep(450);
          }
          await route.continue();
        });
        await click(a, "10 минут");
        await link.click();
        await a.waitForURL("**/class/" + la + "?**");
        assert(slowFilter);
        await edit(a, new URL(a.url()).hash.slice(6), 0, "after slow filter", true);
        assert.equal(await productive(), 3);
        await click(a, "15 минут");
        await panel.locator("button.primary").first().click();
        await edit(a, new URL(a.url()).hash.slice(6), 0, "immediate in class", true);
        assert.equal(await productive(), 4);
        assert.deepEqual(errors, []);
        console.log("Short practice: restored filters, explicit click, delayed opening and immediate edit OK");
        return;
      }
      await panel.locator("button.primary").first().click();
      await waitForCount(1, true);
      await edit(ordinary, trans, 0, "ordinary", false);
      if (test === "short-conflict") {
        await edit(ordinary, gap, 0, "other-tab", false);
        assert.equal(await productive(), 0);
        await edit(a, gap, 0, "stale", true, 409);
        assert.equal(await productive(), 0);
        const saved = (await current(la)).answers.find((answer) => answer.taskId === gap);
        assert(Object.values(saved.payload.val).includes("other-tab"));
        assert.deepEqual(errors, []);
        console.log("Short practice: same exercise, concurrent ordinary tab and rejected stale save OK");
        return;
      }
      assert.equal(await productive(), 0);
      await edit(a, gap, 0, "one", true);
      assert.equal(await productive(), 1);
      await edit(a, gap, 0, "once", true);
      const evidence = await loadHomeworkEvidence(db, { id: teacherId, role: "TEACHER" }, [la, lb]);
      assert.equal(evidence.facts.filter((fact) => fact.shortSessionId).length, 1);
      assert(!(JSON.stringify((await current(la)).live).includes((await history())[0].id.slice(6))));
      await click(a, "Показать всё");
      await edit(a, gap, 0, "reset", false);
      await ordinary.close();
      await a.goto("/student");
      const dashboard = a.locator("section").filter({ has: a.locator('a[href*="' + la + '"]') });
      await click(a, "Что я могу сделать сейчас?");
      await click(a, "5 минут");
      await waitForCount(2);
      await dashboard.locator('a.primary[href*="' + la + '"]').first().click();
      await a.waitForURL("**/class/" + la + "?**");
      await waitForCount(2, true);
      assert(!new URL(a.url()).searchParams.has("short"));
      assert(!a.url().includes((await history())[1].id.slice(6)));
      const step = new URL(a.url()).hash.slice(6);
      await edit(a, step, 0, "from-dashboard", true);
      assert.equal(await productive(), 2);
      await a.reload();
      await edit(a, step, 0, "after-reload", false);
      assert.equal(await productive(), 2);
      console.log("Short practice: ordinary tab, class, single credit, reset, dashboard, reload and report OK");
    }
    // Match the visible text and the live region, including separators and a zero numerator.
    const practice = async (page, expected) => {
      const summary = page.locator('section > [aria-live="polite"]').filter({ hasText: /Optional practice|Дополнительная практика/ });
      await summary.waitFor();
      const line = summary.locator(".small.muted");
      // A group change arrives via SSE after the teacher receives the HTTP confirmation.
      await summary.getByText(expected, { exact: true }).waitFor();
      assert.equal(await line.innerText(), expected);
      assert((await summary.ariaSnapshot()).includes(expected));
      assert(!/0\s*\/\s*0\b/.test(await summary.textContent()));
      await fit(page);
    };
    if (test === "focus") {
      const field = (id, selector) => card(a, id).locator(selector).nth(1);
      const gapField = field(gap, ".tk-gapw input");
      const translation = field(trans, ".tk-line");
      const focused = async (target) => {
        await target.waitFor();
        await a.waitForFunction(el => el === document.activeElement, await target.elementHandle());
      };
      await a.goto("/class/" + la + "?tab=homework&err=0&generation=0&batch=" + key + "&item=2#task-" + gap,
        { waitUntil: "domcontentloaded" });
      await focused(gapField);
      const follow = (id) => a.evaluate(taskId => { location.hash = "task-" + taskId; }, id);
      await follow(trans);
      await focused(translation);
      await card(a, gap).locator("xpath=ancestor::section[1]").locator("header button[aria-expanded]").first().click();
      assert(!(await gapField.isVisible()));
      assert(await a.evaluate(id => location.hash === "#task-" + id, trans));
      await follow(gap);
      await focused(gapField);
      await click(a, "Выполненные · 0");
      assert(!(await translation.isVisible()));
      await follow(trans);
      await focused(translation);
      assert.equal((await current(la)).answers.length, 0);
      console.log("G02 fragment navigation OK");
    }
    if (test === "practice") {
      await b.context().addCookies([{ name: "lang", value: "en", url: baseURL }]);
      const bad = await task("Invalid", "gap", "No fields.");
      const material = await task("Reading", "text", "Read.");
      const optional = await task("Practice", "gap", "Go [home].");
      // Use distinct assignments. Never manufacture an Answer for a material or blocked task.
      for (const [page, studentId, en] of [[a, A.id, false], [b, B.id, true]]) {
        const rec = en ? "Recommended" : "Рекомендуется";
        const extra = en ? "Extra practice" : "Дополнительно";
        const ready = en ? "You’re ready for class." : "К уроку всё готово.";
        const voluntary = en ? "Optional practice" : "Практика по желанию";
        const blocked = en ? "Teacher needs to check the task" : "Преподавателю нужно проверить задание";
        const cases = [
          // ID, required, recommended, extra, checked, expected practice row
          ["C01", [gap], [trans], [], [gap], rec + " · 0/1"],
          ["C02", [gap], [], [trans], [gap], extra + " · 0/1"],
          ["C03", [gap, speech], [trans], [four, optional], [gap, four], rec + " · 0/1 · " + extra + " · 1/2"],
          ["C04", [gap, trans], [], [], [], null],
          ["C05", [], [gap, trans], [], [], rec + " · 0/2"],
          ["C06", [], [], [gap], [gap], extra + " · 1/1"],
          ["C07-words", [], [], [], [], null],
          ["C07-material", [material], [], [], [], null],
          ["C07-empty", [], [], [], [], null],
          ["C07-blocked", [bad], [], [], [], null],
          ["C08", [gap, bad], [trans], [], [gap], rec + " · 0/1"],
          ["C09", [gap], [trans], [speech], [gap], rec + " · 0/1 · " + extra + " · 0/1"],
        ];
        for (const [id, required, recommended, more, checked, line] of cases) {
          const taskIds = [...required, ...recommended, ...more];
          const batch = randomUUID();
          const priorities = Object.fromEntries([...recommended, ...more].map(taskId => [
            taskId + ":0", [{ priority: recommended.includes(taskId) ? "recommended" : "extra",
              version: 1, batch, at: +day(-1), due: null }],
          ]));
          const l = await db.lessonInstance.create({ data: {
            studentId, teacherId, templateId, status: "DONE", startsAt: day(-1),
            live: { homeworkPrioritiesV1: priorities,
              homeworkBatchesV1: taskIds.length ? [{ id: batch, taskIds, issuedAt: day(-1).toISOString() }] : [] },
            homework: { create: { taskIds, manual: true, wordTraining: id === "C07-words" ? ["new"] : [] } },
            answers: { create: checked.map(taskId => ({
              studentId, taskId, status: "AUTO_CHECKED", payload: { checked: true,
                val: taskId === four ? { "0:1": "example" } : id === "C09" ? { "0:1": "one" } : { "0:1": "one", "1:1": "two" } },
            })) },
          } });
          await open(page, l.id);
          const verify = async () => {
            if (line) await practice(page, line);
            const content = await page.locator("body").innerText();
            assert(!/\b0\s*\/\s*0\b/.test(content));
            assert.equal(content.includes(ready), ["C01", "C02", "C09"].includes(id));
            assert.equal(content.includes(blocked), required.includes(bad));
            if (!line) assert(!content.includes(en ? "Optional practice —" : "Дополнительная практика —"));
            if (id.startsWith("C07")) {
              assert.equal(content.includes(en ? "Practise the lesson words" : "Повторить слова урока"), id === "C07-words");
              assert.equal(content.includes(en ? "No homework yet." : "Домашки пока нет."), id === "C07-empty");
              if (id === "C07-material") assert(await card(page, material).isVisible());
            }
            if (id === "C04") await text(page, en ? "0 of 2 complete · 2 left" : "Выполнено 0 из 2 · Осталось 2").waitFor();
            if (id === "C05" || id === "C06") {
              await text(page, voluntary).waitFor();
              assert(!content.includes(en ? "For class —" : "К уроку —"));
            }
            if (id === "C03") {
              await text(page, en ? "For class — 1 of 2" : "К уроку — 1 из 2").waitFor();
              await text(page, en ? "Optional practice — 1 of 3" : "Дополнительная практика — 1 из 3").waitFor();
              await btn(page, en ? "Remaining · 1" : "Осталось · 1").waitFor();
            }
            if (id === "C01" || id === "C02") {
              await text(page, en ? "For class — 1 of 1" : "К уроку — 1 из 1").waitFor();
              await btn(page, en ? "My lessons" : "К моим урокам").waitFor();
              await btn(page, en ? "Continue practice" : "Продолжить практику").waitFor();
            }
            if (id === "C09") {
              await text(page, en ? "Checked · Skipped 1" : "Проверено · пропущено 1").waitFor();
              await btn(page, en ? "Remaining · 0" : "Осталось · 0").waitFor();
              assert(content.includes(en ? "Two optional exercises" : "Осталось два упражнения по желанию"));
            }
          };
          for (const width of ["C01", "C02", "C03"].includes(id) ? [360, 390, 768, 1400] : [390]) {
            await page.setViewportSize({ width, height: 844 });
            await verify();
          }
          await page.reload({ waitUntil: "domcontentloaded" });
          await verify();
          console.log(id, en ? "EN" : "RU", "OK");
        }
      }
    }
    if (test === "group") {
      await b.context().addCookies([{ name: "lang", value: "en", url: baseURL }]);
      await open(t, la);
      const priority = async (id, who, value, extra = [], context = t) => {
        const p = context;
        await click(p, "Приоритет упражнений");
        const d = dialog(p);
        if (who) await d.locator("select").selectOption({ label: who });
        else await d.locator("select").selectOption({ index: 0 });
        for (const name of [id, ...extra]) await choosePriority(d, name, value);
        await fit(p);
        if (id === "Second")
          assert((await d.innerText()).includes(value === "Обязательно" ? "появится ещё одно" : "останется доступно"));
        await act(p, "hwGroupPriority", () => click(d, "Сохранить приоритет"));
      };
      await open(b, lb);
      await priority("Second", "Ben", "Дополнительно");
      await practice(b, "Extra practice · 0/1");
      await open(a, la);
      await priority("Second", null, "Рекомендуется", ["Third"]);
      await practice(a, "Рекомендуется · 0/2");
      await practice(b, "Recommended · 0/1 · Extra practice · 0/1");
      const category = async (id, task) => (await current(id)).live.homeworkPrioritiesV1[task + ":0"].at(-1).priority;
      assert.equal(await category(la, trans), "recommended");
      assert.equal(await category(lb, trans), "extra");
      await priority("Second", "Alex", "Обязательно");
      await practice(a, "Рекомендуется · 0/1");
      await a.reload({ waitUntil: "domcontentloaded" });
      await practice(a, "Рекомендуется · 0/1");
      await priority("Second", "Alex", "Рекомендуется");
      await click(t, "Подготовленные задания");
      await priority("Fourth", null, "Дополнительно");
      assert(!(await current(la)).homework.extraTaskIds.includes(four));
      await act(t, "hw", () => click(t, /^Задать · Alex, Ben|^Задать · Ben, Alex/));
      for (const id of [la, lb]) {
        const l = await current(id);
        assert(l.homework.extraTaskIds.includes(four));
        assert.notEqual(l.live.homeworkPrioritiesV1[four + ":0"].at(-1).batch, "prepared");
      }

      await t.getByRole("button", { name: "Кому задать", exact: true }).last().click();
      await act(t, "hw", () => click(t, /^Убрать · Ben$/));
      assert(!(await current(lb)).homework.extraTaskIds.includes(four));
      await act(t, "hw", () => click(t, "Убрать · Alex"));
      await act(t, "hw", () => click(t, "Задать · Alex"));
      assert((await current(la)).homework.extraTaskIds.includes(four));
      assert(!(await current(lb)).homework.extraTaskIds.includes(four));
      await open(t, la, "lesson");
      await act(t, "hw", () => click(t, /^Задать · (Alex, Ben|Ben, Alex)/));
      assert((await current(lb)).homework.extraTaskIds.includes(five));
      console.log("06-01/02 OK");
    }
    if (test === "discussion") {
      await open(t, la);
      await click(card(t, trans), "Другие действия задания");
      await click(t, "Связать со следующим уроком");
      await dialog(t).locator("textarea").fill("Goal539");
      await dialog(t).locator("label").filter({ hasText: "First" }).locator("input").check();
      await click(dialog(t), "Сохранить");
      await dialog(t).waitFor({ state: "hidden" });
      await sleep(600);
      await open(a, la);
      assert.equal((await a.locator("body").innerText()).split("Goal539").length, 3);
      const ask = async (id, question) => {
        await click(card(a, id), "Разобрать с преподавателем");
        if (id === trans) await dialog(a).locator("select").selectOption("2");
        if (question) await dialog(a).locator("textarea").fill(question);
        await click(dialog(a), question ? "Отправить вопрос" : "Отметить для разбора");
        await text(card(a, id), "Отмечено для разбора").waitFor();
      };
      await ask(trans, "Question539");
      assert.equal((await current(la)).answers.length, 0);
      const wav = Buffer.alloc(8044);
      wav.write("RIFF");
      wav.writeUInt32LE(wav.length - 8, 4);
      wav.write("WAVEfmt ", 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8000, 24);
      wav.writeUInt32LE(16000, 28);
      wav.writeUInt16LE(2, 32);
      wav.writeUInt16LE(16, 34);
      wav.write("data", 36);
      wav.writeUInt32LE(wav.length - 44, 40);
      const rec = await a.request.post("/api/class/" + la + "/recording/" + speech, {
        multipart: { file: { name: "example.wav", mimeType: "audio/wav", buffer: wav }, generation: "0" },
      });
      assert.equal(rec.status(), 200);
      await a.reload();
      await sleep(550);
      await act(a, "hwSubmit", () => click(card(a, speech), "Отправить учителю"));
      await ask(speech, "");
      const l = await current(la);
      const topic = l.live.homeworkWritingV1.lessonDiscussionV1.find((t) => t.taskId === speech);
      const audioRoute = "/api/class/" + la + "/lesson-discussion?audio=" + topic.id;
      assert.equal((await t.request.get(audioRoute)).status(), 200);
      assert.equal((await b.request.get(audioRoute)).status(), 404);
      const noLeak = async (url) => {
        const res = await b.request.get(url);
        assert.equal(res.status(), 200);
        assert(!/Goal539|Question539|NOTPUBLIC539|lessonDiscussionV1|private\/class-recordings/.test(await res.text()));
      };
      await noLeak("/class/" + lb + "?tab=homework");
      // #665: a scheduled future meeting alone does not grant access.
      assert.equal((await b.request.get("/class/" + nb)).status(), 404);
      await db.materialAccess.create({ data: { studentId: B.id, templateId: nextId, source: "manual" } });
      await open(b, nb, "lesson");
      await open(t, na, "lesson");
      const initial = await t.evaluate(() => [window.scrollY, document.querySelector("main").scrollTop]);
      await click(t, /^Разобрать на уроке/);
      await click(dialog(t), /Question539/);
      await text(dialog(t), "Ответ ученика").waitFor();
      assert((await dialog(t).innerText()).includes("№ 2"));
      await click(dialog(t), "Оставить на потом");
      await sleep(350);
      assert.deepEqual(await t.evaluate(() => [window.scrollY, document.querySelector("main").scrollTop]), initial);
      await click(t, /^Разобрать на уроке/);
      await click(dialog(t), /Third/);
      const audio = dialog(t).locator("audio");
      await audio.evaluate(async (el) => {
        await el.play();
      });
      await sleep(120);
      assert(await audio.evaluate((el) => el.currentTime > 0));
      await click(dialog(t), "Разобрали");
      await sleep(550);
      assert.equal((await current(la)).live.homeworkWritingV1.lessonDiscussionV1.filter((x) => x.resolved).length, 1);
      assert.deepEqual(
        (await current(la)).answers.map((a) => [a.id, a.status, a.shownToStudent]),
        l.answers.map((a) => [a.id, a.status, a.shownToStudent]),
      );
      assert.equal((await t.request.get(audioRoute)).status(), 404);
      assert(!/Goal539|Question539/.test(await b.locator("body").innerText()));
      assert.equal(new URL(b.url()).pathname, "/class/" + nb);
      console.log("06-07/08/09 OK");
    }
    if (test === "student") {
      await open(t, solo);
      await click(t, "Приоритет упражнений");
      for (const name of ["Second", "Third"]) await choosePriority(dialog(t), name, "Рекомендуется");
      await act(t, "hwGroupPriority", () => click(dialog(t), "Сохранить приоритет"));
      await open(a, solo);
      await text(a, "К уроку — 0 из 1").waitFor();
      const c = card(a, gap),
        inputs = c.locator(".tk-gapw input");
      let delayed = false,
        start,
        unlock,
        count = 0;
      const ready = new Promise((r) => (start = r)),
        gate = new Promise((r) => (unlock = r));
      await a.route("**/act", async (r) => {
        const body = r.request().postDataJSON();
        if (body?.type === "answer" && body.taskId === gap) {
          if (body.key === "checked") count++;
          if (body.key === "val" && !delayed) {
            delayed = true;
            const res = await r.fetch();
            start();
            await gate;
            return r.fulfill({ response: res });
          }
        }
        await r.continue();
      });
      await inputs.first().fill("one");
      await inputs.last().fill("two");
      await Promise.race([ready, sleep(2000)]);
      assert(delayed);
      assert(await inputs.last().evaluate((x) => x === document.activeElement));
      const check = btn(c, "Проверить");
      await check.scrollIntoViewIfNeeded();
      const rect = await check.boundingBox();
      await a.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await a.mouse.down();
      unlock();
      await sleep(1150);
      const updated = await check.boundingBox();
      assert(Math.abs(updated.y - rect.y) < rect.height / 2);
      await a.mouse.up();
      await sleep(1500);
      assert.equal(count, 1);
      const result = (await current(solo)).answers.filter((ans) => ans.taskId === gap);
      assert.equal(result.length, 1);
      assert(result[0].payload.checked);
      await a.reload();
      await text(a, "К уроку всё готово.").waitFor();
      assert((await a.locator("body").innerText()).includes("Осталось два упражнения по желанию"));
      await click(a, "Продолжить практику");
      await sleep(500);
      assert(await card(a, trans).evaluate((el) => el.contains(document.activeElement)));
      await click(a, "К моим урокам");
      await a.waitForURL("**/student/lessons");
      console.log("06-03/05 OK");
    }
    if (test === "plan") {
      await open(a, la);
      const c = card(a, trans);
      const input = c.locator(".tk-line").first();
      await input.fill("SYNTHETIC_539");
      await click(a, "Что я могу сделать сейчас?");
      await click(a, "Без микрофона");
      await click(a, "Только письменные");
      assert.equal(await input.inputValue(), "SYNTHETIC_539");
      await click(c, "Вернуться позже");
      await click(dialog(a), "Добавить в расписание");
      await btn(dialog(a), "Перенести").waitFor();
      await click(dialog(a), "Close");
      await sleep(300);
      assert.equal(await input.inputValue(), "SYNTHETIC_539");
      await click(a, "Урок");
      await text(a, "На сегодня всё?").waitFor();
      await click(dialog(a), "Выйти");
      await sleep(450);
      await open(a, la);
      assert.equal(await input.inputValue(), "SYNTHETIC_539");
      assert.equal(await db.studySlot.count({ where: { studentId: A.id } }), 1);
      const saved = (await current(la)).answers.find((v) => v.taskId === trans);
      assert(saved && !saved.payload.checked && !saved.shownToStudent);
      await open(b, lb);
      await click(b, "EN");
      await sleep(850);
      await click(b, "What can I do now?");
      await click(b, "No sound");
      await fit(b);
      await click(card(b, trans), "Discuss with teacher");
      await fit(b);
      await click(dialog(b), "Flag for discussion");
      await text(card(b, trans), "Flagged for discussion").waitFor();
      assert.equal((await current(lb)).answers.length, 0);
      console.log("06-04/06 mobile and desktop OK");
    }
    if (test === "edge") {
      await open(b, lb);
      const c = card(b, gap);
      await c.locator(".tk-gapw input").first().fill("one");
      await click(c, "Проверить");
      await sleep(1800);
      await b.reload();
      await text(b, /Пропущено|пропуск/).waitFor();
      assert((await current(lb)).answers.find((x) => x.taskId === gap).payload.checked);
      await open(t, lb);
      await click(t, "Приоритет упражнений");
      await dialog(t).locator("select").selectOption({ label: "Ben" });
      for (const name of ["First", "Second", "Third"]) await choosePriority(dialog(t), name, "Дополнительно");
      await act(t, "hwGroupPriority", () => click(dialog(t), "Сохранить приоритет"));
      await text(b, "Практика по желанию").waitFor();
      assert(!(await b.locator("body").innerText()).includes("К уроку всё готово"));
      await fit(b);
      console.log("06-03/04 skips and practice only OK");
    }
    if (test === "finish") {
      await db.lessonInstance.updateMany({ where: { id: { in: [la, lb] } }, data: { status: "PLANNED" } });
      await open(t, la);
      await click(t, "Подготовленные задания");
      await click(t, "Приоритет упражнений");
      await choosePriority(dialog(t), "Fourth", "Дополнительно");
      await act(t, "hwGroupPriority", () => click(dialog(t), "Сохранить приоритет"));
      await t.getByRole("button", { name: "Кому задать", exact: true }).last().click();
      await act(t, "hw", () => click(t, /^Задать · Ben$/));
      await t.getByRole("button", { name: "Кому задать", exact: true }).last().click();
      await act(t, "hw", () => click(t, /^Убрать · Ben/));
      await click(t, "Завершить урок");
      await dialog(t)
        .getByText(/Задать и заготовки/)
        .click();
      const preview = await dialog(t).innerText();
      assert(preview.includes("Alex ·") && preview.includes("Ben ·") && preview.includes("Дополнительно — 1"));
      // Builder changed the set after the preview, without changing templateId.
      const late = await task("Late", "gap", "A [gap].");
      await act(t, "finish", () => click(dialog(t), "Завершить урок"), 409);
      for (const lid of [la, lb]) {
        const row = await current(lid);
        assert.equal(row.status, "PLANNED");
        assert(!row.homework.extraTaskIds.includes(four) && !row.homework.extraTaskIds.includes(late));
      }
      await db.task.delete({ where: { id: late } });
      await db.lessonInstance.updateMany({ where: { id: { in: [la, lb] } }, data: { templateId: nextId } });
      await act(t, "finish", () => click(dialog(t), "Завершить урок"), 409);
      for (const lid of [la, lb]) assert.equal((await current(lid)).status, "PLANNED");
      await db.lessonInstance.updateMany({ where: { id: { in: [la, lb] } }, data: { templateId } });
      // Another tab refreshed this open dialog before the final click.
      const currentTask = await task("Change after preview", "gap", "Another [gap].");
      const reload = await t.request.post("/api/class/" + la + "/act", { data: { type: "reload" } });
      assert.equal(reload.status(), 200);
      await btn(dialog(t), "Подтвердить новую сводку").waitFor();
      assert(await btn(dialog(t), "Завершить урок").isDisabled());
      for (const lid of [la, lb]) assert.equal((await current(lid)).status, "PLANNED");
      await click(dialog(t), "Подтвердить новую сводку");
      await act(t, "finish", () => click(dialog(t), "Завершить урок"));
      for (const lid of [la, lb]) assert((await current(lid)).homework.extraTaskIds.includes(currentTask));
      const first = await current(la),
        second = await current(lb);
      assert.equal(first.status, "DONE");
      assert.equal(second.status, "DONE");
      assert(first.homework.extraTaskIds.includes(four));
      assert(!second.homework.extraTaskIds.includes(four));
      assert.notEqual(first.live.homeworkPrioritiesV1[four + ":0"].at(-1).batch, "prepared");
      console.log("06-01 finish OK");
    }

    if (test === "cancelledHost") {
      // The first row supplies the shared template, but only the other member attends.
      assert(la < lb);
      await db.lessonInstance.update({ where: { id: la }, data: { status: "CANCELLED" } });
      await db.lessonInstance.update({ where: { id: lb }, data: { status: "PLANNED" } });
      await open(t, lb);
      await click(t, "Завершить урок");
      await dialog(t)
        .getByText(/Задать и заготовки/)
        .click();
      assert(!(await dialog(t).innerText()).includes("Alex ·"));
      await act(t, "finish", () => click(dialog(t), "Завершить урок"));
      assert.equal((await current(la)).status, "CANCELLED");
      assert(!(await current(la)).homework.extraTaskIds.includes(four));
      assert.equal((await current(lb)).status, "DONE");
      assert((await current(lb)).homework.extraTaskIds.includes(four));
      console.log("06-01 cancelled host OK");
    }
    if (test === "readonly") {
      await open(t, la);
      await click(t, "Подготовленные задания");
      assert.equal(await btn(t, "Приоритет упражнений").count(), 0);
      await act(t, "hw", () => click(t, /^Задать · (Alex, Ben|Ben, Alex)/));
      await t.getByRole("button", { name: "Кому задать", exact: true }).last().click();
      await act(t, "hw", () => click(t, /^Убрать · Ben$/));
      await act(t, "hw", () => click(t, "Убрать · Alex"));
      await act(t, "hw", () => click(t, "Задать · Alex"));
      assert((await current(la)).homework.extraTaskIds.includes(four));
      assert(!(await current(lb)).homework.extraTaskIds.includes(four));
      console.log("06-01 read-only OK");
    }
    if (test === "otherDraft") {
      await open(a, la);
      await a.route("**/act", async (route) => {
        const body = route.request().postDataJSON();
        if (body.type === "answer" && body.taskId === gap)
          return route.fulfill({ status: 409, json: { ok: false, error: "stale field" } });
        await route.continue();
      });
      const first = card(a, gap).locator(".tk-gapw input").first();
      await act(a, "answer", () => first.fill("local"), 409);
      await click(card(a, trans), "Разобрать с преподавателем");
      await click(dialog(a), "Отметить для разбора");
      await text(card(a, trans), "Отмечено для разбора").waitFor();
      assert.equal(await first.inputValue(), "local");
      assert(!(await current(la)).answers.some((ans) => ans.taskId === trans));
      console.log("06-07 unrelated unsaved field OK");
    }
    if (test === "stale-draft") {
      const field = (page) => card(page, gap).locator(".tk-gapw input").first();
      const copy = (page) => page.locator("details").filter({ hasText: "Черновик предыдущей попытки" });
      const local = "local-" + randomUUID().slice(0, 8);
      const writer = await a.context().newPage();
      writer.setDefaultTimeout(12000);
      await open(writer, la);
      await open(a, la);
      // The first tab's save reaches the server after another tab has finished and the teacher has reassigned.
      let unlock;
      const gate = new Promise((resolve) => (unlock = resolve));
      let writes = 0;
      await a.route("**/act", async (route) => {
        const body = route.request().postDataJSON();
        if (body.taskId === gap && ["answer", "hwSubmit"].includes(body.type)) {
          writes++;
          await gate;
        }
        await route.continue();
      });
      let stale;
      try {
        const pending = a.waitForRequest((req) => req.url().endsWith("/act") && req.postDataJSON().type === "answer");
        await field(a).fill(local);
        await pending;
        await field(writer).fill("one");
        await card(writer, gap).locator(".tk-gapw input").last().fill("two");
        await text(writer, "Сохранено").waitFor();
        await act(writer, "answer", () => click(card(writer, gap), "Проверить"));
        const saved = (await current(la)).answers.find((row) => row.taskId === gap);
        assert(saved.payload.checked);
        const again = await t.request.post("/api/class/" + la + "/act", {
          data: { type: "hwAgain", studentId: A.id, taskId: gap, generation: 0, version: 0, value: saved.payload },
        });
        assert.equal(again.status(), 200);
        stale = a.waitForResponse((response) =>
          response.url().endsWith("/act") && response.request().postDataJSON().type === "answer");
      } finally {
        unlock();
      }
      assert.equal((await stale).status(), 400);
      const verifyCopy = async () => {
        const draft = copy(a);
        await draft.waitFor();
        if (!(await draft.evaluate((el) => el.open))) await draft.locator("summary").click();
        const value = draft.locator("textarea[readonly]");
        await value.waitFor();
        assert((await value.inputValue()).includes(local));
        assert((await field(a).inputValue()) === "");
        assert.equal(await btn(draft, "Восстановить").count(), 0);
      };
      await verifyCopy();
      await a.reload({ waitUntil: "domcontentloaded" });
      await verifyCopy();
      await open(writer, la);
      assert.equal(await copy(writer).count(), 0);
      assert((await field(writer).inputValue()) === "");
      // Simulate a change of signed-in student in the same browser with the old sessionStorage.
      const storage = await a.evaluate(() => Object.entries(sessionStorage).filter(([k]) => k.startsWith("vo:assignment:")));
      assert(storage.length > 0);
      await b.addInitScript((rows) => rows.forEach(([k, v]) => sessionStorage.setItem(k, v)), storage);
      await open(b, lb);
      assert.equal(await copy(b).count(), 0);
      assert(!(await b.locator("body").innerText()).includes(local));
      assert(!(await b.locator("textarea").evaluateAll((fields, token) => fields.some(f => f.value.includes(token)), local)));
      await open(t, la);
      assert.equal(await copy(t).count(), 0);
      assert(!(await t.locator("textarea").evaluateAll((fields, token) => fields.some(f => f.value.includes(token)), local)));
      assert((await field(b).inputValue()) === "");
      await click(copy(a), "Удалить черновик");
      await copy(a).waitFor({ state: "detached" });
      await a.reload({ waitUntil: "domcontentloaded" });
      await field(a).waitFor();
      assert.equal(await copy(a).count(), 0);
      assert.equal(writes, 1);
      const result = await current(la);
      assert(!JSON.stringify(result).includes(local));
      assert.equal(result.answers.length, 1);
      assert.equal(result.answers[0].status, "DRAFT");
      assert(!result.answers[0].payload.val);
      assert.equal((await current(lb)).answers.length, 0);
      console.log("G07 superseded draft isolated, read-only and removable OK");
    }
    if (test === "voice-filter") {
      await a.setViewportSize({ width: 390, height: 844 });
      await open(a, la);
      const c = card(a, speech);
      const endpoint = "**/recording/" + speech;
      await a.route(endpoint, (route) => route.abort("failed"), { times: 1 });
      await click(c, "Записать ответ");
      await btn(c, "Остановить запись").waitFor();
      await sleep(900);
      await click(c, "Остановить запись");
      await btn(c, "Повторить сохранение").waitFor();
      assert.equal((await current(la)).answers.length, 0);
      const warned = () => a.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
      assert(await warned());
      await click(a, /^Выполненные · 0/);
      await a.getByText(/Сначала сохрани запись/).first().waitFor();
      assert(await warned());
      for (const hwErr of [true, false]) {
        const response = await t.request.post("/api/class/" + la + "/act", { data: { type: "live", patch: { hwErr } } });
        assert.equal(response.status(), 200);
        await sleep(600);
        assert(await warned());
        assert(await btn(c, "Повторить сохранение").isVisible());
      }
      const player = c.locator("audio[src]").first();
      await player.evaluate((el) => el.play());
      await sleep(200);
      assert(await player.evaluate((el) => el.currentTime > 0));
      const retry = a.waitForResponse(endpoint);
      await click(c, "Повторить сохранение");
      assert.equal((await retry).status(), 200);
      await c.locator("[data-hw-submit]:enabled").waitFor();
      assert(!(await warned()));
      await a.getByText(/Сначала сохрани запись/).waitFor({ state: "hidden" });
      const draft = (await current(la)).answers;
      assert.equal(draft.length, 1);
      assert.equal(draft[0].status, "DRAFT");
      assert(draft[0].payload.hwDraft);
      await act(a, "hwSubmit", () => click(c, "Отправить учителю"));
      await a.reload({ waitUntil: "domcontentloaded" });
      await a.getByText(/На проверке у преподавателя · 1/).first().waitFor();
      const submitted = (await current(la)).answers;
      assert.equal(submitted.length, 1);
      assert.equal(submitted[0].status, "NEEDS_REVIEW");
      assert(submitted[0].payload.recording === draft[0].payload.recording);
      assert.equal((await b.request.get(submitted[0].payload.recording)).status(), 403);
      await t.goto("/teacher/homework", { waitUntil: "domcontentloaded" });
      await t.locator(".hwcard").first().waitFor();
      assert.equal(await t.locator(".hwcard").count(), 1);
      console.log("G03/G06 local recording survives filtering, retry and submission OK");
    }
    if (test === "compare") {
      const essay = await task("Write539", "essay", "Discuss the act.");
      const attempt = (value) => ({
        values: { text: value },
        feedback: { correct: false, note: "Return539", fields: { text: { text: value, spans: [] } } },
        returnedAt: day(-1).toISOString(),
      });
      const work = {
        version: 4,
        exercises: {
          [essay]: {
            state: "accepted",
            draft: attempt("SECRET_DRAFT").feedback,
            attempts: [attempt("SECRET_OLDER"), attempt("Before539")],
          },
        },
      };
      await db.lessonInstance.update({
        where: { id: la },
        data: { live: { homeworkWritingV1: work }, homework: { update: { taskIds: [essay] } } },
      });
      await db.answer.create({
        data: {
          lessonInstanceId: la,
          studentId: A.id,
          taskId: essay,
          status: "REVIEWED",
          payload: { text: "Final539" },
          teacherReview: { ok: true, comment: "Accepted539", private: "SECRET_COMMENT" },
          shownToStudent: true,
        },
      });
      const query = "/api/class/" + la + "/comparison?taskId=" + essay + "&generation=";
      for (const p of [t, a]) {
        const res = await p.request.get(query + 0);
        assert.equal(res.status(), 200);
        const raw = await res.text();
        assert(!raw.includes("SECRET_"));
        assert(raw.includes("Before539") && raw.includes("Final539"));
        assert.equal((await p.request.get(query + 1)).status(), 404);
        await p.addInitScript(() => {
          window.count539 = [];
          window.addEventListener("vibeon:homework-compared", (e) =>
            window.count539.push(Object.keys(e.detail).sort()),
          );
        });
        await p.goto("/class/" + la + "?tab=homework&compare=" + essay + "&generation=0");
        await text(dialog(p), "Принятая доработка").waitFor();
        assert((await dialog(p).innerText()).includes("Before539"));
        assert((await dialog(p).innerText()).includes("Final539"));
        await sleep(350);
        assert.deepEqual(await p.evaluate(() => window.count539), [["generation", "lessonId", "taskId"]]);
        await click(dialog(p), "Close");
      }
      assert.equal((await b.request.get(query + 0)).status(), 404);
      const res = await b.request.get("/class/" + la + "?tab=homework&compare=" + essay + "&generation=0");
      assert(!/Final539|Before539|SECRET_/.test(await res.text()));
      await db.homework.update({ where: { lessonInstanceId: la }, data: { taskIds: [] } });
      assert.equal((await t.request.get(query + 0)).status(), 404);
      console.log("comparison access OK");
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (owner) await db.lessonInstance.deleteMany({ where: { teacherId: owner } });
    if (created.length) await db.user.deleteMany({ where: { id: { in: created } } });
  }
}
async function main() {
  const tests =
    process.env.HOMEWORK_PRIORITY_READ_ONLY === "1"
      ? ["readonly"]
      : ["focus", "practice", "group", "discussion", "student", "plan", "edge", "finish", "cancelledHost", "otherDraft", "compare"];
  const chosen = process.argv.slice(2);
  for (const test of chosen.length ? chosen : tests) {
    assert(tests.includes(test) || ["short", "short-conflict", "short-fast", "stale-draft", "voice-filter"].includes(test));
    console.log("Running", test);
    await run(test);
  }
}
// Keep response bodies and test account details out of diagnostics.
main()
  .catch((e) => {
    console.error(
      e.name,
      /status [0-9]{3}$/.test(e.message) ? e.message : "",
      e.stack
        ?.split("\n")
        .filter((l) => l.trim().startsWith("at ") && l.includes("check-classroom-homework.cjs"))
        .slice(-3),
    );
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
