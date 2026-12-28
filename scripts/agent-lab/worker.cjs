// Only in the isolated lab. Never expose a web port, password, cookie, trace or raw error.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const { spawn, execFileSync } = require("node:child_process");
const { randomBytes, createHash } = require("node:crypto");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");
const fromApp = require("node:module").createRequire("/app/package.json");
const { chromium } = require("playwright-core");
const { PrismaClient } = fromApp("@prisma/client");
const bcrypt = fromApp("bcryptjs");

const base = "http://127.0.0.1:3100";
const slot = process.env.LAB_SLOT;
const teacherId = "synthetic-teacher", userId = "synthetic-learner";
const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const secret = () => randomBytes(24).toString("hex");
const out = text => process.stdout.write(text + "\n");
let phase = "isolation";
let db, app, browser, gateway;
const image = process.env.LAB_IMAGE === "1";
let denied = 0;
const deadline = Date.now() + 600000;
setTimeout(() => process.exit(1), 600000).unref();

function isolated() {
  assert.deepEqual(Object.keys(os.networkInterfaces()), ["lo"]);
  assert.deepEqual(fs.readdirSync("/sys/class/net"), ["lo"]);
  assert(!fs.existsSync("/var/run/docker.sock"));
  assert.equal(fs.readFileSync("/proc/net/route", "utf8").trim().split("\n").length, 1);
  assert.equal(process.env.UPLOAD_DIR, "/tmp/uploads");
  assert.equal(process.env.APP_URL, base);
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(process.env.TELEGRAM_MOCK, "1");
  for (const [key, value] of Object.entries(process.env)) {
    if (/PROXY|SMTP|TOKEN|PASSWORD|API_KEY|SECRET|OWNER_EMAIL|WEBHOOK/i.test(key)) assert(!value);
  }
  assert(Date.now() < deadline);
}

// The product's shared-file URLs can be public. The lab adds a narrower boundary
// on its own origin without changing or issuing any VibeOn session.
async function allowed(req) {
  const match = /(?:^|;\s*)vo_session=([^;]+)/.exec(req.headers.cookie || "");
  if (!match) return false;
  const tokenHash = createHash("sha256").update(match[1]).digest("hex");
  const session = await db.session.findUnique({ where: { tokenHash } });
  return session && [teacherId, userId].includes(session.userId)
    && session.expiresAt > new Date() && Date.now() < deadline;
}

async function serve(req, res) {
  const path = new URL(req.url, base).pathname;
  if (req.headers.host !== new URL(base).host || !req.url.startsWith("/") || req.url.startsWith("//")) {
    res.writeHead(400).end();
    return;
  }
  const file = path.startsWith("/api/files/");
  if ((file || /%|\\|\/\//.test(path) || path.startsWith("/_next/image")) && !(await allowed(req))) {
    res.writeHead(403, { "Cache-Control": "no-store" }).end();
    return;
  }
  const upstream = http.request({
    hostname: "127.0.0.1", port: 3000, path: req.url, method: req.method, headers: req.headers,
  }, response => {
    const redirect = response.headers.location;
    if (redirect) {
      const url = new URL(redirect, base);
      if (url.origin === "http://127.0.0.1:3000" || url.origin === "http://localhost:3000") {
        response.headers.location = base + url.pathname + url.search + url.hash;
      }
    }
    res.writeHead(response.statusCode, { ...response.headers, "cache-control": "private, no-store" });
    response.pipe(res);
  });
  res.on("close", () => upstream.destroy());
  upstream.on("error", () => res.destroy());
  req.pipe(upstream);
}

async function startServer() {
  if (image) {
    assert.equal(slot, "run");
    out("SEEDED");
    assert.equal((await input.next()).value, "app");
    const [roles] = await db.$queryRaw`SELECT current_user::text AS driver,
      NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('fixture','lab_app') AND
        (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) AS limited,
      NOT has_schema_privilege('lab_app','public','CREATE')
      AND NOT has_database_privilege('lab_app',current_database(),'CREATE')
      AND NOT has_table_privilege('lab_app','public._prisma_migrations','SELECT')
      AND NOT has_table_privilege('lab_app','public."Student"','TRUNCATE')
      AND NOT pg_has_role('lab_app','fixture','MEMBER') AS isolated`;
    assert.deepEqual(roles, { driver: "fixture", limited: true, isolated: true });
  } else app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "3000"],
    { stdio: "ignore" });
  gateway = http.createServer((req, res) => serve(req, res).catch(() => res.destroy()));
  await new Promise(resolve => gateway.listen(3100, "127.0.0.1", resolve));
  for (let i = 0; i < 90; i++) {
    if (!image) assert.equal(app.exitCode, null);
    const health = await fetch(base + "/api/health", { signal: AbortSignal.timeout(2500) })
      .then(r => r.json()).catch(() => null);
    if (health?.ok && health.db === "up" && health.version === process.env.APP_VERSION) return;
    await delay(400);
  }
  throw Error();
}

async function seed() {
  assert.equal(await db.user.count(), 0);
  assert.equal(await db.session.count(), 0);
  assert.equal(await db.upload.count(), 0);
  assert.equal(await db.answer.count(), 0);
  assert(!fs.existsSync(process.env.UPLOAD_DIR));
  const accounts = {};
  for (const role of ["TEACHER", "STUDENT"]) {
    const isTeacher = role === "TEACHER";
    const password = secret(), email = secret() + "@example.invalid";
    const name = role + " " + slot;
    await db.user.create({ data: {
      id: isTeacher ? teacherId : userId, name, email, role, emailVerifiedAt: new Date(),
      passwordHash: await bcrypt.hash(password, 12), consentAt: new Date(), timezone: "UTC",
      ...(isTeacher ? { teacherProfile: { create: { trialUntil: new Date(Date.now()+86400000) } } } : {}),
    } });
    accounts[role] = { email, password };
  }
  const student = await db.student.create({ data: {
    teacherId, userId, name: "Student " + slot, birthday: new Date("1990-01-01"),
    billRule: "manual", price: 0, status: "ACTIVE",
  } });
  const course = await db.course.create({ data: { teacherId, title: "Test course" } });
  const unit = await db.unit.create({ data: { courseId: course.id, title: "Test unit" } });
  const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Test lesson" } });
  const task = await db.task.create({ data: { templateId: template.id, type: "gap",
    section: "homework", title: "Practice", content: "One [two] three." } });
  const lesson = await db.lessonInstance.create({ data: {
    teacherId, studentId: student.id, templateId: template.id, status: "DONE", noBill: true,
    startsAt: new Date(Date.now()-86400000), homework: { create: { taskIds: [task.id], manual: true } },
  } });
  // A second, inactive lesson is an immutable control. The open exercise
  // legitimately receives periodic active-time updates from the browser.
  let draft, history;
  if (slot !== "run") {
    const data = { taskId: task.id, studentId: student.id, payload: { val: { "0": slot } } };
    draft = await db.answer.create({ data: { ...data, lessonInstanceId: lesson.id } });
    const past = await db.lessonInstance.create({ data: {
      teacherId, studentId: student.id, templateId: template.id, status: "DONE", noBill: true,
      startsAt: new Date(Date.now()-2*86400000),
    } });
    history = await db.answer.create({ data: {
      ...data, lessonInstanceId: past.id, status: "REVIEWED", attempts: 1, hwMs: 2000,
    } });
  }
  return { accounts, lessonId: lesson.id, taskId: task.id, draft, history };
}

async function page(mobile = false) {
  const ctx = await browser.newContext({ baseURL: base, locale: "ru-RU", serviceWorkers: "block",
    viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 900 }, isMobile: mobile });
  await ctx.route("**/*", route => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    denied++;
    return route.abort();
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(50000);
  return p;
}

async function login(account, role, mobile) {
  const p = await page(mobile);
  await p.goto("/" + role);
  await p.waitForURL(/\/login/);
  await p.locator("#email").fill(account.email);
  await p.locator("#password").fill(account.password);
  await p.getByRole("button", { name: "Войти", exact: true }).click();
  await p.waitForURL(new RegExp("/" + role + "(/|$)"));
  const home = role === "teacher" ? "/teacher/students" : "/student/profile";
  assert.equal((await p.goto(home)).status(), 200);
  assert.equal(new URL(p.url()).pathname, home);
  return p;
}

async function main() {
  isolated();
  assert(["A", "B", "reset", "run"].includes(slot));
  const key = (await input.next()).value;
  assert.match(key, /^[0-9a-f]{64}$/);
  process.env.DATABASE_URL = "postgresql://" + (image ? "fixture" : "postgres") + ":" + key + "@127.0.0.1:5432/agent_test";
  phase = "migrate";
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"],
    { timeout: 90000, stdio: "ignore" });
  db = new PrismaClient();
  phase = "seed";
  const { accounts, lessonId, taskId, draft, history } = await seed();
  phase = "server";
  await startServer();
  phase = "browser";
  browser = await chromium.launch({ executablePath: "/usr/lib/chromium/chromium",
    args: ["--no-sandbox", "--disable-background-networking", "--disable-dev-shm-usage"] });
  phase = "login";
  const teacher = await login(accounts.TEACHER, "teacher", false);
  const student = await login(accounts.STUDENT, "student", true);
  assert.equal(await db.session.count(), 2);
  await student.goto("/teacher/students");
  await student.waitForURL(/\/student(\/|$)/);
  await teacher.goto("/student/profile");
  await teacher.waitForURL(/\/teacher(\/|$)/);
  await teacher.goto("/teacher/students");
  await student.goto("/student/profile");
  phase = "files";
  const guest = await page();
  const marker = Buffer.from("lab-" + slot + "-" + secret());
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const multipart = { file: { name: "test.png", mimeType: "image/png", buffer: pixel } };
  assert.equal((await guest.request.post("/api/upload", { multipart })).status(), 401);
  const uploaded = await teacher.request.post("/api/upload", { multipart });
  assert.equal(uploaded.status(), 200);
  const { url } = await uploaded.json();
  assert.match(url, /^\/api\/files\//);
  assert.equal((await guest.request.get(url)).status(), 403);
  assert.equal((await guest.request.head(url)).status(), 403);
  const download = await student.request.get(url);
  assert.deepEqual(await download.body(), pixel);
  assert.match(download.headers()["cache-control"], /no-store/);
  // Deliberately identical user ID and storage path in all concurrent labs.
  const path = process.env.UPLOAD_DIR + "/sentinel";
  let checkMarker;
  if (image) {
    // A separate, unmodified application container owns the upload tmpfs.
    const bytes = Buffer.concat([pixel, marker]);
    const response = await teacher.request.post("/api/upload", {
      multipart: { file: { ...multipart.file, buffer: bytes } },
    });
    assert.equal(response.status(), 200);
    const saved = (await response.json()).url;
    assert.match(saved, /^\/api\/files\//);
    checkMarker = async () => assert.deepEqual(await (await student.request.get(saved)).body(), bytes);
  } else {
    fs.writeFileSync(path, marker, { flag: "wx" });
    await db.upload.create({ data: {
      ownerId: teacherId, path: "sentinel", name: "same.png", mime: "image/png", size: marker.length,
    } });
    checkMarker = async () => {
      assert.deepEqual(fs.readFileSync(path), marker);
      assert.deepEqual(await (await student.request.get("/api/files/sentinel")).body(), marker);
    };
  }
  await checkMarker();
  phase = "scenario";
  const scenario = require("/lab/scenario.cjs");
  await scenario({ teacher, student, lessonId, taskId });
  out("READY");
  assert.equal((await input.next()).value, "finish");
  phase = "preserve";
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: userId } })).name, "STUDENT " + slot);
  await checkMarker();
  if (history) {
    assert.deepEqual(await db.answer.findUniqueOrThrow({ where: { id: history.id } }), history);
    const current = await db.answer.findUniqueOrThrow({ where: { id: draft.id } });
    const { hwMs, updatedAt } = current;
    assert(hwMs >= draft.hwMs && updatedAt >= draft.updatedAt);
    if (hwMs === draft.hwMs) assert.deepEqual(updatedAt, draft.updatedAt);
    assert.deepEqual(current, { ...draft, hwMs, updatedAt });
  }
  assert.deepEqual(await (await teacher.request.get(url)).body(), pixel);
  assert.deepEqual(await (await student.request.get(url)).body(), pixel);
  phase = "revoke";
  await db.$transaction([
    db.user.update({ where: { id: teacherId }, data: { passwordHash: null } }),
    db.session.deleteMany({ where: { userId: teacherId } }),
  ]);
  assert.equal((await teacher.request.get(url)).status(), 403);
  assert.equal((await teacher.request.head(url)).status(), 403);
  await teacher.goto("/teacher/students");
  await teacher.waitForURL(/\/login/);
  await teacher.locator("#email").fill(accounts.TEACHER.email);
  await teacher.locator("#password").fill(accounts.TEACHER.password);
  await teacher.getByRole("button", { name: "Войти", exact: true }).click();
  await teacher.locator(".alert[role=alert]").waitFor();
  assert.equal(await db.session.count({ where: { userId: teacherId } }), 0);
  assert.deepEqual(await (await student.request.get(url)).body(), pixel);
  phase = "expiry";
  // Shorten the actual server-side lifetime and wait for it with the original cookie.
  await db.session.updateMany({ where: { userId }, data: { expiresAt: new Date(Date.now()+1500) } });
  assert.equal((await student.request.get(url)).status(), 200);
  await delay(1650);
  await student.goto("/student/profile");
  await student.waitForURL(/\/login/);
  assert.equal((await student.request.get(url)).status(), 403);
  assert.equal((await student.request.post("/api/upload", { multipart })).status(), 401);
  phase = "cleanup";
  isolated();
  if (image || scenario.noEgress || slot !== "run") {
    assert.equal(denied, 0);
    assert.equal(await db.delivery.count(), 0);
  }
  assert.equal(await db.delivery.count({ where: { status: "sent" } }), 0);
  await db.session.deleteMany();
  assert.equal(await db.session.count(), 0);
  await browser.close();
  await db.$disconnect();
  gateway.close();
  app?.kill();
  out("PASS revoked expired attachments preserved external=0");
}
main().then(() => process.exit(0)).catch(error => {
  // Only a bounded source location, never a URL, error text or stack trace.
  const line = phase === "scenario" && /\/lab\/scenario[.]cjs:([0-9]{1,4}):/.exec(error?.stack || "");
  out("FAIL " + phase + (line ? ":" + line[1] : ""));
  process.exit(1);
});
