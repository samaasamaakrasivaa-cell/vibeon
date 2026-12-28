// Trusted #632 callback only. No production credentials or network.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const app = require("node:module").createRequire("/app/package.json");
const { PrismaClient } = app("@prisma/client");

module.exports = async args => {
  const { teacher, student, lessonId } = args;
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  assert.equal(process.env.UPLOAD_DIR, "/tmp/uploads");
  const db = new PrismaClient();
  const path = "/admin/class-sync";
  const root = "/tmp/uploads/.room-journal";
  const blocked = async page => {
    await page.goto(path);
    assert.equal(await page.locator("input[name=room],main time").count(), 0);
  };
  let teacherId;
  try {
    const lesson = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
    teacherId = lesson.teacherId;
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: teacherId } })).isAdmin, false);
    await blocked(teacher);
    await blocked(student);
    await app("./scripts/check-live-room-lab.cjs")(args);
    await student.evaluate(() => {
      dispatchEvent(new Event("offline"));
      dispatchEvent(new Event("online"));
    });
    await student.waitForTimeout(6200);
    const api = "/api/class/" + lessonId + "/template";
    assert.ok((await student.request.get(api, { headers: { "X-Class-Diagnostics": '["PRIVATE-SENTINEL","",[]]' } })).ok());
    const files = fs.readdirSync(root).filter(name => /^\d+\.jsonl$/.test(name));
    assert.ok(files.length);
    const data = files.map(name => fs.readFileSync(root + "/" + name, "utf8")).join("");
    for (const token of [lessonId, teacherId, lesson.studentId, "shared case", "feedback case", "offline feedback", "PRIVATE-SENTINEL",
      "typing", "127.0.0.1", "@example", "vo_session"]) assert.ok(!data.includes(token));
    const rows = data.trim().split("\n").map(line => JSON.parse(line));
    assert.ok(rows.every(row => row.room === rows[0].room && row.instance.length === 12 && row.server.length === 12));
    const has = (source, role, event) => rows.some(r => r.source === source && r.role === role && r.event === event);
    for (const role of ["teacher", "student"]) {
      assert.ok(has("server", role, "open"));
      assert.ok(rows.some(r => r.role === role && r.source === "browser" && r.client.length === 12 &&
        rows.some(s => s.source === "server" && s.event === "open" && s.connection === r.connection && s.actor === r.actor)));
    }
    for (const event of ["repair-note", "repair-navigation", "offline", "reopen", "heartbeat", "reconcile"])
      assert.ok(has("browser", "student", event), event);
    assert.ok(has("server", "teacher", "show"));
    assert.ok(has("server", "student", "answer"));
    assert.ok(rows.some(r => r.source === "server" && r.status === 409 && r.event === "snote"));
    assert.equal((await student.request.get("/api/files/.room-journal/" + files[0])).status(), 404);
    // A metadata storage fault must not block writes or incoming events.
    fs.renameSync(root, root + "-held");
    try {
      fs.writeFileSync(root, "blocked");
      const field = student.locator("#cls-snote textarea");
      await field.fill("storage unavailable");
      await teacher.waitForFunction(() => document.querySelector("#cls-snote textarea")?.value === "storage unavailable",
        null, { timeout: 6000 });
      assert.equal((await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } })).studentNote, "storage unavailable");
    } finally {
      fs.unlinkSync(root);
      fs.renameSync(root + "-held", root);
    }
    await blocked(student);
    await db.user.update({ where: { id: teacherId }, data: { isAdmin: true } });
    await teacher.goto("/admin");
    await teacher.locator('a[href="/admin/class-sync"]').first().click();
    await teacher.locator("main time").first().waitFor({ timeout: 10000 });
    const time = teacher.locator("main time").first();
    const iso = await time.getAttribute("datetime");
    assert.equal(await time.innerText(), new Date(Date.parse(iso) + 10800000).toISOString().slice(0, 19).replace("T", " "));
    await teacher.locator("tbody a").first().click();
    await teacher.waitForURL(/room=[a-f0-9]{12}/);
    await teacher.locator("input[name=room]").fill("ffffffffffff");
    await teacher.locator("main form button").click();
    await teacher.getByText("Нет записей за этот интервал.").waitFor();
    await teacher.locator("input[name=start]").fill("09:00");
    await teacher.locator("input[name=end]").fill("12:01");
    await teacher.locator("main form button").click();
    await teacher.getByText("Проверьте дату, интервал и код класса.").waitFor();
  } finally {
    if (teacherId) await db.user.update({ where: { id: teacherId }, data: { isAdmin: false } });
    await db.$disconnect();
  }
};
