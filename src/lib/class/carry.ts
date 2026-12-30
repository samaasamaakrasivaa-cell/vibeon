import { isFreeSort } from "@/lib/tasks/free-columns";
import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { TYPES, type TaskType } from "../tasks/catalog";
import { classroomHomework, homeworkTaskIds } from "./homework-template";
import { canRecoverLessonAnswer } from "./lesson-answers";

// Следующее занятие продолжает тот же урок (урок закреплён за учеником), а ответы хранятся по занятию.
// Чтобы работа с прошлого занятия не пропадала, по заданиям раздела «Урок» берём последние ответы этого ученика
// с прошлых занятий того же урока. Пока в текущем занятии ответа нет — показываем их; первое изменение копирует их сюда.
// Домашка — своя у каждого занятия: её не переносим.

type Base = { taskId: string; payload: Prisma.JsonValue; status: string; shownToStudent: boolean; teacherReview: Prisma.JsonValue | null; lessonInstanceId: string; startsAt: Date };

const nonEmpty = (p: Prisma.JsonValue) => !!p && typeof p === "object" && !Array.isArray(p) && Object.keys(p).length > 0;

/** Последние ответы ученика по заданиям урока с прошлых занятий того же урока (до этого занятия). */
export async function carriedAnswers(o: { lessonIds: string[]; teacherId: string | null; studentId: string; templateId: string; before: Date; taskIds?: string[] }, tx: Prisma.TransactionClient = db): Promise<Map<string, Base>> {
  const origins: Prisma.AnswerWhereInput[] = [{ lessonInstance: { templateId: o.templateId } }];
  if (o.teacherId) origins.push({
    lessonInstance: { teacherId: o.teacherId, status: { in: ["DONE", "PLANNED"] } },
    task: { hidden: false, template: { unit: { course: { teacherId: o.teacherId } } } },
  });
  const rows = await tx.answer.findMany({
    where: {
      studentId: o.studentId, lessonInstanceId: { notIn: o.lessonIds },
      lessonInstance: { studentId: o.studentId, startsAt: { lt: o.before } },
      OR: origins,
      task: { templateId: o.templateId, section: "lesson" },
      ...(o.taskIds ? { taskId: { in: o.taskIds } } : {}),
    },
    select: { taskId: true, payload: true, status: true, teacherReview: true, shownToStudent: true, lessonInstanceId: true, lessonInstance: { select: { startsAt: true, templateId: true } } },
    orderBy: [{ lessonInstance: { startsAt: "desc" } }, { lessonInstanceId: "desc" }],
    take: 2000,
  });
  // A meeting can end on another pin. Only recover an explicitly issued
  // exercise of this exact template, never a look-alike or a homework-only card.
  const switched = rows.filter(r => r.lessonInstance.templateId !== o.templateId);
  const issued = new Map<string, Set<string>>();
  const ordinary = new Set<string>();
  if (switched.length) {
    const sources = await tx.lessonInstance.findMany({
      where: { id: { in: [...new Set(switched.map(r => r.lessonInstanceId))] }, teacherId: o.teacherId, studentId: o.studentId },
      select: { id: true, homework: true, live: true, templateId: true },
    });
    for (const l of sources) {
      const hw = classroomHomework(l.homework, l.live, l.templateId);
      issued.set(l.id, new Set(homeworkTaskIds(hw)));
    }
    const tasks = await tx.task.findMany({
      where: { id: { in: [...new Set(switched.map(r => r.taskId))] }, templateId: o.templateId, section: "lesson", hidden: false },
      select: { id: true, type: true, options: true },
    });
    for (const task of tasks) {
      if ((isFreeSort(task.type) || TYPES[task.type as TaskType]?.checkable) && canRecoverLessonAnswer(task, true) &&
          !(task.options as { teacherOnly?: boolean } | null)?.teacherOnly) ordinary.add(task.id);
    }
  }
  const out = new Map<string, Base>();
  for (const r of rows) {
    if (out.has(r.taskId) || !nonEmpty(r.payload)) continue;
    const historical = r.lessonInstance.templateId !== o.templateId;
    if (historical && (!issued.get(r.lessonInstanceId)?.has(r.taskId) || !ordinary.has(r.taskId))) continue;
    // Server-only source. Keep visibility attached to the original review, including after a repin.
    out.set(r.taskId, { taskId: r.taskId, payload: r.payload, status: r.status,
      teacherReview: r.teacherReview, shownToStudent: r.shownToStudent,
      lessonInstanceId: r.lessonInstanceId, startsAt: r.lessonInstance.startsAt });
  }
  return out;
}

/** Для записи в текущее занятие: ответ с прошлого занятия того же урока, если здесь его ещё нет. */
export async function carriedOne(lessonId: string, studentId: string, taskId: string) {
  const l = await db.lessonInstance.findUnique({ where: { id: lessonId }, select: { teacherId: true, templateId: true, startsAt: true } });
  if (!l?.templateId) return null;
  return (await carriedAnswers({ lessonIds: [lessonId], teacherId: l.teacherId, studentId, templateId: l.templateId, before: l.startsAt, taskIds: [taskId] })).get(taskId) ?? null;
}

export const isEmptyPayload = (p: Prisma.JsonValue | null | undefined) => !nonEmpty(p ?? null);
