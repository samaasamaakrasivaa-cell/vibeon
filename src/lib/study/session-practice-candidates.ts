import "server-only";
import type { Prisma } from "@prisma/client";
import { homeworkFor } from "../homework";
import { activity } from "../homework-milestones";
import { required } from "../homework-priority";
import { homeworkTarget, isHomeworkTarget, resolveHomeworkTarget, runningTimer, type HomeworkTarget } from "./homework-target";
import { readPlans } from "./plan-store";
import { practiceChoices } from "./session-practice";

const maxLessons = 16;

function practiceAccount(tx: Prisma.TransactionClient, userId: string) {
  return tx.user.findFirst({
    where: { id:userId, role:"STUDENT", studentRecord:{ status:"ACTIVE" } },
    select: { notify:true, studentRecord:{ select:{ id:true } } },
  });
}

function hasActivePlan(
  row: Awaited<ReturnType<typeof homeworkFor>>[number],
  plans: ReturnType<typeof readPlans>[string][],
  target: HomeworkTarget,
) {
  return plans.some(plan => plan.target.lessonId === target.lessonId && plan.target.batch === target.batch &&
    (plan.target.taskId === null || plan.target.taskId === target.taskId) &&
    resolveHomeworkTarget(row, plan.target).status === "open");
}

export async function readPracticeChoices(tx: Prisma.TransactionClient, {
  userId, now, earlierThan, sourceLessonId, sessionStartedAt, limit, excludedKeys,
}: {
  userId: string;
  now: number;
  earlierThan: Date;
  sourceLessonId?: string;
  sessionStartedAt?: number;
  limit: 2 | 4;
  excludedKeys: ReadonlySet<string>;
}) {
  const account = await practiceAccount(tx, userId);
  const student = account?.studentRecord;
  if (!student) return [];
  const lessons = await tx.lessonInstance.findMany({
    where: {
      studentId:student.id, status:{ in:["PLANNED","DONE"] }, homework:{ isNot:null },
      startsAt:{ lt:earlierThan }, ...(sourceLessonId ? { id:{ not:sourceLessonId } } : {}),
    },
    select:{ id:true },
    orderBy:[{ startsAt:"desc" },{ id:"asc" }],
    take:maxLessons,
  });
  const rows = await homeworkFor({ studentId:student.id }, lessons.map(row => row.id), tx);
  const plans = Object.values(readPlans(account.notify)).filter(plan => plan.studentId === student.id && (plan.end ?? 0) > now);
  const candidates = rows.flatMap(row => {
    if (runningTimer(row.lesson.live) || runningTimer({ timer:row.groupTimer })) return [];
    const tasks = new Map(row.assignedTasks.map(task => [task.id, task]));
    return row.actions.flatMap(step => {
      const task = tasks.get(step.id);
      if (!task || (sessionStartedAt !== undefined && (step.issued === undefined || step.issued >= sessionStartedAt))) return [];
      const target = homeworkTarget(row.lesson.id, row.steps, step);
      if (hasActivePlan(row, plans, target)) return [];
      const resolution = resolveHomeworkTarget(row, target);
      if (resolution.status !== "open") return [];
      const marks = activity(row.lesson.live, step.id, step.generation);
      return [{
        key:JSON.stringify([target.lessonId, target.batch, target.taskId]),
        progressVersion:JSON.stringify([target.version, step.priority, marks.lastAction ?? 0, step.phase, step.missing]),
        target, step, options:task.options, href:resolution.href, title:resolution.title,
        dueAt:resolution.dueAt?.getTime(),
        closesRequiredWork:required(step) && row.essential.remaining === 1,
        hasFeedback:row.returnedIds.includes(step.id),
      }];
    });
  });
  return practiceChoices(candidates, limit, excludedKeys);
}

/** Recheck a server-selected exercise at the moment of navigation. The same
 * issuance may advance to the next unanswered item while a card is open. */
export async function resolvePracticeChoice(
  tx: Prisma.TransactionClient,
  userId: string,
  target: HomeworkTarget,
  limit: 2 | 4,
  now: number,
) {
  if (!isHomeworkTarget(target) || !target.taskId) return null;
  const account = await practiceAccount(tx, userId);
  const student = account?.studentRecord;
  if (!student) return null;

  const [row] = await homeworkFor({ studentId:student.id }, [target.lessonId], tx);
  const resolution = resolveHomeworkTarget(row, target);
  if (!row || resolution.status !== "open") return null;
  const task = row.assignedTasks.find(task => task.id === target.taskId);
  if (!task) return null;

  const plans = Object.values(readPlans(account.notify)).filter(plan => plan.studentId === student.id && (plan.end ?? 0) > now);
  if (hasActivePlan(row, plans, target)) return null;
  const eligible = practiceChoices([{
    key:target.taskId,
    step:resolution.step,
    options:task.options,
    hasFeedback:row.returnedIds.includes(target.taskId),
  }], limit, new Set());
  return eligible.length ? resolution : null;
}
