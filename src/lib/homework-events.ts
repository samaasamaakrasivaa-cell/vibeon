import "server-only";
import { db } from "./db";
import { publish } from "./live/bus";

export async function publishHomeworkChange(id: string, reviewQueue: boolean, letter?: { sid: string; taskId: string }) {
  const lesson = await db.lessonInstance.findUnique({ where: { id }, select: { slotId: true, teacherId: true } });
  const host = lesson?.slotId ? await db.lessonInstance.findFirst({
    where: { slotId: lesson.slotId, teacherId: lesson.teacherId },
    orderBy: { id: "asc" },
    select: { id: true },
  }) : null;
  // A W37 publication does not change submission state. Only its owner and teacher need a refreshed projection.
  if (letter) publish(`class:${host?.id ?? id}`, "writingPublished", { ...letter, lessonId: id, profile: "ege37" });
  else publish(`class:${host?.id ?? id}`, "reload", {});
  if (reviewQueue && lesson?.teacherId) publish(`homework-review:${lesson.teacherId}`, "change", {});
}
