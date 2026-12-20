import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { db } from "../src/lib/db";
import { milestonesKey } from "../src/lib/homework-milestones";
import { describeHomework } from "../src/lib/homework-progress";
import { homeworkTarget } from "../src/lib/study/homework-target";
import { planReturned, recordPlanMetric, recordReturns } from "../src/lib/study/plan-metrics";
import { KIND } from "../src/lib/study/kinds";

test("Only a server action on the planned work after confirmation counts", () => {
  const steps = ["a","b","c"].map((id, i) => ({
    ...describeHomework({ id, type: "essay", content: "", options: {} }, {}),
    batch: i === 2 ? "another" : "batch",
  }));
  const marks = {
    "a:0": { seen: 4, opened: 4, lastAction: 3 },
    "b:0": { lastAction: 5 },
    "c:0": { lastAction: 6 },
  };
  const row = {
    lesson: { id: "lesson", studentId: "student", homework: { dueAt: null }, live: { [milestonesKey]: marks } },
    steps, actions: steps, title: "Test", assignedTasks: steps.map(({id}) => ({ id, title: "" })),
  };
  const plan = { studentId: "student", version: 1, savedAt: 3, target: homeworkTarget("lesson", steps, steps[0]) };
  const series = { ...plan, target: homeworkTarget("lesson", steps, steps[0], true) };
  assert.equal(planReturned(plan, row), false);
  assert.equal(planReturned(series, row), true);
  marks["b:0"].lastAction = 2;
  assert.equal(planReturned(series, row), false);
  marks["a:0"].lastAction = 7;
  assert.equal(planReturned(plan, row), true);
  assert.equal(planReturned({ ...plan, studentId: "other" }, row), false);
  assert.equal(planReturned({ ...plan, creditedVersion: 1 }, row), false);
  assert.equal(planReturned({ ...plan, version: 2, savedAt: 8 }, row), false);
  assert.equal(planReturned(plan, undefined), false);
  steps[0].phase = "completed";
  assert.equal(planReturned(plan, { ...row, actions: steps.slice(1) }), true);
  steps[0].planVersion = 1;
  assert.equal(planReturned(plan, row), false);
  steps[0].generation++;
  assert.equal(planReturned(series, row), false);
  assert.equal(KIND.homework.self || KIND.words.self, false);
});

test("Concurrent credits and bounded counters on local PostgreSQL", { skip: !process.env.DATABASE_URL }, async () => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
  const binding = { slotId: "hwp_test", version: 2 };
  const user = await db.user.create({ data: {
    name: "Student", role: "STUDENT", email: randomUUID() + "@example.invalid",
    notify: { quiet: [22, 7], homeworkPlansV1: { hwp_test: { version: 2 } } },
  } });
  try {
    const event = { kind: "filter", minutes: 5, mode: "noMic", count: 2, extra: "excluded" } as const;
    await Promise.all([
      recordPlanMetric(db, user.id, event),
      recordPlanMetric(db, user.id, { ...event, count: 0 }),
      recordPlanMetric(db, user.id, { ...event, mode: "unknown" }),
      recordPlanMetric(db, user.id, { ...event, kind: "open" }),
      recordPlanMetric(db, user.id, "created"),
      recordPlanMetric(db, user.id, "moved"),
      recordPlanMetric(db, user.id, "cancelled"),
      recordPlanMetric(db, user.id, "continue"),
      recordReturns(db, user.id, [{ ...binding, version: 1 }, binding]),
      recordReturns(db, user.id, [binding]),
    ]);
    const result = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { notify: true } });
    assert.deepEqual(result.notify, {
      quiet: [22, 7],
      homeworkPlansV1: { hwp_test: { version: 2, creditedVersion: 2 } },
      homeworkPlanMetricsV1: {
        "filter:5:noMic": { events: 2, matches: 2 },
        "open:5:noMic": { events: 1, matches: 2 },
        created: { events: 1, matches: 0 }, moved: { events: 1, matches: 0 },
        cancelled: { events: 1, matches: 0 }, continue: { events: 1, matches: 0 }, returned: 1,
      },
    });
  } finally {
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});
