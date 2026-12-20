import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { db } from "../src/lib/db";
import { milestonesKey } from "../src/lib/homework-milestones";
import { describeHomework } from "../src/lib/homework-progress";
import { homeworkTarget } from "../src/lib/study/homework-target";
import { capturePlanAction, firstPlanAction, planReturned, recordPlanMetric, recordReturns } from "../src/lib/study/plan-metrics";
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
  const recent = { ...plan, planId: "plan", firstActionAt: 4 };
  assert.equal(firstPlanAction(recent, row), 4);
  assert.equal(firstPlanAction({ ...recent, firstActionAt: undefined }, row), undefined);
  const submitted = { ...row, lesson: { ...row.lesson, live: {
    [milestonesKey]: { "a:0": { started: 1, completed: 8, resubmitted: 9, lastAction: 10 } },
  } } };
  assert.equal(firstPlanAction({ ...recent, firstActionAt: undefined }, submitted), 8);
  assert.equal(firstPlanAction({ ...recent, firstActionAt: undefined, savedAt: 8 }, submitted), 9);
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
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && /(?:test|p2)/i.test(url.pathname));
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

test("Only the earliest confirmed action on a current target survives out-of-order effects", { skip: !process.env.DATABASE_URL }, async () => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && /(?:test|p2)/i.test(url.pathname));
  const tag = randomUUID();
  const teacher = await db.user.create({ data: {
    name: "Teacher", role: "TEACHER", email: tag + "t@example.invalid", teacherProfile: { create: {} },
  } });
  const user = await db.user.create({ data: { name: "Student", role: "STUDENT", email: tag + "@example.invalid" } });
  try {
    const teacherId = teacher.id;
    const { id: studentId } = await db.student.create({ data: { teacherId, userId: user.id, name: "Test", status: "ACTIVE" } });
    const course = await db.course.create({ data: { title: "Test", teacherId } });
    const unit = await db.unit.create({ data: { title: "Test", courseId: course.id } });
    const { id: templateId } = await db.lessonTemplate.create({ data: { title: "Test", unitId: unit.id } });
    const { id: taskId } = await db.task.create({ data: { templateId, type:"essay", section:"homework", title:"Task", content:"Text", order:0 } });
    const lesson = await db.lessonInstance.create({ data: {
      teacherId, studentId, templateId, startsAt: new Date(), status: "DONE",
      homework: { create: { taskIds: [taskId], manual: true } },
      live: { [milestonesKey]: { [taskId + ":0"]: { started: 1, lastAction: 30 } } },
    } });
    const step = describeHomework({ id: taskId, type: "essay", content: "Text", options: {} }, {});
    const target = homeworkTarget(lesson.id, [step], step);
    const valid = { studentId, version: 1, savedAt: 10, planId:"hwp_ref", optIn:false, target };
    const plans = { hwp_test: valid, hwp_stale: { ...valid, target: { ...target, version: "stale" } } };
    const snapshot = await db.user.update({ where: { id: user.id }, data: { notify: { homeworkPlansV1: plans } } });
    const send = (at: number) => capturePlanAction(db, snapshot, studentId, lesson.id, taskId, at);
    await Promise.all([send(25), send(20), send(9)]);
    const read = async () => (await db.user.findUniqueOrThrow({ where: { id:user.id }, select: { notify: true } })).notify;
    assert.deepEqual(await read(), { homeworkPlansV1: { ...plans, hwp_test: { ...valid, firstActionAt: 20 } } });
    await db.user.update({ where: { id:user.id }, data: { notify: { homeworkPlansV1: { hwp_test: { ...valid, version: 2 } } } } });
    await send(15);
    assert.deepEqual(await read(), { homeworkPlansV1: { hwp_test: { ...valid, version: 2 } } });
  } finally {
    await db.user.deleteMany({ where: { id: { in: [teacher.id, user.id] } } });
    await db.$disconnect();
  }
});
