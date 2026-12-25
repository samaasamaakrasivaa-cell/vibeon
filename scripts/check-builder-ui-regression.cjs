/** Browser checks for Builder audit findings. Uses ONLY an isolated, seeded synthetic database. */
const { chromium } = require("playwright");
const { PrismaClient } = require("@prisma/client");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const base = process.env.BUILDER_TEST_URL || "http://127.0.0.1:3395";
const db = new PrismaClient();
let browser, context, page, teacher, unit;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (fn, predicate) => {
  for (let i = 0; i < 50; i++) { const value = await fn(); if (predicate(value)) return value; await wait(200); }
  throw Error("database condition timed out");
};
const dialog = () => page.locator("dialog[open]:visible").last();
const button = (name, scope = page) => scope.getByRole("button", { name, exact: typeof name === "string" }).first();
const card = title => page.locator("article.tk").filter({ has: page.getByText(title, { exact: true }) }).first();
async function go(path) {
  const response = await page.goto(path, { waitUntil: "domcontentloaded" });
  assert(response.status() < 400);
  await page.waitForTimeout(300);
}
async function lesson(title, sections = [{ id: "a", title: "Reading" }, { id: "b", title: "Writing" }]) {
  return db.lessonTemplate.create({ data: { unitId: unit.id, title, sections } });
}
async function task(l, title, type = "gap", content = "She [went] home.", extras = {}) {
  return db.task.create({ data: { templateId: l.id, title, type, content, options: {}, section: "lesson", rubricId: "a", ...extras } });
}
async function edit(title) {
  await button("Редактировать задание", card(title)).click();
  await dialog().waitFor();
}
async function check(name, fn) { await fn(); console.log("PASS " + name); }
async function main() {
  const database = new URL(process.env.DATABASE_URL);
  assert.equal(database.hostname, "127.0.0.1");
  assert.match(database.pathname, /audit|fixture|test/);
  assert.equal(new URL(base).hostname, "127.0.0.1");
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN, headless: true, args: ["--no-sandbox", "--disable-background-networking"] });
  context = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 }, locale: "ru-RU", timezoneId: "Europe/Moscow" });
  await context.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  page = await context.newPage(); page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  let decision = "accept", confirmation = "";
  page.on("dialog", async d => { confirmation = d.message(); await d[decision](); });
  await go("/login");
  await page.locator("#email").fill("teacher@demo.vibeon"); await page.locator("#password").fill("demo12345"); await button("Войти").click();
  await page.waitForURL(/\/teacher(\/|$)/);
  teacher = await db.user.findUnique({ where: { email: "teacher@demo.vibeon" } });
  const course = await db.course.create({ data: { teacherId: teacher.id, title: "Synthetic builder UI " + randomUUID() } });
  unit = await db.unit.create({ data: { courseId: course.id, title: "Audit unit" } });
  await check("B04 missing key blocked, explicit prefix normalized, legacy unchanged survives", async () => {
    const l = await lesson("Key validation");
    const x = await task(l, "Key check", "test", "2+2?\n3\n4*\n5");
    await go("/builder/" + l.id); await edit(x.title);
    const field = dialog().locator("textarea.tedta");
    await field.fill("2+2?\n3\n4\n5");
    assert.equal(await button("Сохранить задание", dialog()).isEnabled(), false);
    await dialog().getByRole("status").filter({ hasText: /1/ }).waitFor();
    assert.equal((await db.task.findUnique({ where: { id: x.id } })).content, x.content);
    await field.fill("2+2?\n3\n*4\n6");
    assert(await button("Сохранить задание", dialog()).isEnabled());
    await button("Сохранить задание", dialog()).click();
    await until(() => db.task.findUnique({ where: { id: x.id } }), r => r.content === "2+2?\n3\n4*\n6");
    await dialog().waitFor({ state: "hidden" });
    const old = await task(l, "Legacy key", "test", "2+2?\n3\n4\n5", { order: 2 });
    await page.reload(); await edit(old.title);
    assert(await button("Сохранить задание", dialog()).isEnabled());
    await page.keyboard.press("Escape"); await dialog().waitFor({ state: "hidden" });
  });
  await check("B10 text 50001 never silently truncated, draft retained", async () => {
    const l = await lesson("Content size");
    const x = await task(l, "Long text", "text", "Initial");
    await go("/builder/" + l.id); await edit(x.title);
    const content = "a".repeat(50_000) + "Z";
    const field = dialog().locator("textarea.tedta");
    await field.fill(content);
    assert.equal(await button("Сохранить задание", dialog()).isEnabled(), false);
    assert.equal(await field.inputValue(), content);
    assert.equal((await db.task.findUnique({ where: { id: x.id } })).content, x.content);
    await dialog().getByRole("alert").filter({ hasText: "50000" }).first().waitFor();
    await field.fill("Correct amount");
    await button("Сохранить задание", dialog()).click();
    await until(() => db.task.findUnique({ where: { id: x.id } }), r => r.content === "Correct amount");
    await dialog().waitFor({ state: "hidden" });
  });
  await check("B10 31st section rejected with visible feedback", async () => {
    const l = await lesson("Section limit", Array.from({ length: 30 }, (_, i) => ({ id: "s" + i, title: "Section " + i })));
    await go("/builder/" + l.id);
    await page.locator(".bs-plus").click();
    await page.getByRole("textbox", { name: "Название секции" }).fill("Section 31");
    await button("Добавить").click();
    await page.getByRole("alert").filter({ hasText: "30" }).waitFor();
    assert.equal((await db.lessonTemplate.findUnique({ where: { id: l.id } })).sections.length, 30);
    assert.equal(await page.getByRole("textbox", { name: "Название секции" }).inputValue(), "Section 31");
  });
  await check("B12 Esc and close reject accidental data loss", async () => {
    const l = await lesson("Draft"); const x = await task(l, "Draft exercise");
    await go("/builder/" + l.id); await edit(x.title);
    const field = dialog().locator("textarea.tedta");
    await field.fill("Changed unsaved [text]");
    decision = "dismiss"; confirmation = "";
    await page.keyboard.press("Escape");
    assert(confirmation.includes("не сохранены"));
    assert.equal(await field.inputValue(), "Changed unsaved [text]");
    confirmation = "";
    await button("Close", dialog()).click();
    assert(confirmation.includes("не сохранены"));
    assert.equal(await field.inputValue(), "Changed unsaved [text]");
    decision = "accept";
    await button("Отмена", dialog()).click();
    await dialog().waitFor({ state: "hidden" });
    assert.equal((await db.task.findUnique({ where: { id: x.id } })).content, x.content);
  });
  await check("B13 divider operational toolbar and hidden teacher tools in student preview", async () => {
    const l = await lesson("Separator");
    await task(l, "First", "text", "Initial", { order: 0 });
    const divider = await task(l, "", "divider", "", { order: 1 });
    await go("/builder/" + l.id);
    const frame = page.locator("article.tk").filter({ has: page.locator("hr.tk-hr") }).first();
    await button("Переместить задание вверх", frame).click();
    await until(() => db.task.findUnique({ where: { id: divider.id } }), row => row.order === 0);
    await page.reload();
    await button("Ученик увидит").click();
    assert.equal(await page.locator(".tk-hr").count(), 1);
    assert.equal(await page.locator("article.tk").filter({ has: page.locator("hr.tk-hr") }).count(), 0);
    await button("Учитель увидит").click();
    await button("Удалить", frame).click();
    await button("Удалить задание", dialog()).click();
    await until(() => db.task.findUnique({ where: { id: divider.id } }), row => !row);
  });
  await check("B15 student preview does not show teacher key or hidden help (Builder and editor)", async () => {
    const l = await lesson("Preview");
    const x = await task(l, "Essay", "essay", "Write.", { options: { teacherKey: "PRIVATE KEY", help: { vocab: "PRIVATE HELP", hidden: true } } });
    await go("/builder/" + l.id);
    assert.equal(await card(x.title).locator(".tk-tkey-btn").count(), 1);
    assert.equal(await card(x.title).locator(".tk-help-btn").count(), 1);
    await button("Ученик увидит").click();
    assert.equal(await card(x.title).locator(".tk-tkey-btn,.tk-help-btn").count(), 0);
    await button("Учитель увидит").click();
    await edit(x.title);
    await button("Ученик увидит", dialog()).click();
    assert.equal(await dialog().locator(".ted-prev .tk-tkey-btn,.ted-prev .tk-help-btn").count(), 0);
    await page.keyboard.press("Escape"); await dialog().waitFor({ state: "hidden" });
  });
  await check("B14 fresh teacher notes visible after import without reload", async () => {
    const l = await lesson("Notes");
    await db.lessonTemplate.update({ where: { id: l.id }, data: { teacherInfo: { notes: "Old teacher notes" } } });
    await go("/builder/" + l.id);
    await button("Импорт").click();
    await dialog().locator("#imp-t").fill(JSON.stringify({ teacher: { notes: "New imported notes" }, tasks: [{ type: "gap", title: "Imported gap", content: "She [went] home." }] }));
    await button("Загрузить готовые задания", dialog()).click();
    await dialog().locator(".drafttask").first().waitFor();
    await button(/Добавить в урок:/, dialog()).click();
    await button("Готово", dialog()).waitFor({ timeout: 30000 });
    await button("Готово", dialog()).click();
    await until(() => db.lessonTemplate.findUnique({ where: { id: l.id } }), r => r.teacherInfo?.notes === "New imported notes");
    await page.locator("details.tinfo summary").click();
    await page.locator("details.tinfo").getByText("New imported notes", { exact: true }).waitFor();
    assert.equal(await page.locator("details.tinfo").getByText("Old teacher notes", { exact: true }).count(), 0);
  });
  await check("B11 failed server write cannot claim saved", async () => {
    const l = await lesson("Network save");
    await go("/builder/" + l.id); const title = page.locator(".bld-title input");
    await title.fill("Unconfirmed title");
    const abort = route => route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort() : route.fallback();
    await page.route("**/*", abort); await title.blur();
    await page.getByRole("alert").filter({ hasText: /сохранение/ }).waitFor();
    assert((await page.locator(".apptop").innerText()).includes("Не сохранено"));
    assert.equal((await db.lessonTemplate.findUnique({ where: { id: l.id } })).title, l.title);
    assert.equal(await title.inputValue(), "Unconfirmed title");
    await page.unroute("**/*", abort);
    await title.focus(); await title.blur();
    await until(() => db.lessonTemplate.findUnique({ where: { id: l.id } }), r => r.title === "Unconfirmed title");
    await page.locator(".apptop").getByRole("status").filter({ hasText: "✓ Сохранено" }).waitFor();
  });
  assert.deepEqual(errors, []);
  console.log("PASS builder UI regression, no page errors");
}
main().catch(e => { console.error(e.stack); process.exitCode = 1; }).finally(async () => { await browser?.close(); await db.$disconnect(); });
