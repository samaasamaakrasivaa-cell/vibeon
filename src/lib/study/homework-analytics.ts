import "server-only";
import { studyHistoryAllowed } from "./history-scope";
import { Prisma } from "@prisma/client";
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
  openedAt?: number;
};
type Entry = PlanHistory | ShortHistory;
type Writer = Pick<Prisma.TransactionClient, "$executeRaw" | "$queryRaw">;
const retention = 90 * 24 * 60 * 60 * 1000;
// Guard casts so a damaged event cannot stop retention for other users.
const historyTime = Prisma.sql`CASE
  WHEN value->>'at' ~ '^[0-9]{1,16}$' THEN (value->>'at')::bigint
END`;
const firstHistoryTime = Prisma.sql`CASE
  WHEN value->>'kind' = 'plan' THEN CASE
    WHEN value->>'savedAt' ~ '^[0-9]{1,16}$' AND ${historyTime} IS NOT NULL
      THEN (value->>'savedAt')::bigint END
  WHEN value->>'kind' = 'short' THEN ${historyTime}
END`;

async function save(tx: Writer, userId: string, entry: Entry) {
  if (!await studyHistoryAllowed(tx, { userId, studentId: entry.studentId, lessonId: entry.lessonId })) return;
  const firstAt = entry.kind === "plan" ? entry.savedAt : entry.at;
  if (firstAt < entry.at - retention) return;
  await tx.$executeRaw`
    UPDATE "User" SET notify = jsonb_set(notify, '{homeworkPlanMetricsV1}',
      COALESCE(notify->'homeworkPlanMetricsV1', '{}'::jsonb) || jsonb_build_object('history',
        COALESCE((SELECT jsonb_object_agg(key, value) FROM (
          SELECT key, value FROM jsonb_each(COALESCE(notify->'homeworkPlanMetricsV1'->'history', '{}'::jsonb))
          WHERE ${firstHistoryTime} >= ${entry.at - retention} AND key <> ${entry.id}
          ORDER BY ${historyTime} DESC, key
          LIMIT 1023
        ) retained), '{}'::jsonb)
        || jsonb_build_object(${entry.id}::text, ${JSON.stringify(entry)}::jsonb)))
      WHERE id = ${userId} AND role = 'STUDENT'
        AND (NOT COALESCE(notify->'homeworkPlanMetricsV1'->'history' ? ${entry.id}::text, false)
          OR (${entry.kind} = 'plan' AND ${entry.kind === "plan" && entry.status !== "scheduled"}
            AND notify->'homeworkPlanMetricsV1'->'history'->${entry.id}::text->>'status' = 'scheduled'))`;
}

/** Call from the maintenance loop even when event recording is disabled. */
export async function purgeHomeworkStudyHistory(tx: Pick<Writer, "$executeRaw">, at: number) {
  const cutoff = at - retention;
  return tx.$executeRaw`
    UPDATE "User" SET notify = jsonb_set(notify, '{homeworkPlanMetricsV1,history}', COALESCE((
      SELECT jsonb_object_agg(key, value)
      FROM jsonb_each(notify->'homeworkPlanMetricsV1'->'history')
      WHERE ${firstHistoryTime} >= ${cutoff}
    ), '{}'::jsonb))
    WHERE jsonb_typeof(notify->'homeworkPlanMetricsV1'->'history') = 'object'
      AND EXISTS (
        SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(notify->'homeworkPlanMetricsV1'->'history') = 'object'
          THEN notify->'homeworkPlanMetricsV1'->'history' ELSE '{}'::jsonb END)
        WHERE (${firstHistoryTime} >= ${cutoff}) IS NOT TRUE
      )`;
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

export async function recordShortOpening(tx: Writer, userId: string, studentId: string, target: HomeworkTarget, exposureId: string, at: number) {
  if (!/^[a-f0-9-]{36}$/.test(exposureId) || !await studyHistoryAllowed(tx, { userId, studentId, lessonId: target.lessonId })) return;
  const id = "short:" + exposureId;
  await tx.$executeRaw`
    UPDATE "User" SET notify = jsonb_set(notify, ARRAY['homeworkPlanMetricsV1','history',${id},'openedAt'], to_jsonb(${at}::bigint))
    WHERE id = ${userId} AND role = 'STUDENT'
      AND notify->'homeworkPlanMetricsV1'->'history'->${id}->>'studentId' = ${studentId}
      AND notify->'homeworkPlanMetricsV1'->'history'->${id}->'target' = ${JSON.stringify(target)}::jsonb
      AND notify->'homeworkPlanMetricsV1'->'history'->${id}->'openedAt' IS NULL
      AND ${at} BETWEEN (notify->'homeworkPlanMetricsV1'->'history'->${id}->>'at')::bigint
        AND (notify->'homeworkPlanMetricsV1'->'history'->${id}->>'at')::bigint +
          (notify->'homeworkPlanMetricsV1'->'history'->${id}->>'minutes')::bigint * 60000`;
}

export async function confirmedShortSession(tx: Prisma.TransactionClient, userId: string, studentId: string,
  target: HomeworkTarget, exposureId: unknown, at: number) {
  if (typeof exposureId !== "string" || !/^[a-f0-9-]{36}$/.test(exposureId)) return;
  const account = await tx.student.findFirst({ where: { id: studentId, userId, user: { role: "STUDENT" } },
    select: { user: { select: { notify: true } } } });
  if (!account?.user) return;
  const key = "short:" + exposureId;
  const entry = readHomeworkStudyHistory(account.user.notify, studentId, at - 15 * 60_000, at + 1).find(
    (record): record is ShortHistory => record.kind === "short" && record.id === key);
  if (!entry?.target || !Number.isSafeInteger(entry.openedAt) || entry.openedAt! > at || entry.openedAt! < entry.at ||
      at > entry.at + entry.minutes * 60_000) return;
  if (entry.target.lessonId !== target.lessonId || entry.target.taskId !== target.taskId ||
      entry.target.batch !== target.batch || entry.target.version !== target.version) return;
  return key;
}

export function readHomeworkStudyHistory(raw: unknown, studentId: string, from: number, to: number, now = Date.now()) {
  const history = (raw as { homeworkPlanMetricsV1?: { history?: Record<string, Entry> } } | null)?.homeworkPlanMetricsV1?.history ?? {};
  const oldest = Math.max(to, now) - retention;
  const entries = Object.values(history).filter(entry => {
    if (entry?.studentId !== studentId || typeof entry.id !== "string" ||
      typeof entry.lessonId !== "string" || !Number.isSafeInteger(entry.at) ||
      entry.at < Math.max(from, oldest)) return false;
    if (entry.kind === "short") return entry.at < to && entry.minutes > 0 && times.includes(entry.minutes) && modes.includes(entry.mode) &&
      (entry.target === null || isHomeworkTarget(entry.target) && entry.target.lessonId === entry.lessonId);
    return entry.kind === "plan" && isHomeworkTarget(entry.target) && entry.target.lessonId === entry.lessonId &&
      Number.isSafeInteger(entry.planVersion) && typeof entry.planId === "string" && Number.isSafeInteger(entry.savedAt) &&
      entry.savedAt < to && entry.savedAt <= entry.at && entry.savedAt >= oldest &&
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
