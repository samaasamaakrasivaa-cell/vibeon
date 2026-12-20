import "server-only";
import type { Prisma } from "@prisma/client";
import { isHomeworkTarget, type HomeworkTarget } from "./homework-target";

export type HomeworkPlan = {
  planId?: string; studentId: string; version: number; optIn: boolean; target: HomeworkTarget; savedAt: number; creditedVersion?: number;
};
export function readPlans(raw: unknown): Record<string, HomeworkPlan> {
  const entries = (raw as { homeworkPlansV1?: Record<string, HomeworkPlan> } | null)?.homeworkPlansV1;
  if (!entries || typeof entries !== "object") return {};
  return Object.fromEntries(Object.entries(entries).filter(([id, p]) =>
    id.startsWith("hwp_") && (p?.planId === undefined || /^hwp_[\w-]{1,100}$/.test(p.planId)) && typeof p?.studentId === "string" && Number.isSafeInteger(p.version) && p.version > 0 &&
    typeof p.optIn === "boolean" && Number.isFinite(p.savedAt) && isHomeworkTarget(p.target)));
}

export async function writePlans(tx: Prisma.TransactionClient, userId: string, plans: Record<string, HomeworkPlan>) {
  await tx.$executeRaw`UPDATE "User" SET "notify" = jsonb_set("notify", '{homeworkPlansV1}', ${JSON.stringify(plans)}::jsonb)
    WHERE id = ${userId}`;
}

export function sameGoal(a: HomeworkTarget, b: HomeworkTarget) {
  return a.lessonId === b.lessonId && a.taskId === b.taskId && a.batch === b.batch && a.version === b.version;
}
