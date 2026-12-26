// Run against a fresh seeded disposable production build on 127.0.0.1:3394 only; requires local Chromium and Playwright.
const { chromium } = require("playwright"),
  { PrismaClient } = require("@prisma/client"),
  assert = require("node:assert/strict"),
  { randomUUID, createHash } = require("node:crypto");
const db = new PrismaClient(),
  base = "http://127.0.0.1:3394";
let browser, p, ctx, teacher, st;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const dbwait = async (fn, ok) => {
  for (let i = 0; i < 80; i++) {
    let x = await fn();
    if (ok(x)) return x;
    await wait(150);
  }
  throw Error("DB condition timed out");
};
const note = () => db.student.findUnique({ where: { id: st.id } });
const url = () => "/teacher/students/" + st.id;
const field = () => p.locator(".notecard textarea");
const card = () => p.locator(".notecard");
let errs = [];
const b = (name, s = p) =>
  s.getByRole("button", { name, exact: typeof name === "string" }).first();
const go = async (path) => {
  const r = await p.goto(path, { waitUntil: "domcontentloaded" });
  await p.waitForTimeout(250);
  assert(r.status() < 400, `${path}: ${r.status()}`);
};
const check = async (name, f) => {
  await f();
  console.log("FIX_PASS " + name);
};
async function context(w = 1440, locale = "ru-RU", mobile = false) {
  const c = await browser.newContext({
    baseURL: base,
    viewport: { width: w, height: 850 },
    locale,
    isMobile: mobile,
    hasTouch: mobile,
    timezoneId: "Europe/Moscow",
  });
  await c.route("**/*", (r) =>
    new URL(r.request().url()).origin === base ? r.continue() : r.abort(),
  );
  return c;
}
async function main() {
  const dbUrl = new URL(process.env.DATABASE_URL);
  assert.equal(dbUrl.hostname, "127.0.0.1");
  assert.equal(dbUrl.pathname, "/student_audit");
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_BIN,
    headless: true,
    args: ["--no-sandbox", "--disable-background-networking"],
  });
  ctx = await context();
  p = await ctx.newPage();
  p.setDefaultTimeout(12000);
  p.on("pageerror", (e) => errs.push(e.message));
  p.on("dialog", (d) => d.accept());
  await go("/login");
  await p.locator("#email").fill("teacher@demo.vibeon");
  await p.locator("#password").fill("demo12345");
  await b("Войти").click();
  await p.waitForURL(/\/teacher(\/|$)/);
  teacher = await db.user.findUnique({
    where: { email: "teacher@demo.vibeon" },
  });
  st = await db.student.findFirst({
    where: { teacherId: teacher.id, userId: { not: null } },
  });
  const api = "/api/teacher/students/" + st.id + "/private-note";
  await check("T01 standard save, four quick route transitions", async () => {
    await go(url());
    let s = "Standard " + randomUUID();
    await field().fill(s);
    await dbwait(note, (x) => x.privateNote === s);
    await p.reload();
    assert.equal(await field().inputValue(), s);
    for (let i = 0; i < 4; i++) {
      let text = "Quick " + randomUUID();
      let start = Date.now();
      await field().fill(text);
      await p
        .locator('a[href*="' + url() + '?tab=tests"]')
        .first()
        .click();
      await p.waitForURL(/tab=tests/);
      const elapsed = Date.now() - start;
      await dbwait(note, (x) => x.privateNote === text);
      await go(url());
      assert.equal(await field().inputValue(), text);
      console.log("NOTE_NAV", i, elapsed, "saved");
    }
  });
  await check(
    "T02 limit: 5001 remains visibly unsaved; reload recovers, 5000 persists",
    async () => {
      let before = (await note()).privateNote;
      await field().fill("X".repeat(5001));
      await wait(1500);
      assert.equal((await field().inputValue()).length, 5001);
      assert.equal((await note()).privateNote, before);
      assert(
        (await card().getByRole("alert").innerText()).includes("Сократите"),
      );
      assert(
        !(await card().getByRole("status").innerText()).includes("✓ Сохранено"),
      );
      await p.reload();
      await wait(250);
      assert.equal((await field().inputValue()).length, 5001);
      await field().fill("Y".repeat(5000));
      await dbwait(
        note,
        (x) => x.privateNote?.length === 5000 && x.privateNote[0] === "Y",
      );
      await p.reload();
      assert.equal((await field().inputValue()).length, 5000);
    },
  );
  await check("Category limit and rapid category switching", async () => {
    let tabs = card().getByRole("tab");
    await tabs.nth(1).click();
    await field().fill("A".repeat(3001));
    await wait(1200);
    assert.equal((await field().inputValue()).length, 3001);
    assert(!((await note()).privateNotes || {}).interests);
    await field().fill("A".repeat(3000));
    await tabs.nth(2).click();
    await field().fill("work quick " + randomUUID());
    let work = await field().inputValue();
    await tabs.nth(0).click();
    await dbwait(
      note,
      (x) =>
        x.privateNotes?.interests?.length === 3000 &&
        x.privateNotes?.work === work,
    );
  });
  await check("Network failure, preserved draft and retry", async () => {
    await go(url());
    let prior = (await note()).privateNote;
    let draft = "Network recovery " + randomUUID();
    await p.route("**/private-note", (r) => r.abort("failed"));
    await field().fill(draft);
    await card().getByRole("alert").waitFor();
    assert(
      (await card().getByRole("alert").innerText()).includes("Не удалось"),
    );
    assert.equal(await field().inputValue(), draft);
    assert.equal((await note()).privateNote, prior);
    await p.unroute("**/private-note");
    await b("Повторить", card()).click();
    await dbwait(note, (x) => x.privateNote === draft);
    await p.reload();
    assert.equal(await field().inputValue(), draft);
  });
  await check(
    "Failed save then navigate: local draft retained and replayed on return",
    async () => {
      let draft = "Lost connection then navigation " + randomUUID(),
        prior = (await note()).privateNote;
      await p.route("**/private-note", (r) => r.abort("failed"));
      await field().fill(draft);
      await p
        .locator('a[href*="' + url() + '?tab=tests"]')
        .first()
        .click();
      await p.waitForURL(/tab=tests/);
      await wait(300);
      assert.equal((await note()).privateNote, prior);
      await p.unroute("**/private-note");
      await go(url());
      await dbwait(note, (x) => x.privateNote === draft);
      assert.equal(await field().inputValue(), draft);
    },
  );
  await check(
    "Concurrent same-category conflict, explicit version decision",
    async () => {
      let before = (await note()).privateNote;
      const q = await ctx.newPage();
      await q.goto(url());
      await q.locator(".notecard textarea").fill("Newer other tab");
      await dbwait(note, (x) => x.privateNote === "Newer other tab");
      await field().fill("My stale local edit");
      await card().getByRole("alert").waitFor();
      assert(
        (await card().getByRole("alert").innerText()).includes(
          "другой вкладке",
        ),
      );
      assert.equal((await note()).privateNote, "Newer other tab");
      await b("Сохранить мою версию", card()).click();
      await dbwait(note, (x) => x.privateNote === "My stale local edit");
      await q.close();
      assert(before !== "My stale local edit");
    },
  );
  await check(
    "API ownership, validation, same-category CAS and cross-category serialization",
    async () => {
      let user = await db.user.findUnique({
        where: { email: "student@demo.vibeon" },
      });
      for (const role of ["STUDENT", "TEACHER"]) {
        const token = randomUUID();
        let u =
          role === "STUDENT"
            ? user
            : await db.user.create({
                data: {
                  email: token + "@example.test",
                  name: "Other teacher",
                  role: "TEACHER",
                  teacherProfile: { create: {} },
                },
              });
        await db.session.create({
          data: {
            userId: u.id,
            tokenHash: createHash("sha256").update(token).digest("hex"),
            expiresAt: new Date(Date.now() + 3600000),
          },
        });
        let c = await context();
        await c.addCookies([{ name: "vo_session", value: token, url: base }]);
        let r = await c.request.post(api, {
          data: {
            key: "general",
            text: "foreign",
            expected: "My stale local edit",
          },
        });
        assert.equal(r.status(), role === "STUDENT" ? 403 : 404);
        await c.close();
      }
      let r = await p.request.post(api, {
        data: {
          key: "general",
          text: "z".repeat(5001),
          expected: "My stale local edit",
        },
      });
      assert.equal(r.status(), 400);
      assert.equal((await note()).privateNote, "My stale local edit");
      let [a, b] = await Promise.all([
        p.request.post(api, {
          data: { key: "motivation", text: "mot", expected: "" },
        }),
        p.request.post(api, {
          data: { key: "learning", text: "learn", expected: "" },
        }),
      ]);
      assert.equal(a.status(), 200);
      assert.equal(b.status(), 200);
      assert.equal((await note()).privateNotes.motivation, "mot");
      assert.equal((await note()).privateNotes.learning, "learn");
    },
  );
  await check(
    "T04/T05 responsive teacher homework and chat, RU/EN 320/360/390",
    async () => {
      const cookies = await ctx.cookies();
      for (const lang of ["ru", "en"])
        for (const width of [320, 360, 390]) {
          const c = await context(
            width,
            lang === "ru" ? "ru-RU" : "en-GB",
            true,
          );
          await c.addCookies(cookies.filter((x) => x.name !== "lang"));
          await c.addCookies([{ name: "lang", value: lang, url: base }]);
          const q = await c.newPage();
          for (const path of [
            "/teacher/homework",
            "/teacher/chat?s=" + st.id,
          ]) {
            await q.goto(path, { waitUntil: "networkidle" });
            let m = await q.evaluate(() => ({
              client: document.documentElement.clientWidth,
              scroll: document.documentElement.scrollWidth,
              inner: innerWidth,
              heading: document.querySelector("h1")?.textContent,
            }));
            console.log(
              "LAYOUT",
              lang,
              width,
              path.split("?")[0],
              JSON.stringify(m),
            );
            assert(
              m.scroll <= width + 2 && m.inner <= width + 2,
              "overflow " + JSON.stringify(m),
            );
            assert(
              lang === "ru"
                ? /[А-Яа-я]/.test(m.heading)
                : !/[А-Яа-я]/.test(m.heading),
              "wrong language",
            );
          }
          await c.close();
        }
    },
  );
  assert.deepEqual(errs, []);
  console.log("ALL T01 T02 T04 T05 PASS");
}
main()
  .catch((e) => {
    console.error(e.stack);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    await db.$disconnect();
  });
