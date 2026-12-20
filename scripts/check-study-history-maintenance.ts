// Run only in an empty, disposable local PostgreSQL database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { createHistoryMaintenance } from "../src/lib/study/history-maintenance";
import { readHomeworkStudyHistory, recordShortHistory } from "../src/lib/study/homework-analytics";

const hour = 3600_000;
const day = 24 * hour;
const now = Date.now();
const cutoff = now - 90 * day;
const studentId = randomUUID();
const lessonId = randomUUID();
const entry = (at: number) => ({
  kind: "short", id: "short:" + randomUUID(), studentId, lessonId, at, minutes: 5, mode: "silent", target: null,
});
const expired = entry(cutoff - 1);
const boundary = entry(cutoff);
const recent = entry(now - 1);
// A late cancellation must not reset the retention clock of an old plan.
const cancelled = {
  kind: "plan", id: "plan:" + randomUUID(), studentId, lessonId, at: now - 1, savedAt: cutoff - day,
  planId: randomUUID(), planVersion: 1, start: now, end: now + hour, status: "cancelled",
  target: { lessonId, batch: "fixture", taskId: null, version: "v1" },
};
const history = { old: expired, cancelled, edge: boundary, new: recent };
const other = { email: { lessons: true }, homeworkPlansV1: { active: { version: 3 } } };
const metrics = { created: 7, cancelled: 2 };
const data = { ...other, homeworkPlanMetricsV1: { ...metrics, history } };

async function checkClock() {
  let calls = 0;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const tick = createHistoryMaintenance(async () => { calls++; await waiting; return true; });
  const first = tick(now);
  await tick(now + 60000);
  assert.equal(calls, 1);
  release();
  await first;
  await tick(now + hour - 1);
  assert.equal(calls, 1);
  await tick(now + hour);
  await tick(now + 10 * day);
  assert.equal(calls, 3);

  let attempts = 0;
  const retry = createHistoryMaintenance(async () => {
    if (++attempts === 1) throw Error("synthetic private detail");
    return true;
  });
  const log = console.error;
  const errors: unknown[][] = [];
  try {
    console.error = (...args) => errors.push(args);
    await retry(now);
    await retry(now + 60000);
  } finally { console.error = log; }
  assert.equal(attempts, 2);
  assert.deepEqual(errors, [["[study] history_cleanup_failed"]]);
}

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/p3_history_test" && !url.search);
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
  assert.equal(await db.user.count(), 0);
  await checkClock();
  process.env.HOMEWORK_P3_STUDY_HISTORY = "off";
  const user = await db.user.create({ data: { name: "Fixture", email: "fixture@example.invalid", role: "STUDENT", notify: data } });
  const untouched = { ...other, homeworkPlanMetricsV1: { created: 9, history: { new: recent } } };
  const second = await db.user.create({ data: { name: "Second", email: "other@example.invalid", role: "STUDENT", notify: untouched } });
  const read = async (id = user.id) => (await db.user.findUniqueOrThrow({ where: { id }, select: { notify: true } })).notify;
  try {
    const tick = createHistoryMaintenance();
    const info = console.info;
    const marks: unknown[][] = [];
    const start = Date.now();
    try {
      console.info = (...args) => marks.push(args);
      await db.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(542, 547)`;
        await tick(now);
        assert.deepEqual(await read(), data);
      });
      assert.deepEqual(marks, []);
      await tick(now);
      await tick(now);
      assert.equal(marks.length, 1);
      const stamp = new Date(String(marks[0][1]));
      assert.ok(+stamp >= start && +stamp <= Date.now());
      assert.deepEqual(marks[0], ["[study] history_cleanup_completed", stamp.toISOString()]);
    } finally { console.info = info; }
    const expected = { ...other, homeworkPlanMetricsV1: { ...metrics, history: { edge: boundary, new: recent } } };
    assert.deepEqual(await read(), expected, "Remove only expired entries, keeping the exact 90-day boundary");
    await createHistoryMaintenance()(now);
    assert.deepEqual(await read(), expected);
    assert.deepEqual(await read(second.id), untouched);
    await tick(now + 2 * day);
    assert.deepEqual(await read(), { ...other, homeworkPlanMetricsV1: { ...metrics, history: { new: recent } } });
    console.log("Clock, retry, replica lock, restart, strict boundary, idle account and counters passed");

    // A write in progress must survive the UPDATE, including other JSON keys.
    await db.user.update({ where: { id: user.id }, data: { notify: data } });
    const exposure = randomUUID();
    let pending!: Promise<void>;
    await db.$transaction(async tx => {
      process.env.HOMEWORK_P3_STUDY_HISTORY = "on";
      await recordShortHistory(tx, user.id, studentId, lessonId, { minutes: 5, mode: "silent" }, exposure, null, now - 1);
      process.env.HOMEWORK_P3_STUDY_HISTORY = "off";
      pending = createHistoryMaintenance()(now);
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    await pending;
    const saved = await read() as { homeworkPlanMetricsV1: { history: Record<string, { at: number }> } };
    const { ["short:" + exposure]: added, ...kept } = saved.homeworkPlanMetricsV1.history;
    assert.equal(added?.at, now - 1);
    assert.deepEqual(kept, expected.homeworkPlanMetricsV1.history);
    assert.equal(await db.delivery.count(), 0);
    assert.equal(await db.notification.count(), 0);
    console.log("Concurrent writer preserved, no notifications or deliveries");

    const past = readHomeworkStudyHistory(data, studentId, -Infinity, now - day);
    assert.equal(past.length, 0, "Expired history must be hidden in past periods");
    console.log("Historical read before sweep excludes expired events");
  } finally {
    await db.user.deleteMany({ where: { id: { in: [user.id, second.id] } } });
  }
}

main().catch(error => {
  console.error("Synthetic history check failed", error instanceof Error ? error.name : "unknown",
    error instanceof assert.AssertionError && !error.generatedMessage ? error.message : "");
  process.exitCode = 1;
}).finally(() => db.$disconnect());
