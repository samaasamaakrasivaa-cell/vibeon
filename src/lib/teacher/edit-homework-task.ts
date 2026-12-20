import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { classroomHomework, homeworkTaskIds } from "../class/homework-template";
import { isAssignedHomeworkTask } from "../homework-review";

/** An assignment from another template is shown as "homework" even for an in-class task.
 * Only edit the original exercise, never its placement, visibility, type or student work. */
export async function editEarlierHomeworkTask(
  teacherId: string, instanceId: string, templateId: string, taskId: string,
  edit: { type: string; title: string; content: string; options: Prisma.InputJsonObject },
) {
  if (!instanceId || !templateId || !taskId || edit.options.teacherOnly) return false;
  return db.$transaction(async tx => {
    // Use the same lock as assignment changes, including restoration of earlier homework.
    const [lesson] = await tx.$queryRaw<{ templateId: string | null; live: Prisma.JsonValue }[]>`
      SELECT "templateId", live FROM "LessonInstance" WHERE id = ${instanceId} AND "teacherId" = ${teacherId} FOR UPDATE
    `;
    if (!lesson) return false;
    const row = await tx.homework.findUnique({ where: { lessonInstanceId: instanceId } });
    const homework = classroomHomework(row, lesson.live, lesson.templateId);
    if (!homeworkTaskIds(homework).includes(taskId)) return false;
    const where = { id: taskId, templateId, type: edit.type, template: { unit: { course: { teacherId } } } };
    const task = await tx.task.findFirst({ where });
    if (!task || !isAssignedHomeworkTask(task, homework)) return false;
    const result = await tx.task.updateMany({ where, data: {
      title: edit.title, content: edit.content, options: edit.options,
    } });
    return result.count === 1;
  });
}
