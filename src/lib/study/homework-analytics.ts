import "server-only";
import type { Prisma } from "@prisma/client";
import { modes, times, type Conditions } from "./fragments";
import { isHomeworkTarget, type HomeworkTarget } from "./homework-target";
import type { HomeworkPlan } from "./plan-store";

type AnalyticsBase = { id: string; studentId: string; lessonId: string; at: number };
export type PlanHistory = AnalyticsBase & {
  kind: "plan"; planId: string; planVersion: number; savedAt: number; start: number; end: number;
  target: HomeworkTarget; status: "scheduled" | "cancelled" | "removed";
};
export type ShortHistory = AnalyticsBase & {
  kind: "short"; minutes: Exclude<Conditions["minutes"], 0>; mode: Conditions["mode"]; target: HomeworkTarget | null;
};
type Entry = PlanHistory | ShortHistory;
type Writer = Pick<Prisma.TransactionClient, "$executeRaw">;
const retention = 180 * 24 * 60 * 60 * 1000;

async function save(tx: Writer, userId: string, entry: Entry) {
  await tx.$executeRaw`
    UPDATE "User" SET notify = jsonb_set(notify, '{homeworkPlanMetricsV1}',
      COALESCE(notify->'homeworkPlanMetricsV1', '{}'::jsonb) || jsonb_build_object('history',
        COALESCE((SELECT jsonb_object_agg(key, value) FROM (
          SELECT key, value FROM jsonb_each(COALESCE(notify->'homeworkPlanMetricsV1'->'history', '{}'::jsonb))
          WHERE (value->>'at')::bigint >= ${entry.at - retention} AND key <> ${entry.id}
          ORDER BY (value->>'at')::bigint DESC, key
          LIMIT 1023
        ) retained), '{}'::jsonb)
        || jsonb_build_object(${entry.id}::text, ${JSON.stringify(entry)}::jsonb)))
      WHERE id = ${userId} AND role = 'STUDENT'
        AND (NOT COALESCE(notify->'homeworkPlanMetricsV1'->'history' ? ${entry.id}::text, false)
          OR (${entry.kind} = 'plan' AND ${entry.kind === "plan" && entry.status !== "scheduled"}
            AND notify->'homeworkPlanMetricsV1'->'history'->${entry.id}::text->>'status' = 'scheduled'))`;
}

export async function recordPlanHistory(tx: Writer, userId: string, plan: HomeworkPlan, slot: string,
  status: PlanHistory["status"], at: number) {
  const { studentId, target, version, savedAt, start, end } = plan;
  if (start === undefined || end === undefined) return;
  const planId = plan.planId ?? slot;
  await save(tx, userId, { id: `plan:${slot}:${version}`, kind: "plan", studentId, lessonId: target.lessonId,
    at, planId, planVersion: version, savedAt, start, end, target, status });
}

export async function recordShortHistory(tx: Writer, userId: string, studentId: string, lessonId: string,
  conditions: Conditions, exposureId: string, target: HomeworkTarget | null, at: number) {
  if (!conditions.minutes || !/^[a-f0-9-]{36}$/.test(exposureId)) return;
  await save(tx, userId, { id: `short:${exposureId}`, kind: "short", studentId, lessonId,
    at, minutes: conditions.minutes, mode: conditions.mode, target });
}

export function readHomeworkStudyHistory(raw: unknown, studentId: string, from: number, to: number) {
  const history = (raw as { homeworkPlanMetricsV1?: { history?: Record<string, Entry> } } | null)?.homeworkPlanMetricsV1?.history ?? {};
  const entries = Object.values(history).filter(entry => {
    if (entry?.studentId !== studentId || typeof entry.id !== "string" ||
      typeof entry.lessonId !== "string" || !Number.isSafeInteger(entry.at) ||
      entry.at < Math.max(from, to - retention)) return false;
    if (entry.kind === "short") return entry.at < to && entry.minutes > 0 && times.includes(entry.minutes) && modes.includes(entry.mode) &&
      (entry.target === null || isHomeworkTarget(entry.target) && entry.target.lessonId === entry.lessonId);
    return entry.kind === "plan" && isHomeworkTarget(entry.target) && entry.target.lessonId === entry.lessonId &&
      Number.isSafeInteger(entry.planVersion) && typeof entry.planId === "string" && Number.isSafeInteger(entry.savedAt) &&
      entry.savedAt < to && entry.savedAt <= entry.at &&
      Number.isSafeInteger(entry.start) && Number.isSafeInteger(entry.end) && entry.start < entry.end &&
      ["scheduled", "cancelled", "removed"].includes(entry.status);
  });
  return homeworkStudyHistoryAt(entries, to);
}

export function homeworkStudyHistoryAt(entries: readonly Entry[], to: number): Entry[] {
  return entries.flatMap((entry): Entry[] => {
    if (entry.kind === "short") return entry.at < to ? [entry] : [];
    if (entry.savedAt >= to) return [];
    return entry.at < to ? [entry] : [{ ...entry, at: entry.savedAt, status: "scheduled" }];
  });
}
