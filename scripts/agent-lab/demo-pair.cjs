// Trusted #632 callback. Only the worker creates credentials and sessions.
// All SQL below is confined to one new disposable lab database, never a migration.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const os = require("node:os");
const { createRequire } = require("node:module");

const teacherId = "synthetic-teacher";
const controlId = "synthetic-learner";
const origin = "http://127.0.0.1:3100";

function isolated(teacher, student) {
  const env = process.env;
  assert.deepEqual(Object.keys(os.networkInterfaces()), ["lo"]);
  assert.equal(env.LAB_SLOT, "run");
  assert.equal(env.APP_URL, origin);
  assert.match(env.APP_VERSION, /^[a-f0-9]{40}$/);
  assert.equal(env.AI_PROVIDER, "mock");
  assert.equal(env.TELEGRAM_MOCK, "1");
  assert.equal(env.BILLING_SCHEDULER, "off");
  assert.equal(env.UPLOAD_DIR, "/tmp/uploads");
  assert(!env.SMTP_HOST && !env.TELEGRAM_BOT_TOKEN && !env.OWNER_EMAIL);
  for (const page of [teacher, student]) assert.equal(new URL(page.url()).origin, origin);
  const url = new URL(env.DATABASE_URL);
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.host, "127.0.0.1:5432");
  assert.equal(url.pathname, "/agent_test");
  assert.equal(url.search, "");
}

// Single-use workspace. A crash cannot transfer ownership: only the outer
// supervisor can dispose of the private containers and issue a new workspace.
async function reserve(tx, run) {
  await tx.$executeRaw`CREATE SCHEMA demo_lab`;
  await tx.$executeRaw`CREATE TABLE demo_lab.lease (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    owner uuid NOT NULL, deadline timestamp(3) NOT NULL DEFAULT
      (clock_timestamp() AT TIME ZONE 'UTC' + interval '5 minutes'))`;
  await tx.$executeRaw`INSERT INTO demo_lab.lease(owner) VALUES (${run}::uuid)`;
  await tx.$executeRaw`CREATE FUNCTION demo_lab.cap() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
    DECLARE until_at timestamp;
    BEGIN
      SELECT deadline INTO STRICT until_at FROM demo_lab.lease;
      IF until_at <= clock_timestamp() AT TIME ZONE 'UTC' THEN
        RAISE EXCEPTION 'demo_lease_expired';
      END IF;
      NEW."expiresAt" := least(NEW."expiresAt", until_at);
      RETURN NEW;
    END $$`;
  await tx.$executeRaw`CREATE TRIGGER demo_ttl BEFORE INSERT OR UPDATE ON "Session"
      FOR EACH ROW EXECUTE FUNCTION demo_lab.cap()`;
  await tx.$executeRaw`UPDATE "Session" SET "expiresAt" = "expiresAt"`;

  // The scenario only needs profile linking, role changes and a material grant.
  // Finance and external delivery remain blocked even for direct database writes.
  await tx.$executeRaw`CREATE FUNCTION demo_lab.deny() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'demo_write_denied'; END $$`;
  await tx.$executeRaw`DO $$ DECLARE t text; BEGIN
    FOREACH t IN ARRAY ARRAY['Delivery','Pack','Invoice','Plan','TeacherPayment','TeacherProfile',
                             'Group','AuthToken','Invite','TeacherInvite'] LOOP
      EXECUTE format('CREATE TRIGGER demo_block BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I
                      FOR EACH STATEMENT EXECUTE FUNCTION demo_lab.deny()', t);
    END LOOP;
  END $$`;
  // The teacher dashboard reconciles past PLANNED lessons on load.
  // Allow an empty UPDATE, reject any actual row change.
  await tx.$executeRaw`CREATE TRIGGER demo_lesson BEFORE INSERT OR UPDATE OR DELETE ON "LessonInstance"
    FOR EACH ROW EXECUTE FUNCTION demo_lab.deny()`;
  await tx.$executeRaw`CREATE TRIGGER demo_truncate BEFORE TRUNCATE ON "LessonInstance"
    FOR EACH STATEMENT EXECUTE FUNCTION demo_lab.deny()`;
  await tx.$executeRaw`CREATE TRIGGER demo_student BEFORE UPDATE OR DELETE OR TRUNCATE ON "Student"
    FOR EACH STATEMENT EXECUTE FUNCTION demo_lab.deny()`;
  await tx.$executeRaw`ALTER TABLE "Student" ADD CONSTRAINT demo_free CHECK
    ("teacherId" = 'synthetic-teacher' AND price IS NOT NULL AND price = 0 AND
     "billRule" IS NOT DISTINCT FROM 'manual' AND "payerChatId" IS NULL AND "payerContact" IS NULL
     AND "payType" = 'POSTPAID' AND "payerName" IS NULL AND "payerTgToken" IS NULL
     AND "remindEveryDays" IS NULL AND "packPrices" = '[]'::jsonb)`;
  // The only pre-existing card belongs to the control learner. An expression
  // index also serializes concurrent attempts to insert a second demo.
  await tx.$executeRaw`CREATE UNIQUE INDEX single_demo ON "Student" ((true))
    WHERE "userId" IS DISTINCT FROM 'synthetic-learner'`;
  await tx.$executeRaw`CREATE FUNCTION demo_lab.pair() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW."status" <> 'ACTIVE' OR NEW."userId" = 'synthetic-learner'
        OR NEW.email IS NOT NULL OR NEW.telegram IS NOT NULL OR NOT EXISTS (
          SELECT FROM public."User" u JOIN public."User" t ON t.id = u."linkedUserId"
          WHERE u.id = NEW."userId" AND t.id = 'synthetic-teacher' AND t."linkedUserId" = u.id
            AND t.role = 'TEACHER' AND u.role = 'STUDENT' AND NOT u."isAdmin"
            AND u.email ~ '^demo-[a-z0-9]+@cabinet[.]vibeon[.]invalid$'
            AND u."passwordHash" IS NULL AND u."telegramChatId" IS NULL
        ) THEN RAISE EXCEPTION 'demo_card_denied'; END IF;
      RETURN NEW;
    END $$`;
  await tx.$executeRaw`CREATE TRIGGER demo_pair BEFORE INSERT ON "Student"
    FOR EACH ROW EXECUTE FUNCTION demo_lab.pair()`;
}

async function owns(tx, run) {
  const rows = await tx.$queryRaw`SELECT singleton FROM demo_lab.lease
    WHERE owner=${run}::uuid AND deadline > clock_timestamp() AT TIME ZONE 'UTC' FOR UPDATE`;
  assert.equal(rows.length, 1, "workspace not owned or expired");
}

async function linked(tx, id) {
  return tx.student.findFirstOrThrow({
    where: { id, teacherId, status: "ACTIVE", price: 0, billRule: "manual",
      user: { role: "STUDENT", linkedUserId: teacherId, passwordHash: null, isAdmin: false,
              email: { startsWith: "demo-", endsWith: "@cabinet.vibeon.invalid" }, telegramChatId: null } },
    select: { id: true, userId: true },
  }).then(async pair => {
    assert(pair.userId && pair.userId !== controlId);
    assert.equal(await tx.user.count({ where: { id: teacherId, role: "TEACHER", linkedUserId: pair.userId } }), 1);
    return pair;
  });
}

// Probe each financial constraint independently with an otherwise valid
// two-way link. Never leave the fabricated link or a new row behind.
async function rejectedCard(db, run, extra, reason) {
  await assert.rejects(db.$transaction(async tx => {
    await owns(tx, run);
    const user = await tx.user.create({ data: { name: "Probe", role: "STUDENT",
      email: "demo-probe@cabinet.vibeon.invalid", linkedUserId: teacherId } });
    await tx.user.update({ where: { id: teacherId }, data: { linkedUserId: user.id } });
    await tx.student.create({ data: { teacherId, userId: user.id, name: "Probe", status: "ACTIVE",
      price: 0, billRule: "manual", ...extra } });
    throw new Error("unexpected card accepted");
  }), reason);
}

module.exports = async ({ teacher, student, lessonId }) => {
  isolated(teacher, student);
  const { PrismaClient } = createRequire("/app/package.json")("@prisma/client");
  const db = new PrismaClient();
  const run = randomUUID();
  try {
    const health = await (await teacher.request.get("/api/health")).json();
    assert(health.ok && health.db === "up" && health.version === process.env.APP_VERSION);
    const snapshot = () => db.lessonInstance.findUniqueOrThrow({
      where: { id: lessonId, teacherId, student: { userId: controlId, teacherId }, noBill: true },
      include: { homework: true, answers: true, template: true, student: true },
    });
    await db.$transaction(async tx => {
      assert.equal(await tx.user.count(), 2);
      for (const [id, role] of [[teacherId, "TEACHER"], [controlId, "STUDENT"]]) {
        assert.equal(await tx.user.count({ where: { id, role, email: { endsWith: "@example.invalid" },
          isAdmin: false, linkedUserId: null, telegramChatId: null } }), 1);
      }
      assert.equal(await tx.student.count(), 1);
      assert.equal(await tx.lessonInstance.count(), 1);
      assert.equal(await tx.materialAccess.count(), 0);
      assert.equal(await tx.delivery.count(), 0);
      await reserve(tx, run);
    });
    const initial = await snapshot();
    assert.equal(initial.answers.length, 0);
    await db.$transaction(async tx => {
      await owns(tx, run);
      await tx.answer.create({ data: { lessonInstanceId: lessonId, studentId: initial.studentId,
        taskId: initial.homework.taskIds[0], payload: { val: { "0": "control" } } } });
    });
    const before = await snapshot();
    await assert.rejects(db.$transaction(async tx => {
      await tx.$executeRaw`UPDATE demo_lab.lease SET deadline = timestamp '2000-01-01'`;
      await owns(tx, run);
    }), /workspace not owned/);
    assert(before.template && before.homework);
    await assert.rejects(db.$transaction(tx => owns(tx, randomUUID())), /workspace not owned/);
    const second = await db.$executeRaw`INSERT INTO demo_lab.lease(owner) VALUES (${randomUUID()}::uuid)
      ON CONFLICT DO NOTHING`;
    assert.equal(second, 0);
    for (const check of [
      () => db.$executeRaw`UPDATE "Invoice" SET amount=amount WHERE false`,
      () => db.$executeRaw`UPDATE "Delivery" SET status=status WHERE false`,
      () => db.$executeRaw`UPDATE "TeacherPayment" SET amount=amount WHERE false`,
      () => db.$executeRaw`UPDATE "Student" SET price=100 WHERE false`,
    ]) await assert.rejects(check(), /demo_write_denied/);

    for (const extra of [{ payType: "PACK" }, { payerName: "fixture" },
      { payerTgToken: "fixture" }, { remindEveryDays: 1 }]) {
      await rejectedCard(db, run, extra, /demo_free/);
    }
    assert.equal(await db.user.count(), 2);
    await teacher.goto("/teacher/profile");
    const demo = teacher.locator("#demo");
    await demo.getByRole("button", { name: "Создать тестового ученика" }).click();
    const open = demo.getByRole("button", { name: "Открыть кабинет ученика" });
    await open.waitFor();
    const id = (await db.student.findFirstOrThrow({ where: { teacherId, userId: { not: controlId } },
      select: { id: true } })).id;
    const pair = await linked(db, id);
    await assert.rejects(linked(db, before.studentId), { code: "P2025" });
    await assert.rejects(db.student.create({ data: { teacherId, name: "Unlinked", status: "ACTIVE",
      price: 0, billRule: "manual" } }), /demo_card_denied/);
    await rejectedCard(db, run, {}, { code: "P2002" });
    await linked(db, id);
    assert.equal(await db.student.count(), 2);
    const title = "Demo workspace · Northern lights";
    const material = await db.$transaction(async tx => {
      await owns(tx, run);
      await linked(tx, pair.id);
      return tx.lessonTemplate.create({ data: { unitId: before.template.unitId, title } });
    });

    await teacher.goto("/class/" + lessonId);
    await teacher.locator("header button").filter({ hasText: "Другой урок" }).click();
    const dialog = teacher.locator("dialog[open]").last();
    await dialog.getByText("Открыть доступ", { exact: true }).click();
    await dialog.getByLabel("Ученик или группа").selectOption("s:" + id);
    await dialog.getByText(title, { exact: true }).click();
    await dialog.getByRole("button", { name: /Открыть доступ · 1/ }).click();
    await dialog.getByRole("status").filter({ hasText: "Доступ открыт" }).waitFor();
    await teacher.goto("/teacher/profile");
    // switchCabinet performs a full navigation. Observe the original document
    // response before clicking instead of racing it with a second navigation.
    async function switchTo(button, path) {
      const [response] = await Promise.all([
        teacher.waitForResponse(r => r.request().isNavigationRequest() && r.url() === origin + path),
        button.click(),
      ]);
      assert.equal(response.status(), 200);
      await teacher.waitForURL(origin + path, { waitUntil: "load" });
    }
    await switchTo(open, "/student");
    await teacher.locator(".demobar").waitFor();
    await teacher.goto("/student/lessons");
    await teacher.getByText(title, { exact: true }).waitFor();
    assert.equal((await teacher.request.get("/class/" + lessonId)).status(), 404);
    await student.goto("/student/lessons");
    assert(!(await student.locator("body").innerText()).includes(title));
    await switchTo(teacher.locator(".demobar button"), "/teacher");
    assert.equal(await db.session.count({ where: { userId: pair.userId } }), 0);
    const [ttl] = await db.$queryRaw`SELECT bool_and("expiresAt" <= deadline) AS bounded
      FROM "Session" CROSS JOIN demo_lab.lease`;
    assert.equal(ttl.bounded, true);
    await db.$transaction(async tx => {
      await owns(tx, run);
      await linked(tx, id);
      assert.equal(await tx.materialAccess.count(), 1);
      assert.equal(await tx.materialAccess.count({ where: { studentId: id, templateId: material.id, source: "manual" } }), 1);
      assert.equal(await tx.delivery.count(), 0);
      assert.equal(await tx.invoice.count() + await tx.teacherPayment.count() + await tx.pack.count(), 0);
    });
    assert.deepEqual(await snapshot(), before);
    // No account deletion or shared-volume cleanup. The #632 supervisor owns
    // this one disposable database and revokes both remaining login sessions.
  } finally {
    await db.$disconnect();
  }
};

module.exports.noEgress = true;
