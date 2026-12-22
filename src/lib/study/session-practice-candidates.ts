import "server-only";
import type { Prisma } from "@prisma/client";
import { canReviewHomeworkTask, submissionRequired } from "../homework-review";
import { readWritingWork } from "../homework-writing";
import { buttonHomework } from "../homework-self-check";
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
    select: { notify:true, studentRecord:{ select:{ id:true, teacherId:true } } },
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

type Work = Awaited<ReturnType<typeof homeworkFor>>[number];

function publishedFeedback(row:Work, id:string) {
  if (!row.returnedIds.includes(id)) return false;
  const exercise = readWritingWork(row.lesson.live).exercises[id];
  const answer = row.lesson.answers.find(a => a.taskId === id && a.studentId === row.lesson.studentId);
  return !!(exercise?.state === "returned" && exercise.published) ||
    !!(answer?.shownToStudent && answer.teacherReview && answer.status === "REVIEWED");
}

export async function readPracticeChoices(tx: Prisma.TransactionClient, {
  userId, now, earlierThan, sourceLessonId, sessionStartedAt, limit, excludedKeys, resume,
}: {
  userId: string;
  now: number;
  earlierThan: Date;
  sourceLessonId?: string;
  sessionStartedAt?: number;
  limit: 2 | 4;
  excludedKeys: ReadonlySet<string>;
  resume?: HomeworkTarget;
}) {
  const account = await practiceAccount(tx, userId);
  const student = account?.studentRecord;
  if (!student) return [];
  const lessons = await tx.lessonInstance.findMany({
    where: {
      ...(resume ? {id:resume.lessonId} : {}),
      studentId:student.id, teacherId:student.teacherId, status:{ in:["PLANNED","DONE"] }, homework:{ isNot:null },
      startsAt:{ lt:earlierThan }, ...(sourceLessonId ? { NOT:{ id:sourceLessonId } } : {}),
    },
    select:{ id:true },
    orderBy:[{ startsAt:"desc" },{ id:"asc" }],
    take:maxLessons,
  });
  const rows = await homeworkFor({ studentId:student.id, teacherId:student.teacherId }, lessons.map(row => row.id), tx);
  const plans = Object.values(readPlans(account.notify)).filter(plan => plan.studentId === student.id && (plan.end ?? 0) > now);
  const candidates = rows.flatMap(row => {
    if (runningTimer(row.lesson.live) || runningTimer({ timer:row.groupTimer })) return [];
    const tasks = new Map(row.assignedTasks.map(task => [task.id, task]));
    return row.actions.flatMap(step => {
      const task = tasks.get(step.id);
      if (!task || task.hidden) return [];
      const marks = activity(row.lesson.live, step.id, step.generation);
      const issuedAt = marks.issued ?? step.issued;
      if (issuedAt !== undefined && (!Number.isFinite(issuedAt) || issuedAt > now)) return [];
      // An undated legacy assignment is only safe on an exact-version
      // return. It is never a new candidate after a session.
      if (sessionStartedAt !== undefined && (issuedAt === undefined ? !resume : issuedAt >= sessionStartedAt)) return [];
      const target = homeworkTarget(row.lesson.id, row.steps, step);
      if (resume && (target.taskId !== resume.taskId || target.batch !== resume.batch || target.version !== resume.version)) return [];
      if (hasActivePlan(row, plans, target)) return [];
      const resolution = resolveHomeworkTarget(row, target);
      if (resolution.status !== "open") return [];
      const instant = (task.options as { checkMode?:string } | null)?.checkMode === "instant" &&
        !buttonHomework(task) && !canReviewHomeworkTask(task.type, task.options) && !submissionRequired(task.type, task.options);
      return [{
        issuedAt, completesHomework: instant && step.action === "fill" && row.remainingAll === 1 &&
          !row.blocked.length && !row.needs && !row.words && !row.skipped && !row.needsRevision && required(step),
        key:JSON.stringify([target.lessonId, target.batch, target.taskId]),
        progressVersion:JSON.stringify([target.version, step.priority, marks.lastAction ?? 0, step.phase, step.filled]),
        target, step, options:task.options, href:resolution.href, title:resolution.title,
        dueAt:resolution.dueAt?.getTime(),
        closesRequiredWork:required(step) && row.essential.remaining === 1,
        hasFeedback:publishedFeedback(row, step.id),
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

  const [row] = await homeworkFor({ studentId:student.id, teacherId:student.teacherId }, [target.lessonId], tx);
  const resolution = resolveHomeworkTarget(row, target);
  if (!row || resolution.status !== "open") return null;
  const task = row.assignedTasks.find(task => task.id === target.taskId);
  if (!task || task.hidden) return null;

  const plans = Object.values(readPlans(account.notify)).filter(plan => plan.studentId === student.id && (plan.end ?? 0) > now);
  if (hasActivePlan(row, plans, target)) return null;
  const eligible = practiceChoices([{
    key:target.taskId,
    step:resolution.step,
    options:task.options,
    hasFeedback:publishedFeedback(row, target.taskId),
  }], limit, new Set());
  return eligible.length ? resolution : null;
}
