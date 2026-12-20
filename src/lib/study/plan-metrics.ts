import type { Prisma } from "@prisma/client";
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

// Same attempt and assignment as at confirmation. Reading, opening, marking a slot
// done or changing a filter does not set P1 lastAction. No changes to study minutes.
export function planReturned(
  plan: { studentId: string; target: HomeworkTarget; savedAt: number; version: number; creditedVersion?: number },
  row: (Row & { lesson: { studentId: string | null; live: unknown } }) | undefined,
) {
  const { target, savedAt } = plan;
  if (!row || row.lesson.studentId !== plan.studentId || plan.creditedVersion === plan.version ||
      resolveHomeworkTarget(row, target).status === "unavailable") return false;
  return row.steps.some(step => (step.batch ?? legacyHomeworkBatch) === target.batch &&
    (target.taskId === null || step.id === target.taskId) && step.phase !== "material" && step.phase !== "blocked" &&
    (activity(row.lesson.live, step.id, step.generation).lastAction ?? 0) > savedAt);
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
