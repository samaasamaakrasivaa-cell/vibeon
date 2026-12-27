import "server-only";
import { db } from "../db";
import type { User } from "@prisma/client";
import type { ClassNavigation } from "@/lib/class/navigation";

/** Кто может войти в класс: учитель урока и его ученик; у группового занятия — все ученики группы.
 *  Групповое занятие — уроки учеников с общим slotId: класс у них общий (host — первый урок занятия: состояние урока, доска, канал),
 *  а ответы, домашка и слова — у каждого ученика в его уроке. */
export async function classAccess(lessonId: string, user: User) {
  const lesson = await db.lessonInstance.findUnique({ where: { id: lessonId }, include: { student: true } });
  if (!lesson) return null;
  const slot = lesson.slotId
    ? await db.lessonInstance.findMany({ where: { slotId: lesson.slotId, teacherId: lesson.teacherId }, include: { student: true }, orderBy: { id: "asc" } })
    : [lesson];
  const host = slot[0] ?? lesson;
  const group = !!lesson.slotId;
  if (user.role === "TEACHER" && lesson.teacherId === user.id) return { lesson, host, slot, group, role: "teacher" as const, own: null };
  const own = slot.find((x) => x.student?.userId === user.id);
  if (user.role === "STUDENT" && own && own.student?.teacherId === host.teacherId) {
    if (host.templateId && own.studentId && !(own.status === "DONE" && own.startsAt <= new Date()) &&
        !own.startedAt && !await db.materialAccess.findUnique({ where: {
          studentId_templateId: { studentId: own.studentId, templateId: host.templateId },
        }, select: { studentId: true } })) return null;
    return { lesson: own, host, slot, group, role: "student" as const, own };
  }
  return null;
}

export type LiveState = {
  templatePinnedAt?: number;
  contextTranslation?: boolean;
  classNavigation?: ClassNavigation;
  rubricId?: string | null; spotlight?: { taskId: string; at: number; pinnedAt?: number; templateId?: string | null; tab?: "lesson" | "homework"; rubricId?: string | null } | null; hidden?: string[]; follow?: boolean;
  // timer: left — стоит на паузе (сколько секунд осталось); taskId — таймер к заданию
  lockBoard?: boolean; page?: number; timer?: { endsAt: number; left?: number; taskId?: string } | null; tab?: string; scriptOpen?: string[];
  marks?: Record<string, number[] | Record<string, number>>; marksShown?: string[];
  hwErr?: boolean; hwErrAt?: number; // Общий фильтр домашки и версия последнего выбора преподавателя
};
