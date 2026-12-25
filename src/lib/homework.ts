import { hasLessonHelp } from "./class/lesson-discussion";
import "server-only";
import { Prisma } from "@prisma/client";
import { firstMinimumAt } from "./homework-stats";
import { examInProgress } from "./homework-priority-server";
import { lockedFormat, priorityState, priorityProgress } from "./homework-priority";
import { describeHomework, orderedActions } from "./homework-progress";
import { homeworkBatchesForTasks, readHomeworkBatches } from "./class/homework-batches";
import { homeworkPlanVersion } from "./homework-milestones";
import { reviewedArrowStatus } from "./homework-arrow";
import { cache } from "react";
import { db } from "./db";
import { homeworkMaterialTitle } from "./class/homework-material-title";
import { homeworkTaskIds, homeworkWithHistory } from "./class/homework-template";
import { currentHomeworkAnswers, homeworkTaskDone, isAssignedHomeworkTask, needsHomeworkReview } from "./homework-review";

import { readWritingWork, unfinishedReview, writingPrompts, writtenExercise } from "./homework-writing";

export type HwState = "review" | "partial" | "notdone" | "checked";

/** A lesson can have both submitted exercises and outstanding work. */
type HomeworkOwner = Pick<Prisma.LessonInstanceWhereInput, "teacherId" | "studentId" | "groupId" | "startsAt" | "student">;

export async function homeworkFor(where: HomeworkOwner, lessonIds?: string[], tx?: Prisma.TransactionClient) {
  return homeworkRows(where, lessonIds, "recent", tx);
}

/** Candidate filtering is in SQL. Validate the assignment and current learner's answer with the standard rules. */
export const homeworkPendingReview = cache(async (teacherId: string) =>
  (await homeworkRows({ teacherId }, undefined, "pending")).filter((homework) => homework.state === "review"),
);

export async function homeworkHistoryForReview(teacherId: string) {
  return homeworkRows({ teacherId }, undefined, "history");
}

export function homeworkReportDetails(teacherId: string, lessonIds: string[], studentIds: string[]) {
  return homeworkRows({ teacherId, student: { teacherId, status: "ACTIVE", id: { in: studentIds } } },
    lessonIds, "history");
}

export async function homeworkTimeline(where: Pick<HomeworkOwner, "teacherId" | "groupId" | "studentId">) {
  return homeworkRows(where, undefined, "timeline");
}

async function homeworkRows(where: HomeworkOwner, lessonIds: string[] | undefined, scope: "recent" | "pending" | "history" | "timeline", client: Prisma.TransactionClient = db) {
  if (lessonIds?.length === 0) return [];
  const lessons = await client.lessonInstance.findMany({
    where: {
      ...where,
      ...(lessonIds ? { id: { in: lessonIds } } : {}),
      status: !lessonIds && scope === "recent" ? "DONE" : { in: ["DONE", "PLANNED"] },
      homework: { isNot: null },
      ...(scope !== "recent" && where.studentId === undefined ? { studentId: { not: null } } : {}),
      ...(scope === "pending" ? { answers: { some: { status: "NEEDS_REVIEW" } } } : {}),
    },
    select: {
      id: true, slotId: true, startsAt: true, finishedAt: true, studentId: true, teacherId: true, live: true, templateId: true,
      homework: true,
      template: { select: { title: true, unit: { select: { course: { select: { title: true, category: true } } } }, tasks: { select: { id: true, type: true, title: true, content: true, options: true, section: true, hidden: true } } } },
      student: { select: { id: true, name: true, lastName: true } },
      answers: { select: { lessonInstanceId: true, studentId: true, taskId: true, status: true, payload: true, teacherReview: true, shownToStudent: true, updatedAt: true, hwMs: true } },
    },
    orderBy: scope === "recent" ? { finishedAt: "desc" } : [{ startsAt: "desc" }, { id: "desc" }],
    ...(scope === "recent" ? { take: lessonIds?.length ?? 200 } : {}),
  });
  // The host owns the group timer. Fetch only the timer, never another learner's live state.
  const groupSlots = [...new Set(lessons.flatMap(l => l.slotId ? [l.slotId] : []))];
  const hosts = groupSlots.length && where.studentId ? await client.$queryRaw<{ slotId: string; teacherId: string; timer: unknown }[]>`
    SELECT DISTINCT ON ("slotId","teacherId") "slotId", "teacherId", live->'timer' AS timer
    FROM "LessonInstance" WHERE "slotId" IN (${Prisma.join(groupSlots)})
    ORDER BY "slotId", "teacherId", id
  ` : [];
  const timers = new Map(hosts.map(h => [h.slotId + ":" + h.teacherId, h.timer]));
  const work = lessons.map((lesson) => {
    const hw = homeworkWithHistory(lesson.homework!, lesson.live, lesson.templateId);
    return { lesson, hw, ids: homeworkTaskIds(hw) };
  });
  const historicalIds = [...new Set(work.flatMap(({ lesson, ids }) => {
    const current = new Set(lesson.template?.tasks.map((task) => task.id));
    return ids.filter((id) => !current.has(id));
  }))];
  const historical = historicalIds.length ? await client.task.findMany({
    where: { id: { in: historicalIds } },
    select: { id: true, type: true, title: true, content: true, options: true, section: true, hidden: true,
      template: { select: { title: true, unit: { select: { course: { select: { title: true, teacherId: true, category: true } } } } } } },
  }) : [];
  const historicalById = new Map(historical.map((task) => [task.id, task]));
  return work.map(({ lesson: l, hw, ids }) => {
    const templateTasks = l.template?.tasks ?? [];
    const currentIds = new Set(templateTasks.map((task) => task.id));
    const assigned = templateTasks.filter((task) => isAssignedHomeworkTask(task, hw));
    for (const id of ids) {
      if (currentIds.has(id)) continue;
      const task = historicalById.get(id);
      if (task && task.template.unit.course.teacherId === l.teacherId && isAssignedHomeworkTask(task, hw)) assigned.push(task);
    }
    const materials = assigned.length > 0;
    const byTask = new Map(currentHomeworkAnswers(l.answers, l.id, l.studentId).map((a) => [a.taskId, a]));
    const writing = readWritingWork(l.live);
    const confirmed = (id: string) => byTask.get(id)?.status === "REVIEWED" || !!writing.exercises[id]?.state;
    const tasks = assigned.map((t) => ({ t, done: homeworkTaskDone(t, byTask.get(t.id)?.payload, confirmed(t.id)) })).filter((x) => x.done !== null);
    const doneTasks = tasks.filter((x) => x.done);
    const projectedStatusIds: string[] = [];
    const pending = assigned.filter((task) => {
      const answer = byTask.get(task.id);
      // Project previously saved corrections as well, without rewriting historical answers.
      if (answer?.status === "NEEDS_REVIEW" && !answer.teacherReview) {
        const projected = reviewedArrowStatus(task, answer.payload, writing);
        if (projected && projected !== answer.status) {
          // Display-only corrections cannot grant access to the private comparison endpoint.
          projectedStatusIds.push(task.id);
          answer.status = projected;
        }
      }
      return needsHomeworkReview(task, hw, answer?.payload, answer?.status, !!answer?.teacherReview, undefined, confirmed(task.id));
    });
    const needs = pending.length;
    const writingOrder = new Map((hw.taskOrder.length ? hw.taskOrder : ids).map((id, index) => [id, index]));
    const pendingWritingTaskId = pending.filter((task) => writtenExercise(task) && writingPrompts(task).length > 0)
      .sort((a, b) =>
        Number(writing.exercises[b.id]?.state === "submitted") - Number(writing.exercises[a.id]?.state === "submitted") ||
        (writingOrder.get(a.id) ?? Infinity) - (writingOrder.get(b.id) ?? Infinity))[0]?.id;
    const total = tasks.length;
    const done = doneTasks.length;
    const returned = new Set(assigned.filter((task) => {
      const answer = byTask.get(task.id);
      if (unfinishedReview(task, writing.exercises[task.id], answer)) return false;
      return writing.exercises[task.id]?.state === "returned" ||
        answer?.status === "REVIEWED" && (answer.teacherReview as { ok?: boolean } | null)?.ok === false;
    }).map(({ id }) => id));
    const batches = homeworkBatchesForTasks(readHomeworkBatches(l.live), assigned.map(t => t.id));
    const steps = assigned.map(t => {
      const batch = batches.find(b => b.taskIds.includes(t.id));
      const generation = writing.history?.[t.id]?.length ?? 0;
      const level = priorityState(l.live, t.id, generation);
      const category = currentIds.has(t.id) ? l.template?.unit.course.category : historicalById.get(t.id)?.template.unit.course.category;
      const locked = lockedFormat(t.options, category) || examInProgress(l.live, t.id);
      return { ...describeHomework(t, byTask.get(t.id)?.payload, confirmed(t.id), returned.has(t.id)),
        priority:level.priority,version:level.version,priorityAt:level.at,priorityDue:level.due,
        generation, locked, planVersion: homeworkPlanVersion(l.live, t.id, generation), batch: batch?.id,
        issued: batch?.issuedAt ? Date.parse(batch.issuedAt) : undefined, help: hasLessonHelp(writing,t.id) || !!writing.bookmarks?.includes(t.id) };
    }).sort((a,b) => (writingOrder.get(a.id) ?? Infinity) - (writingOrder.get(b.id) ?? Infinity));
    const blocked = steps.filter(s => s.phase === "blocked");
    const actions = orderedActions(steps);
    const remaining = actions.length;
    const state: HwState = needs ? "review" : total && !remaining && !blocked.length ? "checked" : steps.some(s => s.filled) || done ? "partial" : "notdone";
    const outstanding = actions.map(s => s.id);
    const assignedIds = new Set(assigned.map((task) => task.id));
    const sourced = assigned.map(task => ({ id: task.id, sourceTitle: currentIds.has(task.id) ? l.template?.title : historicalById.get(task.id)?.template.title }));
    const title = homeworkMaterialTitle(sourced, l.template?.title ?? "—");
    const courseTitle = homeworkMaterialTitle(assigned.map(task => ({
      sourceTitle: currentIds.has(task.id) ? l.template?.unit.course.title : historicalById.get(task.id)?.template.unit.course.title,
    })), l.template?.unit.course.title ?? "");
    // Make dated issues individually discoverable even if one classroom has
    // been re-used for a different material. This is display-only, not a new
    // assignment, and the original task / lesson / attempt identity is unchanged.
    const issuedBatches = batches.map(batch => {
      const ids = new Set(batch.taskIds);
      const batchSteps = steps.filter(step => ids.has(step.id));
      return { id: batch.id, taskIds: batch.taskIds, issuedAt: batch.issuedAt,
        title: homeworkMaterialTitle(sourced.filter(task => ids.has(task.id)), title),
        ...priorityProgress(batchSteps), next: orderedActions(batchSteps)[0] };
    });
    const ans = [...byTask.values()].filter((a) => assignedIds.has(a.taskId));
    const last = ans.reduce<Date | null>((m, a) => (!m || a.updatedAt > m ? a.updatedAt : m), null);
    // активное время над домашкой — вне урока по расписанию
    const timeMs = ans.reduce((a2, x) => a2 + x.hwMs, 0);
    return { lesson: l, projectedStatusIds, groupTimer: timers.get(l.slotId + ":" + l.teacherId), ...priorityProgress(steps),
      firstMinimumByBatch: batches.map(batch=>({batch:batch.id,at:firstMinimumAt({live:l.live,steps:steps.filter(s=>s.batch===batch.id)})})),
      steps, blocked, actions, studentDone: total - remaining, assignedTasks: assigned, title, courseTitle, issuedBatches, total, done, remaining, outstanding, returnedIds: [...returned], needs, state, lastAt: last, comment: hw.teacherComment, words: hw.wordTraining.length, timeMs, materials, needsRevision: returned.size > 0, pendingWritingTaskId };
  }).filter((h) => h.total > 0 || h.words > 0 || h.materials);
}
