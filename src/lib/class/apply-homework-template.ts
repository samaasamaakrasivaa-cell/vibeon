import "server-only";
import { Prisma, type Task } from "@prisma/client";
import { classroomHomework, homeworkHistoryRestored, homeworkTaskIds, homeworkWithHistory } from "./homework-template";
import { db } from "../db";
import { isArchivedMaterial } from "../tasks/archived-material";
import { isAssignedHomeworkTask } from "../homework-review";
import { lockBuilderTemplates } from "../teacher/builder-history";

export async function restoreArchivedHomework(tx: Prisma.TransactionClient, lessonIds: string[]) {
  // Lock in a consistent order, also used to serialize assignment changes and live metadata edits.
  const lessons = await tx.$queryRaw<{ id: string; templateId: string | null; live: Prisma.JsonObject }[]>`
    SELECT "id", "templateId", "live" FROM "LessonInstance" WHERE "id" IN (${Prisma.join(lessonIds)}) ORDER BY "id" FOR UPDATE
  `;
  const homework = await tx.homework.findMany({ where: { lessonInstanceId: { in: lessonIds } } });
  const byLesson = new Map(homework.map((row) => [row.lessonInstanceId, row]));
  for (const lesson of lessons) {
    const row = byLesson.get(lesson.id);
    if (!row || !lesson.live?.hwByTemplate || homeworkHistoryRestored(lesson.live)) continue;
    const { taskIds, extraTaskIds, removedTaskIds, taskOrder, wordTraining } = homeworkWithHistory(row, lesson.live, lesson.templateId);
    await tx.homework.update({ where: { id: row.id }, data: { taskIds, extraTaskIds, removedTaskIds, taskOrder, wordTraining } });
    await tx.lessonInstance.update({ where: { id: lesson.id }, data: { live: { ...lesson.live, hwHistoryRestored: true } } });
  }
}

/** Legacy automatic assignments used the currently pinned template as their
 * implicit source. Freeze that source before replacing it; the new template's
 * prepared cards are not issued merely by opening it. Existing explicit IDs,
 * removal markers, answers, and review records are left intact. */
export async function preserveHomeworkBeforeTemplateChange(tx: Prisma.TransactionClient, lessonIds: string[], nextTemplateId: string, teacherId: string) {
  await restoreArchivedHomework(tx, lessonIds);
  const old = await tx.lessonInstance.findMany({
    where: { id: { in: lessonIds }, teacherId, OR: [{ templateId: { not: nextTemplateId } }, { templateId: null }], homework: { is: { manual: false } } },
    select: { templateId: true, homework: true, live: true },
  });
  const templateIds = [...new Set(old.flatMap(row => row.templateId ? [row.templateId] : []))];
  if (templateIds.length) await lockBuilderTemplates(tx, templateIds);
  const tasks = templateIds.length ? await tx.task.findMany({
    where: { templateId: { in: templateIds }, section: "homework", hidden: false,
      template: { unit: { course: { teacherId } } } },
    orderBy: [{ order: "asc" }, { id: "asc" }],
  }) : [];
  for (const lesson of old) {
    if (!lesson.homework) continue;
    const selection = classroomHomework(lesson.homework, lesson.live, lesson.templateId);
    const implicit = tasks.filter(task => task.templateId === lesson.templateId && isAssignedHomeworkTask(task, selection)).map(task => task.id);
    // Keep existing taskOrder and explicit ID arrays; don't apply legacy
    // automatic assignment to the next template.
    await tx.homework.update({ where: { id: lesson.homework.id }, data: {
      taskIds: [...new Set([...lesson.homework.taskIds, ...implicit])], manual: true,
    } });
  }
}

export async function loadClassTaskAssignment(lessonId: string) {
  const lesson = await db.lessonInstance.findUnique({
    where: { id: lessonId },
    select: { slotId: true, teacherId: true, templateId: true, live: true, homework: true },
  });
  if (!lesson) return null;
  const host = lesson.slotId ? await db.lessonInstance.findFirst({
    where: { slotId: lesson.slotId, teacherId: lesson.teacherId },
    orderBy: { id: "asc" },
    select: { templateId: true },
  }) : lesson;
  return { ...lesson, classTemplateId: host?.templateId ?? null };
}

export async function classTaskCanBeUsed(task: Task, lessonId: string, teacher: boolean) {
  const assignment = await loadClassTaskAssignment(lessonId);
  return !!assignment && canUseAssignedTask(task, assignment, teacher);
}

export async function canUseAssignedTask(
  task: Task,
  lesson: NonNullable<Awaited<ReturnType<typeof loadClassTaskAssignment>>>,
  teacher: boolean,
) {
  if (!isArchivedMaterial(task.section) && task.templateId === lesson.classTemplateId && (teacher || task.section !== "homework")) return true;
  if (!lesson.homework) return false;
  const homework = classroomHomework(lesson.homework, lesson.live, lesson.templateId);
  if (!isAssignedHomeworkTask(task, homework)) return false;
  if (task.templateId === lesson.classTemplateId) return true;
  return homeworkTaskIds(homework).includes(task.id) && !!lesson.teacherId &&
    !!await db.task.count({ where: { id: task.id, template: { unit: { course: { teacherId: lesson.teacherId } } } } });
}
