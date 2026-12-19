import "server-only";
import type { Prisma } from "@prisma/client";
import { cache } from "react";
import { db } from "./db";
import { homeworkTaskIds, homeworkWithHistory } from "./class/homework-template";
import { homeworkBatchesForTasks, readHomeworkBatches } from "./class/homework-batches";
import { currentHomeworkAnswers, homeworkTaskDone, isAssignedHomeworkTask, needsHomeworkReview } from "./homework-review";

import { readWritingWork, unfinishedReview, writingPrompts, writtenTask } from "./homework-writing";

export type HwState = "review" | "partial" | "notdone" | "checked";

/** Домашки по занятиям: сколько заданий сделано, что ждёт проверки.
 *  «Сдано» (review) — задания сделаны целиком и хотя бы одно ждёт ручной проверки;
 *  «В процессе» (partial) — начал, но сделал не всё; «Не сделано» — ни одного ответа. */
type HomeworkOwner = Pick<Prisma.LessonInstanceWhereInput, "teacherId" | "studentId" | "groupId" | "startsAt">;

export async function homeworkFor(where: HomeworkOwner, lessonIds?: string[]) {
  return homeworkRows(where, lessonIds, "recent");
}

/** Candidate filtering is in SQL. Validate the assignment and current learner's answer with the standard rules. */
export const homeworkPendingReview = cache(async (teacherId: string) =>
  (await homeworkRows({ teacherId }, undefined, "pending")).filter((homework) => homework.state === "review"),
);

export async function homeworkHistoryForReview(teacherId: string) {
  return homeworkRows({ teacherId }, undefined, "history");
}

export async function homeworkTimeline(where: Pick<HomeworkOwner, "teacherId" | "groupId" | "studentId">) {
  return homeworkRows(where, undefined, "timeline");
}

async function homeworkRows(where: HomeworkOwner, lessonIds: string[] | undefined, scope: "recent" | "pending" | "history" | "timeline") {
  if (lessonIds?.length === 0) return [];
  const lessons = await db.lessonInstance.findMany({
    where: {
      ...where,
      ...(lessonIds ? { id: { in: lessonIds } } : {}),
      status: lessonIds || scope === "timeline" ? { in: ["DONE", "PLANNED"] } : "DONE",
      homework: { isNot: null },
      ...(scope !== "recent" && where.studentId === undefined ? { studentId: { not: null } } : {}),
      ...(scope === "pending" ? { answers: { some: { status: "NEEDS_REVIEW" } } } : {}),
    },
    select: {
      id: true, slotId: true, startsAt: true, finishedAt: true, studentId: true, teacherId: true, live: true, templateId: true,
      homework: true,
      template: { select: { title: true, unit: { select: { course: { select: { title: true } } } }, tasks: { select: { id: true, type: true, title: true, content: true, options: true, section: true, hidden: true } } } },
      student: { select: { id: true, name: true, lastName: true } },
      answers: { select: { lessonInstanceId: true, studentId: true, taskId: true, status: true, payload: true, teacherReview: true, shownToStudent: true, updatedAt: true, hwMs: true } },
    },
    orderBy: scope === "recent" ? { finishedAt: "desc" } : [{ startsAt: "desc" }, { id: "desc" }],
    ...(scope === "recent" ? { take: lessonIds?.length ?? 200 } : {}),
  });
  const work = lessons.map((lesson) => {
    const hw = homeworkWithHistory(lesson.homework!, lesson.live, lesson.templateId);
    return { lesson, hw, ids: homeworkTaskIds(hw) };
  });
  const historicalIds = [...new Set(work.flatMap(({ lesson, ids }) => {
    const current = new Set(lesson.template?.tasks.map((task) => task.id));
    return ids.filter((id) => !current.has(id));
  }))];
  const historical = historicalIds.length ? await db.task.findMany({
    where: { id: { in: historicalIds } },
    select: { id: true, type: true, title: true, content: true, options: true, section: true, hidden: true,
      template: { select: { unit: { select: { course: { select: { teacherId: true } } } } } } },
  }) : [];
  const historicalById = new Map(historical.map((task) => [task.id, task]));
  return work.map(({ lesson: l, hw, ids }) => {
    const templateTasks = l.template?.tasks ?? [];
    const currentIds = new Set(templateTasks.map((task) => task.id));
    const listed = new Set(ids);
    const assigned = templateTasks.filter((task) => (lessonIds || scope === "timeline" || listed.has(task.id)) && isAssignedHomeworkTask(task, hw));
    for (const id of ids) {
      if (currentIds.has(id)) continue;
      const task = historicalById.get(id);
      if (task && task.template.unit.course.teacherId === l.teacherId && isAssignedHomeworkTask(task, hw)) assigned.push(task);
    }
    const materials = (!!lessonIds || scope === "timeline") && assigned.length > 0;
    const byTask = new Map(currentHomeworkAnswers(l.answers, l.id, l.studentId).map((a) => [a.taskId, a]));
    // задания, в которых есть что делать; сделано — когда заполнено целиком (комментарии и исправления учителя не в счёт)
    const tasks = assigned.map((t) => ({ t, done: homeworkTaskDone(t, byTask.get(t.id)?.payload) })).filter((x) => x.done !== null);
    const doneTasks = tasks.filter((x) => x.done);
    const started = tasks.filter((x) => { const p = byTask.get(x.t.id)?.payload as Record<string, unknown> | undefined; return !!p && Object.keys(p).some((k) => !["gnotes", "corr", "corrSent", "hist", "tries", "checked", "rounds"].includes(k)); });
    const writing = readWritingWork(l.live);
    const pending = assigned.filter((task) => {
      const answer = byTask.get(task.id);
      return needsHomeworkReview(task, hw, answer?.payload, answer?.status, !!answer?.teacherReview, writing.acceptedRows?.[task.id]);
    });
    const needs = pending.length;
    const incompleteIds = new Set(tasks.filter(({ done }) => !done).map(({ t }) => t.id));
    const pendingIds = new Set(pending.map(({ id }) => id));
    const batches = homeworkBatchesForTasks(readHomeworkBatches(l.live), tasks.map(({ t }) => t.id));
    const readyIds = new Set(batches.filter(({ taskIds }) => taskIds.every((id) => !incompleteIds.has(id)) &&
      taskIds.some((id) => pendingIds.has(id))).flatMap(({ taskIds }) => taskIds));
    const writingOrder = new Map((hw.taskOrder.length ? hw.taskOrder : ids).map((id, index) => [id, index]));
    const pendingWritingTaskId = pending.filter((task) => writtenTask(task.type) && writingPrompts(task).length > 0)
      .sort((a, b) =>
        Number(readyIds.has(b.id) || writing.exercises[b.id]?.state === "submitted") - Number(readyIds.has(a.id) || writing.exercises[a.id]?.state === "submitted") ||
        (writingOrder.get(a.id) ?? Infinity) - (writingOrder.get(b.id) ?? Infinity))[0]?.id;
    const total = tasks.length;
    const done = doneTasks.length;
    const all = total > 0 && done >= total;
    const revisionSubmitted = assigned.some((task) => writing.exercises[task.id]?.state === "submitted" &&
      needsHomeworkReview(task, hw, byTask.get(task.id)?.payload, byTask.get(task.id)?.status, !!byTask.get(task.id)?.teacherReview, writing.acceptedRows?.[task.id]));
    const state: HwState = revisionSubmitted || readyIds.size > 0 ? "review" : all ? "checked" : done > 0 || started.length > 0 ? "partial" : "notdone";
    const returned = new Set(assigned.filter((task) => {
      const answer = byTask.get(task.id);
      if (unfinishedReview(task, writing.exercises[task.id], answer)) return false;
      return writing.exercises[task.id]?.state === "returned" ||
        answer?.status === "REVIEWED" && (answer.teacherReview as { ok?: boolean } | null)?.ok === false;
    }).map(({ id }) => id));
    const remaining = tasks.filter(({ t, done }) => !done || returned.has(t.id)).length;
    const assignedIds = new Set(assigned.map((task) => task.id));
    const ans = [...byTask.values()].filter((a) => assignedIds.has(a.taskId));
    const last = ans.reduce<Date | null>((m, a) => (!m || a.updatedAt > m ? a.updatedAt : m), null);
    // активное время над домашкой — вне урока по расписанию
    const timeMs = ans.reduce((a2, x) => a2 + x.hwMs, 0);
    return { lesson: l, assignedTasks: assigned, title: l.template?.title ?? "—", total, done, remaining, needs, state, lastAt: last, comment: hw.teacherComment, words: hw.wordTraining.length, timeMs, materials, needsRevision: returned.size > 0, pendingWritingTaskId };
  }).filter((h) => h.total > 0 || h.words > 0 || h.materials);
}
