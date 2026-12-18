import type { LessonInstance } from "@prisma/client";
import { db } from "../db";
import { homeworkFor } from "../homework";

type Lesson = Pick<LessonInstance, "id" | "studentId" | "groupId" | "slotId" | "startsAt">;
type Homework = Awaited<ReturnType<typeof homeworkFor>>[number];

/** Match the classroom history for each learner before collapsing a group into one card. */
export async function dashboardHomework(teacherId: string, lessons: Lesson[]) {
  const result = new Map<string, Homework[]>();
  const targets = lessons.filter((lesson) => lesson.studentId);
  if (!targets.length) return result;

  // Read only IDs first. Opening a class can leave an empty homework row.
  const candidates = await db.lessonInstance.findMany({
    where: {
      teacherId, status: { in: ["DONE", "PLANNED"] }, homework: { isNot: null },
      OR: targets.map(({ studentId, groupId, startsAt }) => ({ studentId, groupId, startsAt: { lte: startsAt } })),
    },
    select: { id: true, studentId: true, groupId: true, startsAt: true },
    orderBy: [{ startsAt: "desc" }, { id: "desc" }],
  });
  const pending = targets.map((lesson) => ({
    lesson,
    ids: candidates.filter((row) => row.studentId === lesson.studentId && row.groupId === lesson.groupId &&
      (row.startsAt < lesson.startsAt || row.id === lesson.id)).map(({ id }) => id),
  }));
  // Fetch the latest candidates together. Go back further only for empty or withdrawn assignments.
  for (let size = 2; pending.some(({ ids }) => ids.length); size *= 2) {
    const batch = pending.map(({ ids }) => ids.splice(0, size));
    const rows = await homeworkFor({ teacherId }, [...new Set(batch.flat())]);
    const byId = new Map(rows.map((row) => [row.lesson.id, row]));
    for (const [index, { lesson, ids }] of pending.entries()) {
      const current = batch[index].map((id) => byId.get(id)).find((row) => row !== undefined);
      if (!current) continue;
      const card = lesson.slotId ?? lesson.id;
      result.set(card, [...(result.get(card) ?? []), current]);
      ids.length = 0;
    }
  }
  return result;
}
