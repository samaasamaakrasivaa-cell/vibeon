import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "../db";
import { hasStudentOverlap, inTeacherSchedule } from "./schedule-conflicts";

/** Прошедшие запланированные уроки считаем проведёнными; учитель может поменять на «пропуск» или «отмену». */
export async function autoCompletePast(teacherId: string) {
  await db.$executeRaw`
    UPDATE "LessonInstance" SET status = 'DONE'
    WHERE "teacherId" = ${teacherId} AND status = 'PLANNED'
      AND "startsAt" + ("durationMin" * interval '1 minute') < (now() at time zone 'UTC')`; // startsAt хранится в UTC без пояса
}

/** Еженедельные серии продлеваются сами, когда до их конца остаётся меньше 8 недель. */
export async function extendSeries(teacherId: string) {
  const horizon = new Date(Date.now() + 8 * 7 * 864e5);
  await inTeacherSchedule(teacherId, async (tx) => {
    const series = await tx.lessonInstance.groupBy({
      by: ["seriesId"],
      where: { teacherId, seriesId: { not: null } },
      _max: { startsAt: true },
    });
    for (const entry of series) {
      if (!entry.seriesId || !entry._max.startsAt || entry._max.startsAt > horizon) continue;
      const last = await tx.lessonInstance.findFirst({
        where: { teacherId, seriesId: entry.seriesId, startsAt: entry._max.startsAt },
      });
      if (!last) continue;
      const group = last.groupId && last.slotId ? await tx.group.findUnique({
        where: { id: last.groupId, teacherId }, include: { members: { include: { student: true } } },
      }) : null;
      const members = group?.members.map((member) => member.student).filter((student) => student.status !== "ARCHIVED") ?? [];
      if (last.slotId && !members.length) continue;
      if (!last.slotId && last.studentId && !(await tx.student.findFirst({ where: { id: last.studentId, status: "ACTIVE" } }))) continue;
      const weeks = Array.from({ length: 26 }, (_, index) => {
        const base = {
          teacherId, groupId: last.groupId, durationMin: last.durationMin, seriesId: entry.seriesId,
          startsAt: new Date(last.startsAt.getTime() + (index + 1) * 7 * 864e5),
        };
        if (!group) return [{ ...base, studentId: last.studentId, price: last.price }];
        const slotId = randomUUID();
        return members.map((student) => ({ ...base, slotId, studentId: student.id, price: group.price ?? student.price ?? null }));
      });
      const rows = weeks.flat();
      if (!(await hasStudentOverlap(tx, teacherId, rows))) {
        await tx.lessonInstance.createMany({ data: rows });
        continue;
      }
      // An occupied week must not produce either a duplicate or a partial group lesson.
      for (const week of weeks) {
        if (!(await hasStudentOverlap(tx, teacherId, week))) await tx.lessonInstance.createMany({ data: week });
      }
    }
  });
}

export async function syncSchedule(teacherId: string) {
  await autoCompletePast(teacherId);
  await extendSeries(teacherId);
}

export const lessonInclude = {
  student: { select: { id: true, name: true, lastName: true, price: true, callLink: true } },
  group: { select: { id: true, title: true, callLink: true, avatar: true } },
} as const;

/** Групповое занятие в расписании и на «Сегодня» — одна строка (первый урок занятия). */
export function oneSlot<T extends { slotId: string | null }>(rows: T[]) {
  const seen = new Set<string>();
  return rows.filter((l) => !l.slotId || (seen.has(l.slotId) ? false : (seen.add(l.slotId), true)));
}

/** Отмена части группы сохраняет слот. Представитель отменён только у полностью отменённой группы. */
export function oneScheduledSlot<T extends { slotId: string | null; status: string }>(rows: T[]) {
  const representative = new Map<string, T>();
  const priority = (status: string) => status === "DONE" ? 3 : status === "CANCELLED" ? 0 : status === "MISSED" ? 1 : 2;
  for (const lesson of rows) {
    if (!lesson.slotId) continue;
    const prev = representative.get(lesson.slotId);
    if (!prev || priority(prev.status) < priority(lesson.status)) representative.set(lesson.slotId, lesson);
  }
  return oneSlot(rows.map(l => l.slotId ? representative.get(l.slotId)! : l));
}

export function lessonWho(l: { trialName: string | null; student: { name: string; lastName: string | null } | null; group: { title: string } | null }) {
  return l.group?.title ?? (l.student ? [l.student.name, l.student.lastName].filter(Boolean).join(" ") : (l.trialName ?? "—"));
}

/** Сколько заработано: проведённые уроки и оплачиваемые пропуски (пробные не считаются). */
export function earnedOf(l: { status: string; charged: boolean; isTrial: boolean; price: number | null }) {
  // пробный: бесплатный (цена 0) не считается; платный — как проведённый урок
  if (l.isTrial) return l.status === "DONE" ? (l.price ?? 0) : 0;
  return (l.status === "DONE" || (l.status === "MISSED" && l.charged)) ? (l.price ?? 0) : 0;
}

export const rub = (n: number, lang: "ru" | "en" = "ru") =>
  new Intl.NumberFormat(lang === "ru" ? "ru-RU" : "en-GB").format(n).replace(/,/g, " ") + " ₽";
