// Disposable, empty local database only. Run with --conditions=react-server --import tsx.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { GET } from "../src/app/api/integrations/roadmap/route";
import { db } from "../src/lib/db";
import { readRoadmap } from "../src/lib/integrations/roadmap";
import { weekReport } from "../src/lib/billing/weekly";

const url = new URL(process.env.DATABASE_URL!);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/roadmap_read_fixture");
assert.equal(url.search, "");
assert.equal(process.env.BILLING_SCHEDULER, "off");
assert.ok(!process.env.ROADMAP_READ_GRANT && !process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
const teacherId = "hidden-teacher";
const sun = new Date("2027-01-10T20:59:59Z");
const mon = new Date("2027-01-10T21:00:00Z");
const current = (now = sun) => readRoadmap(teacherId, "2027-01-04", "2027-01-11", now);
const query = "from=2027-01-04&toExclusive=2027-01-11";
const token = () => "rm1_" + randomBytes(32).toString("base64url");
const key = token();
function configure(value: string, overrides = {}) {
  process.env.ROADMAP_READ_GRANT = JSON.stringify({
    teacherId, sha256: createHash("sha256").update(value).digest("hex"),
    scopes: ["schedule:read", "aggregates:read"], expiresAt: new Date(Date.now() + 60000).toISOString(),
    coverageFrom: "2026-12-01", coverageToExclusive: "2027-03-01", ...overrides,
  });
}
async function request(status: number, search = query, auth = key) {
  const result = await GET(new Request("https://example.invalid/api/integrations/roadmap?" + search,
    { headers: auth ? { Authorization: "Bearer " + auth } : { Cookie: "vo_session=synthetic" } }));
  assert.equal(result.status, status);
  assert.match(result.headers.get("Cache-Control")!, /no-store/);
  const data = await result.json();
  if (status !== 200) assert.equal(data, null);
  return data;
}

async function check() {
  assert.equal(await db.user.count(), 0);
  for (const id of [teacherId, "other"]) {
    await db.user.create({ data: { id, email: id + "@example.invalid", name: id, role: "TEACHER", teacherProfile: { create: {} } } });
  }
  for (const id of ["a","b","c","outside"]) {
    await db.student.create({ data: { id, teacherId: id === "outside" ? "other" : teacherId, name: "hidden-name", price: 999 } });
  }
  await request(401);
  process.env.ROADMAP_READ_GRANT = "{";
  await request(401);
  configure(key, { scopes: ["schedule:read"] });
  await request(401);
  configure(key);
  await request(401, query, "");
  await request(401, query, token());
  for (const invalid of [query + "&teacherId=other", query + "&from=2027-01-02", query + "&asOf=2027-01-11",
    "from=2027-02-30&toExclusive=2027-03-01", "from=2027-01-01&toExclusive=2027-02-02",
    "from=2027-01-01&toExclusive=2027-01-01", "from=2027-01-10&toExclusive=2027-01-01"]) await request(400, invalid);
  await request(403, "from=2026-11-30&toExclusive=2026-12-02");
  await request(200, "from=2027-01-01&toExclusive=2027-02-01");
  configure(key, { scopes: ["schedule:read", "aggregates:read", "write"] });
  await request(401);
  configure(key, { expiresAt: "2020-01-01T00:00:00Z" });
  await request(401);
  const rotated = token();
  configure(rotated);
  await request(401);
  await request(200, query, rotated);
  delete process.env.ROADMAP_READ_GRANT;
  await request(401, query, rotated);
  configure(key);
  const empty = (await current())!;
  assert.deepEqual(empty.aggregates, { currency: "RUB", received: 0, earned: 0, done: 0, minutes: 0,
    cancelled: 0, plannedCount: 0, plannedMinutes: 0 });

  const paidAt = new Date("2027-01-03T20:59:59.999Z");
  const bill = await db.invoice.create({ data: { studentId: "a", status: "PAID", amount: 4000, paidAt,
    kind: "pack", packLessons: 4, lessonIds: [], payerName: "hidden-payer" } });
  await db.pack.create({ data: { studentId: "a", startsAt: paidAt, lessonsTotal: 4, lessonsLeft: 2, price: 4000, invoiceId: bill.id } });
  const startsAt = new Date("2027-01-03T21:00:00Z");
  const common = { teacherId, studentId: "a", startsAt, price: 123, note: "hidden-note", durationMin: 60 };
  await db.invoice.createMany({ data: [
    { studentId: "outside", status: "PAID", amount: 9999, paidAt: startsAt, lessonIds: [] },
    { studentId: "b", status: "PROOF_SENT", amount: 222, paidAt: startsAt, lessonIds: [] },
    { studentId: "c", status: "PAID", amount: 333, paidAt: mon, lessonIds: [] },
  ] });
  await db.lessonInstance.createMany({ data: [
    { ...common, status: "DONE", deductedAt: startsAt },
    { ...common, startsAt: new Date("2027-01-05T11:00Z"), status: "MISSED", charged: true, deductedAt: sun },
    { ...common, teacherId: "other", studentId: "outside", status: "DONE" },
    { ...common, startsAt: mon, status: "DONE", movedFrom: new Date("2027-01-09T15:00Z") },
  ] });
  for (const now of [sun, mon]) {
    const report = (await current(now))!;
    assert.deepEqual(report.aggregates, { ...empty.aggregates, done: 1, minutes: 60, earned: 1000 });
    assert.deepEqual(report.intervals, [{ type: "lesson", label: "Урок", start: startsAt.toISOString(), end: "2027-01-03T22:00:00.000Z" }]);
  }
  assert.equal((await readRoadmap(teacherId, "2026-12-28", "2027-01-04", sun))!.aggregates.received, 4000);
  assert.equal((await weekReport(teacherId, "Europe/Moscow", mon)).cur.earned, 2000);
  assert.equal((await readRoadmap(teacherId, "2027-01-11", "2027-01-12", mon))!.aggregates.received, 333);

  const group = { ...common, slotId: "hidden-slot", startsAt: new Date("2027-01-06T09:00Z") };
  await db.lessonInstance.createMany({ data: [
    { ...group, status: "CANCELLED", studentId: "c" },
    { ...group, status: "DONE", price: 700 },
    { ...group, status: "DONE", studentId: "b", price: 800 },
    { ...common, status: "CANCELLED", startsAt: new Date("2027-01-06T15:00Z") },
    { ...common, startsAt: new Date("2027-01-10T20:30Z"), status: "PLANNED" },
  ] });
  await db.timeOff.createMany({ data: [
    { teacherId, weekly: true, startsAt: new Date("2026-12-29T08:00Z"), endsAt: new Date("2026-12-29T09:00Z"), note: "hidden" },
    { teacherId: "other", startsAt, endsAt: sun },
  ] });
  const result = (await current(new Date("2027-01-10T11:00Z")))!;
  assert.deepEqual(result.aggregates, { currency: "RUB", received: 0, earned: 2500, done: 2, minutes: 120,
    cancelled: 1, plannedCount: 1, plannedMinutes: 60 });
  assert.equal(result.intervals.length, 4);
  assert.equal(result.intervals[1].type, "personal");
  assert.equal(result.intervals.at(-1)!.end, mon.toISOString());
  const early = (await current(new Date("2027-01-03T20:59:59Z")))!;
  assert.equal(early.aggregates.done, 0);
  assert.equal(early.aggregates.earned, 0);
  assert.equal(early.aggregates.plannedCount, 3);
  const data = await request(200);
  assert.deepEqual(Object.keys(data).sort(), ["aggregates","coverage","from","intervals","timezone","toExclusive","updatedAt"]);
  assert.doesNotMatch(JSON.stringify(data), /hidden|outside|rm1_/);
  assert.deepEqual(data.intervals, result.intervals);
  await db.lessonInstance.updateMany({ where: { studentId: "b" }, data: { price: null } });
  const unknown = (await current())!;
  assert.equal(unknown.coverage, "partial");
  assert.equal(unknown.aggregates.earned, null);
  assert.equal(unknown.aggregates.done, 2);
  assert.equal((await current(new Date("2027-01-07T10:00Z")))!.aggregates.plannedCount, 1);
  await db.lessonInstance.create({ data: { ...common, status: "PLANNED", startsAt: new Date("2027-01-07T10:00Z") } });
  assert.equal((await current())!.aggregates.done, null);
  assert.equal(await db.lessonInstance.count({ where: { status: "PLANNED" } }), 2);
  assert.equal(await db.delivery.count(), 0);
  await db.invoice.create({ data: { studentId: "b", status: "PAID", amount: 321, lessonIds: [] } });
  assert.equal((await current())!.aggregates.received, null);
  await db.teacherProfile.update({ where: { userId: teacherId }, data: { blockedAt: new Date() } });
  await request(403);
  console.log("PASS Roadmap read: grant, isolation, Moscow, pack, group, schedule, coverage");
}
void check().finally(() => db.$disconnect());
