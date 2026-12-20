import type { Prisma } from "@prisma/client";
import { homeworkFor } from "../homework";
import { readPlans, type HomeworkPlan } from "./plan-store";
import { legacyHomeworkBatch } from "../class/homework-batches";
import { activity } from "../homework-milestones";
import { modes, times } from "./fragments";
import { resolveHomeworkTarget, type HomeworkTarget } from "./homework-target";

type Writer = Pick<Prisma.TransactionClient, "$executeRaw">;
type Choice = { kind: "filter" | "open"; minutes: number; mode: string; count: number };
type Metric = "created" | "moved" | "cancelled" | "continue" | Choice;
type Row = NonNullable<Parameters<typeof resolveHomeworkTarget>[0]>;

// Only bounded counters. Never store an event payload, a class URL or an answer.
export async function recordPlanMetric(tx: Writer, userId: string, event: Metric) {
  let key: string, matches = 0;
  if (typeof event === "string") {
    if (!["created", "moved", "cancelled", "continue"].includes(event)) return;
    key = event;
  } else {
    if (!event || !["filter", "open"].includes(event.kind) ||
        !times.some(t => t === event.minutes) || !modes.some(m => m === event.mode) ||
        !Number.isSafeInteger(event.count) || event.count < 0 || event.count > 10_000) return;
    key = `${event.kind}:${event.minutes}:${event.mode}`;
    matches = event.count;
  }
  await tx.$executeRaw`
    UPDATE "User" SET notify = jsonb_set(notify, '{homeworkPlanMetricsV1}',
      COALESCE(notify->'homeworkPlanMetricsV1','{}'::jsonb) || jsonb_build_object(
        ${key}::text, jsonb_build_object(
          'events', COALESCE((notify->'homeworkPlanMetricsV1'->${key}::text->>'events')::bigint,0) + 1,
          'matches', COALESCE((notify->'homeworkPlanMetricsV1'->${key}::text->>'matches')::bigint,0) + ${matches}::bigint
        )
      )
    ) WHERE id = ${userId} AND role = 'STUDENT'`;
}

type Plan = Pick<HomeworkPlan, "studentId" | "target" | "savedAt" | "version" | "creditedVersion" | "firstActionAt" | "planId">;
type ActionRow = Row & { lesson: { studentId: string | null; live: unknown } };
function inTarget(step: Row["steps"][number], target: HomeworkTarget) {
  return (step.batch ?? legacyHomeworkBatch) === target.batch && (target.taskId === null || step.id === target.taskId)
    && !step.locked && step.phase !== "material" && step.phase !== "blocked";
}

// Reconcile explicit submissions, uploads and revisions from P1. A moving lastAction
// cannot establish the first action of a new plan on a partially completed exercise.
export function firstPlanAction(plan: Plan, row: ActionRow | undefined) {
  const { target, savedAt } = plan;
  if (!row || row.lesson.studentId !== plan.studentId ||
      resolveHomeworkTarget(row, target).status === "unavailable") return;
  let first = Infinity;
  for (const step of row.steps) {
    if (!inTarget(step, target)) continue;
    const mark = activity(row.lesson.live, step.id, step.generation);
    for (const at of [plan.firstActionAt, mark.started, mark.completed, mark.resubmitted,
      !plan.planId || step.type === "record" || step.type === "speak" ? mark.lastAction : undefined]) {
      if (at && at > savedAt && at < first) first = at;
    }
  }
  return Number.isFinite(first) ? first : undefined;
}

export function planReturned(plan: Plan, row: ActionRow | undefined) {
  return plan.creditedVersion !== plan.version && firstPlanAction(plan, row) !== undefined;
}

// Only the first answer after planning needs a query. Run after committing the answer:
// the planner locks User before LessonInstance, never take those locks in reverse.
export async function capturePlanAction(
  db: Prisma.TransactionClient, user: { id: string; notify: unknown },
  studentId: string, lessonId: string, taskId: string, at: number, batch = legacyHomeworkBatch,
) {
  const pending = Object.entries(readPlans(user.notify)).filter(([, p]) =>
    p.studentId === studentId && p.target.lessonId === lessonId && p.target.batch === batch &&
    (p.target.taskId === taskId || p.target.taskId === null) && p.savedAt < at &&
    (p.firstActionAt ?? Infinity) > at);
  if (!pending.length) return;
  const [row] = await homeworkFor({ studentId }, [lessonId], db);
  const step = row?.steps.find(s => s.id === taskId);
  if (!step || row.lesson.studentId !== studentId) return;
  for (const [slotId, plan] of pending) {
    if (!inTarget(step, plan.target) || resolveHomeworkTarget(row, plan.target).status === "unavailable") continue;
    // Concurrent successful requests can finish out of order. Always keep the earliest.
    const first = Math.min(at, firstPlanAction(plan, row) ?? Infinity);
    await db.$executeRaw`
      UPDATE "User" SET notify = jsonb_set(notify, ARRAY['homeworkPlansV1',${slotId}::text,'firstActionAt'], to_jsonb(${first}::bigint))
      WHERE id = ${user.id} AND role = 'STUDENT'
        AND notify->'homeworkPlansV1'->${slotId}::text->'version' = to_jsonb(${plan.version}::bigint)
        AND notify->'homeworkPlansV1'->${slotId}::text->>'studentId' = ${studentId}
        AND COALESCE((notify->'homeworkPlansV1'->${slotId}::text->>'firstActionAt')::bigint, ${first}::bigint+1) > ${first}::bigint`;
  }
}

// Stamp and increment together. A concurrent read, move or cancellation cannot
// credit a replacement plan. Call before dropping a binding in the slot transaction.
export async function recordReturns(tx: Writer, userId: string, credits: { slotId: string; version: number }[]) {
  for (const { slotId, version } of credits) {
    await tx.$executeRaw`
      UPDATE "User" SET notify = jsonb_set(
        jsonb_set(notify, ARRAY['homeworkPlansV1',${slotId}::text,'creditedVersion'], to_jsonb(${version}::bigint)),
        '{homeworkPlanMetricsV1}', COALESCE(notify->'homeworkPlanMetricsV1','{}'::jsonb) ||
          jsonb_build_object('returned', COALESCE((notify->'homeworkPlanMetricsV1'->>'returned')::bigint,0) + 1)
      ) WHERE id = ${userId} AND role = 'STUDENT'
        AND notify->'homeworkPlansV1'->${slotId}::text->'version' = to_jsonb(${version}::bigint)
        AND notify->'homeworkPlansV1'->${slotId}::text->'creditedVersion' IS DISTINCT FROM to_jsonb(${version}::bigint)`;
  }
}
