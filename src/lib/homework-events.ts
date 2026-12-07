import "server-only";
import { db } from "./db";
import { publish } from "./live/bus";

export async function publishHomeworkChange(id: string, reviewQueue: boolean) {
  const lesson = await db.lessonInstance.findUnique({ where: { id }, select: { slotId: true, teacherId: true } });
  const host = lesson?.slotId ? await db.lessonInstance.findFirst({
    where: { slotId: lesson.slotId, teacherId: lesson.teacherId },
    orderBy: { id: "asc" },
    select: { id: true },
  }) : null;
  publish(`class:${host?.id ?? id}`, "reload", {});
  if (reviewQueue && lesson?.teacherId) publish(`homework-review:${lesson.teacherId}`, "change", {});
}
