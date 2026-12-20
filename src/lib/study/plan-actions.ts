"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "../auth/session";
import { db } from "../db";
import { homeworkFor } from "../homework";
import { fragmentRules, fragments, modes, times, type Conditions } from "./fragments";
import type { HomeworkTarget } from "./homework-target";
import { planFlags } from "./plan-flags";
import { recordPlanMetric } from "./plan-metrics";
import { changePlan, previewPlan, type Change } from "./planning";

export async function inspectHomework(target: HomeworkTarget, minutes: number) {
  const user = await requireUser("STUDENT");
  return previewPlan(user.id, target, minutes);
}

export async function editPlan(change: Change) {
  const user = await requireUser("STUDENT");
  const result = await changePlan(user.id, change);
  if (result.ok) {
    revalidatePath("/student");
    revalidatePath("/student/schedule");
  }
  return result;
}

export async function logChoice(lesson: string, event: { kind: "open" | "filter"; minutes: number; mode: string; count: number }) {
  const user = await requireUser("STUDENT");
  if (!planFlags().fragments || !event || typeof lesson !== "string" || lesson.length > 100 ||
      !["open", "filter"].includes(event.kind) || !times.some(t => t === event.minutes) || !modes.some(m => m === event.mode)) return;
  const student = await db.student.findFirst({ where: { userId: user.id, status: "ACTIVE" }, select: { id: true } });
  if (!student) return;
  const [row] = await homeworkFor({ studentId: student.id }, [lesson]);
  if (!row) return;
  const count = fragments(row.steps, fragmentRules(row.steps, row.assignedTasks), event as Conditions).matches.length;
  await recordPlanMetric(db, user.id, { kind: event.kind, minutes: event.minutes, mode: event.mode, count });
}
