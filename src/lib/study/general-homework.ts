import "server-only";
import type { StudySlot } from "@prisma/client";
import { db } from "../db";
import { addDaysIso, isoDay, partsIn } from "../time";
import { localInterval } from "./weekly-plan";

// Legacy slots have no target version. Keep the date of the slot even when
// its reminder is due on the previous local day.
export function generalHomeworkDay(slot: StudySlot, tz: string, now: Date, through: Date) {
  const last = isoDay(through, tz);
  const weekday = partsIn(now, tz).dow;
  for (let day = isoDay(now, tz), offset = 0; day <= last; day = addDaysIso(day, 1), offset++) {
    const matches = slot.repeat
      ? slot.weekday === (weekday + offset) % 7 && day >= slot.from && (!slot.until || day < slot.until)
      : slot.date === day;
    if (!matches) continue;
    const { start } = localInterval(day, slot.startMin, slot.durMin, tz);
    if (start > +now && start <= +through) return day;
  }
}

// A learner's own scheduled reminder before the next lesson takes precedence.
// Explicit hwp_ plans have separate per-exercise validation in plannedSteps.
export async function generalHomeworkPlanned(studentId: string, tz: string, now: Date, next: Date) {
  const range = { gte: isoDay(now, tz), lte: isoDay(next, tz) };
  const slots = await db.studySlot.findMany({
    where: { studentId, kind: "homework", remind: true, NOT: { id: { startsWith: "hwp_" } },
      OR: [{ repeat: true }, { date: range }] },
    include: { logs: { where: { day: range }, select: { day: true } } },
  });
  return slots.some(slot => {
    const day = generalHomeworkDay(slot, tz, now, next);
    return day && !slot.logs.some(log => log.day === day);
  });
}
