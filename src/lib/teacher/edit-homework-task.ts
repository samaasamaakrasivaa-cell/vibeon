import "server-only";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { classroomHomework, homeworkTaskIds } from "../class/homework-template";
import { isArchivedMaterial } from "../tasks/archived-material";
import { isAssignedHomeworkTask } from "../homework-review";

/** An assignment from another template is shown as "homework" even for an in-class task.
 * Only edit the original exercise, never its placement, visibility, type or student work. */
export async function editEarlierHomeworkTask(
  teacherId: string, instanceId: string, templateId: string, taskId: string,
  edit: { type: string; title: string; content: string; options: Prisma.InputJsonObject },
  submittedOptions: unknown = edit.options,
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
    // Match the answer transaction's LessonInstance -> Task lock order.
    // Take the Task lock before reading answers so a concurrent save either
    // commits before our protection check or observes the new revision.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT t.id FROM "Task" t
      JOIN "LessonTemplate" l ON l.id = t."templateId"
      JOIN "Unit" u ON u.id = l."unitId"
      JOIN "Course" c ON c.id = u."courseId"
      WHERE t.id = ${taskId} AND t."templateId" = ${templateId} AND c."teacherId" = ${teacherId}
      FOR UPDATE OF t
    `;
    if (!locked.length) return false;
    const task = await tx.task.findFirst({ where });
    if (!task || isArchivedMaterial(task.section) || !isAssignedHomeworkTask(task, homework)) return false;
    // Published reviews are bound to the exact prompt. Other exercises can also
    // use row indices in unfinished answers. Check all uses of the same Task.
    // Normalization can add empty arrays to old options. A title-only edit
    // must keep the original options apart from the internal revision token.
    const withoutRevision = (value: unknown) => {
      const { builderRevision: _revision, ...other } = (value ?? {}) as Record<string, unknown>;
      return other;
    };
    const optionsChanged = !isDeepStrictEqual(withoutRevision(task.options), withoutRevision(submittedOptions)) &&
      !isDeepStrictEqual(withoutRevision(task.options), withoutRevision(edit.options));
    const changingExercise = edit.content !== task.content || optionsChanged;
    const changingRevision = changingExercise || edit.title !== task.title;
    const freeResponse = ["essay", "record"].includes(task.type) || (task.type === "speak" && !optionsChanged)
      || (task.type === "image" && (task.options as { answer?: boolean } | null)?.answer === true);
    const protectedAnswer: Prisma.AnswerWhereInput = freeResponse
      ? { status: { not: "DRAFT" } }
      : { OR: [{ status: { not: "DRAFT" } }, { NOT: { payload: { equals: {} } } }] };
    const result = await tx.task.updateMany({ where: {
      ...where, hidden: task.hidden, options: { equals: task.options ?? Prisma.JsonNull }, content: task.content,
      ...(changingExercise ? { answers: { none: protectedAnswer } } : {}),
    }, data: {
      title: edit.title, content: edit.content,
      // Every actual edit to the prompt (including a formerly unversioned
      // task or title-only correction) must give old tabs a stale-task
      // response. Keep all existing option fields on a title-only edit;
      // published reviews and saved drafts are not rewritten.
      ...(changingRevision ? { options: {
        ...((optionsChanged ? edit.options : task.options ?? {}) as Prisma.InputJsonObject),
        builderRevision: randomUUID(),
      } } : {}),
    } });
    if (!result.count && changingExercise && await tx.answer.findFirst({
      where: { taskId, ...protectedAnswer }, select: { id: true },
    })) return "protected" as const;
    return result.count === 1;
  });
}
