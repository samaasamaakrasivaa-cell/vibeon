"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "../auth/session";
import { db } from "../db";
import { homeworkFor } from "../homework";
import { fragmentRules, fragments, modes, times, type Conditions } from "./fragments";
import { homeworkTarget, isHomeworkTarget, type HomeworkTarget } from "./homework-target";
import { recordShortHistory, recordShortOpening } from "./homework-analytics";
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

export async function logChoice(lesson: string, event: {
  kind: "open" | "filter"; minutes: number; mode: string; exposure?: { id: string; target: HomeworkTarget | null };
}) {
  const user = await requireUser("STUDENT");
  if (!planFlags().fragments || !event || typeof lesson !== "string" || lesson.length > 100 ||
      !["open", "filter"].includes(event.kind) || !times.some(t => t === event.minutes) || !modes.some(m => m === event.mode)) return;
  const student = await db.student.findFirst({ where: { userId: user.id, status: "ACTIVE" }, select: { id: true } });
  if (!student) return;
  const [row] = await homeworkFor({ studentId: student.id }, [lesson]);
  if (!row) return;
  const conditions = event as Conditions;
  const result = fragments(row.steps, fragmentRules(row.steps, row.assignedTasks), conditions);
  await db.$transaction(async tx => {
    await recordPlanMetric(tx, user.id, { kind: event.kind, minutes: event.minutes, mode: event.mode, count: result.matches.length });
    const exposure = event.exposure;
    if (!exposure || typeof exposure.id !== "string") return;
    const target = result.suggestion ? homeworkTarget(lesson, row.steps, result.suggestion.step) : null;
    if (target ? !isHomeworkTarget(exposure.target) || exposure.target.lessonId !== target.lessonId ||
      exposure.target.batch !== target.batch || exposure.target.taskId !== target.taskId || exposure.target.version !== target.version
      : exposure.target !== null) return;
    if (event.kind === "filter") await recordShortHistory(tx, user.id, student.id, lesson, conditions, exposure.id, target, Date.now());
    else if (target) await recordShortOpening(tx, user.id, student.id, target, exposure.id, Date.now());
  });
}
