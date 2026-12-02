import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { projectHomework, type HwFields } from "./homework-template";

/** Подгоняет домашку каждого ученика занятия под открытый урок и не теряет домашку остальных уроков. */
export async function alignHomeworkWithTemplate(lessonIds: string[], templateId: string | null) {
  if (!templateId || !lessonIds.length) return;
  const rows = await db.homework.findMany({ where: { lessonInstanceId: { in: lessonIds } } });
  const ids = [...new Set(rows.flatMap((row) => [...row.taskIds, ...row.extraTaskIds, ...row.removedTaskIds, ...row.taskOrder]))];
  const owners = new Map((ids.length ? await db.task.findMany({ where: { id: { in: ids } }, select: { id: true, templateId: true } }) : []).map((task) => [task.id, task.templateId]));
  for (const row of rows) {
    const fields: HwFields = {
      taskIds: row.taskIds, extraTaskIds: row.extraTaskIds, removedTaskIds: row.removedTaskIds,
      taskOrder: row.taskOrder, wordTraining: row.wordTraining, teacherComment: row.teacherComment,
    };
    const next = projectHomework({ ...fields, byTemplate: row.byTemplate }, templateId, (id) => owners.get(id) ?? null);
    if (!next.changed) continue;
    await db.homework.update({
      where: { id: row.id },
      data: { ...next.active, byTemplate: next.byTemplate as Prisma.InputJsonValue },
    });
  }
}
