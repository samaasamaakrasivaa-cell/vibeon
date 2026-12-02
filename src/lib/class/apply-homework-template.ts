import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { projectHomework, type HwFields } from "./homework-template";

const bookOf = (live: unknown) => (live && typeof live === "object" && !Array.isArray(live) ? (live as { hwByTemplate?: unknown }).hwByTemplate : {});

/** Подгоняет домашку каждого ученика занятия под открытый урок и не теряет домашку остальных уроков. */
export async function alignHomeworkWithTemplate(lessonIds: string[], templateId: string | null) {
  if (!templateId || !lessonIds.length) return;
  const lessons = await db.lessonInstance.findMany({ where: { id: { in: lessonIds } }, include: { homework: true } });
  const ids = [...new Set(lessons.flatMap((lesson) => lesson.homework ? [...lesson.homework.taskIds, ...lesson.homework.extraTaskIds, ...lesson.homework.removedTaskIds, ...lesson.homework.taskOrder] : []))];
  const owners = new Map((ids.length ? await db.task.findMany({ where: { id: { in: ids } }, select: { id: true, templateId: true } }) : []).map((task) => [task.id, task.templateId]));
  for (const lesson of lessons) {
    const row = lesson.homework;
    if (!row) continue;
    const fields: HwFields = {
      taskIds: row.taskIds, extraTaskIds: row.extraTaskIds, removedTaskIds: row.removedTaskIds,
      taskOrder: row.taskOrder, wordTraining: row.wordTraining, teacherComment: row.teacherComment,
    };
    const next = projectHomework({ ...fields, byTemplate: bookOf(lesson.live) }, templateId, (id) => owners.get(id) ?? null);
    if (!next.changed) continue;
    await db.$transaction(async (tx) => {
      const [fresh] = await tx.$queryRaw<{ live: Prisma.JsonValue }[]>`SELECT "live" FROM "LessonInstance" WHERE "id" = ${lesson.id} FOR UPDATE`;
      const live = { ...((fresh?.live && typeof fresh.live === "object" && !Array.isArray(fresh.live) ? fresh.live : {}) as object), hwByTemplate: next.byTemplate };
      await tx.homework.update({ where: { id: row.id }, data: next.active });
      await tx.lessonInstance.update({ where: { id: lesson.id }, data: { live: live as Prisma.InputJsonValue } });
    });
  }
}
