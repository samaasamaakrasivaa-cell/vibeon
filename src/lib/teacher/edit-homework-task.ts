import "server-only";
import { Prisma } from "@prisma/client";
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
    // Published reviews are bound to the exact prompt. Other exercises can also
    // use row indices in unfinished answers. Check all uses of the same Task.
    const changingContent = edit.content !== task.content;
    const freeResponse = ["essay", "record", "speak"].includes(task.type);
    const protectedAnswer: Prisma.AnswerWhereInput = freeResponse
      ? { status: { not: "DRAFT" } }
      : { OR: [{ status: { not: "DRAFT" } }, { NOT: { payload: { equals: {} } } }] };
    const result = await tx.task.updateMany({ where: {
      ...where, hidden: task.hidden, options: { equals: task.options ?? Prisma.JsonNull }, content: task.content,
      ...(changingContent ? { answers: { none: protectedAnswer } } : {}),
    }, data: {
      title: edit.title, content: edit.content, options: edit.options,
    } });
    if (!result.count && changingContent && await tx.answer.findFirst({
      where: { taskId, ...protectedAnswer }, select: { id: true },
    })) return "protected" as const;
    return result.count === 1;
  });
}
