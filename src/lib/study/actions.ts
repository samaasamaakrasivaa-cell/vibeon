"use server";
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { db } from "../db";
import { requireUser } from "../auth/session";
import { addDaysIso, dayStart, isoDay, minutesOfDay, mondayOf } from "../time";
import { notify } from "../notify";
import { isKind } from "./kinds";
import { draftCalendar, schedulePlan } from "./draft-data";
import { activityKey, activityTitle, draftWeek, isDraftKind, isWeekStart, localInterval, overlaps, remainingActivities, type DraftSlot, type WeekDraft } from "./weekly-plan";

type R = { ok: true } | { ok: false; error: string };
export type SlotInput = { kind: string; title?: string; repeat: boolean; weekday?: number; date?: string; startMin: number; durMin: number; remind: boolean };

/** Чей слот можно менять: сам ученик или его учитель. Возвращает ученика и кто действует. */
async function who(studentId?: string) {
  const me = await requireUser();
  if (me.role === "STUDENT") {
    const s = await db.student.findUnique({ where: { userId: me.id }, select: { id: true, teacherId: true, timezone: true, userId: true, name: true } });
    if (!s) throw new Error("not found");
    return { s, teacher: false, me };
  }
  const s = studentId ? await db.student.findUnique({ where: { id: studentId }, select: { id: true, teacherId: true, timezone: true, userId: true, name: true } }) : null;
  if (!s || s.teacherId !== me.id) throw new Error("not found");
  return { s, teacher: true, me };
}

const done = (studentId: string) => { revalidatePath("/student/schedule"); revalidatePath(`/teacher/students/${studentId}`); };
const isoOk = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

function clean(x: SlotInput, tz: string) {
  if (!isKind(x.kind) || x.kind === "words") return null;
  const title = (x.title ?? "").trim().slice(0, 80) || null;
  if (x.kind === "other" && !title) return null;
  const startMin = Math.max(0, Math.min(23 * 60 + 45, Math.round(x.startMin / 5) * 5));
  const durMin = Math.max(5, Math.min(240, Math.round(x.durMin / 5) * 5));
  if (x.repeat ? !(Number.isInteger(x.weekday) && x.weekday! >= 0 && x.weekday! <= 6) : !isoOk(x.date)) return null;
  return {
    kind: x.kind, title, repeat: x.repeat, weekday: x.repeat ? x.weekday! : null, date: x.repeat ? null : x.date!,
    startMin, durMin, remind: !!x.remind, from: x.repeat ? isoDay(new Date(), tz) : x.date!,
  };
}

const KIND_RU: Record<string, string> = { homework: "домашка", words: "слова", film: "фильм / сериал", podcast: "подкаст / аудио", reading: "чтение", speaking: "говорение", grammar: "грамматика", club: "разговорный клуб", exam: "подготовка к экзамену", other: "другое занятие" };

const draftStudent = { id: true, wordDays: true, wordGoal: true, remindAt: true } as const;

/** A draft is a preview for the current student. Reading it creates no calendar entries. */
export async function proposeStudyWeek(monday: string): Promise<({ ok: true } & WeekDraft) | { ok: false; error: string }> {
  const user = await requireUser("STUDENT");
  if (!isWeekStart(monday) || addDaysIso(monday, 6) < isoDay(new Date(), user.timezone)) return { ok: false, error: "past" };
  const student = await db.student.findUnique({ where: { userId: user.id }, select: draftStudent });
  if (!student) return { ok: false, error: "plan" };
  const plan = await schedulePlan(student.id);
  if (!plan) return { ok: false, error: "plan" };
  const calendar = await draftCalendar(student, monday, user.timezone);
  return {
    ok: true,
    revision: plan.revision,
    ...draftWeek(plan.items, monday, user.timezone, Date.now(), calendar.busy, calendar.existing),
  };
}

/** Recheck the published version and occupied times at confirmation, then save the whole draft. */
export async function confirmStudyWeek(monday: string, revision: string, slots: DraftSlot[]): Promise<R> {
  const user = await requireUser("STUDENT");
  if (!isWeekStart(monday) || !Array.isArray(slots) || !slots.length || slots.length > 70 || slots.some((slot) =>
    !slot || !isDraftKind(slot.kind) ||
    typeof slot.title !== "string" || !slot.title.trim() || slot.title.length > 80 ||
    !Number.isInteger(slot.day) || slot.day < 0 || slot.day > 6 ||
    !Number.isInteger(slot.startMin) || slot.startMin < 0 || slot.startMin % 5 !== 0 ||
    !Number.isInteger(slot.durMin) || slot.durMin < 5 || slot.durMin > 240 || slot.durMin % 5 !== 0 ||
    slot.startMin + slot.durMin > 1440
  )) return { ok: false, error: "bad" };

  try {
    const saved = await db.$transaction(async (tx) => {
      const student = await tx.student.findUnique({ where: { userId: user.id }, select: draftStudent });
      if (!student) return { error: "plan" } as const;
      const plan = await schedulePlan(student.id, tx);
      if (!plan || plan.revision !== revision) return { error: "plan" } as const;
      const { busy, existing } = await draftCalendar(student, monday, user.timezone, tx);
      const remaining = new Map<string, number>();
      for (const item of remainingActivities(plan.items, existing)) {
        const key = activityKey(item);
        remaining.set(key, (remaining.get(key) ?? 0) + item.needed);
      }
      const now = Date.now();
      const rows = slots.map((slot) => {
        const date = addDaysIso(monday, slot.day);
        return { studentId: student.id, kind: slot.kind, title: activityTitle(slot.title), repeat: false,
          date, from: date, startMin: slot.startMin, durMin: slot.durMin, remind: true };
      });
      for (const row of rows) {
        const key = activityKey(row);
        const available = remaining.get(key) ?? 0;
        if (available < 1) return { error: "plan" } as const;
        remaining.set(key, available - 1);
        const interval = localInterval(row.date, row.startMin, row.durMin, user.timezone);
        if (interval.start <= now) return { error: "past" } as const;
        if (minutesOfDay(new Date(interval.start), user.timezone) !== row.startMin ||
            interval.end > dayStart(addDaysIso(row.date, 1), user.timezone).getTime()) return { error: "bad" } as const;
        if (busy.some((block) => overlaps(interval, block))) return { error: "overlap" } as const;
        busy.push(interval);
      }
      await tx.studySlot.createMany({ data: rows });
      return { id: student.id } as const;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (!saved.id) return { ok: false, error: saved.error ?? "bad" };
    done(saved.id);
    return { ok: true };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return { ok: false, error: "overlap" };
    throw error;
  }
}

/** Новый слот (ученик себе или учитель ученику). */
export async function addSlot(x: SlotInput, studentId?: string): Promise<R> {
  const { s, teacher } = await who(studentId);
  const d = clean(x, s.timezone);
  if (!d) return { ok: false, error: "bad" };
  await db.studySlot.create({ data: { ...d, studentId: s.id, byTeacher: teacher } });
  // учитель поставил ученику слот — ученику уведомление
  if (teacher && s.userId) await notify({ userId: s.userId, kind: "lesson", title: `Преподаватель запланировал вам самостоятельную работу: ${d.title ?? KIND_RU[d.kind]}`, link: "/student/schedule" }).catch(() => null);
  done(s.id);
  return { ok: true };
}

/** Record an independent session and its completed minutes together. */
export async function recordCompletedSlot(x: SlotInput, slotId?: string, studentId?: string): Promise<R> {
  if (slotId?.startsWith("hwp_")) return { ok: false, error: "linked" };
  const owner = slotId ? await who(studentId) : null;
  const user = owner?.me ?? await requireUser("STUDENT");
  const tz = owner?.teacher ? owner.s.timezone : user.timezone;
  if (!x || (x.title !== undefined && typeof x.title !== "string")) return { ok: false, error: "bad" };
  const date = x.date;
  const { startMin, durMin } = x;
  if (x.repeat !== false || !date || !isoOk(date) || addDaysIso(date, 0) !== date ||
      !Number.isInteger(startMin) || startMin < 0 || startMin % 5 !== 0 ||
      !Number.isInteger(durMin) || durMin < 5 || durMin > 240 || durMin % 5 !== 0 ||
      startMin + durMin > 1440) return { ok: false, error: "bad" };
  const data = clean(x, tz);
  if (!data) return { ok: false, error: "bad" };
  const interval = localInterval(date, startMin, durMin, tz);
  if (minutesOfDay(new Date(interval.start), tz) !== startMin ||
      interval.end > dayStart(addDaysIso(date, 1), tz).getTime()) return { ok: false, error: "bad" };
  if (interval.end > Date.now()) return { ok: false, error: "future" };

  try {
    const saved = await db.$transaction(async (tx) => {
      const student = await tx.student.findUnique({
        where: owner?.teacher ? { id: owner.s.id, teacherId: user.id } : { userId: user.id }, select: draftStudent,
      });
      if (!student) return null;
      const existing = slotId ? await tx.studySlot.findFirst({
        where: { id: slotId, studentId: student.id, repeat: false },
        select: { date: true, startMin: true, durMin: true, remind: true,
          logs: { where: { status: "done", studentId: student.id, day: date }, select: { id: true }, take: 1 } },
      }) : null;
      const completedLog = existing?.logs[0];
      if (slotId && (existing?.date !== date || !completedLog)) return null;
      if (existing?.startMin !== startMin || existing.durMin !== durMin) {
        const { busy } = await draftCalendar(student, mondayOf(date), tz, tx, slotId);
        if (busy.some((block) => overlaps(interval, block))) return null;
      }
      const fields = { ...data, startMin, durMin, remind: existing?.remind ?? false };
      if (slotId && completedLog) {
        await tx.studySlot.update({ where: { id: slotId }, data: {
          ...fields, logs: { update: { where: { id: completedLog.id }, data: { minutes: durMin } } },
        } });
      } else {
        await tx.studySlot.create({ data: {
          ...fields, studentId: student.id, logs: { create: { studentId: student.id, day: date, status: "done", minutes: durMin } },
        } });
      }
      return student.id;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (!saved) return { ok: false, error: "overlap" };
    done(saved);
    revalidatePath("/student/route");
    revalidatePath("/student/progress");
    return { ok: true };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return { ok: false, error: "overlap" };
    throw error;
  }
}


/** Изменить слот целиком (для повторяющихся — всю серию с сегодняшнего дня: прошлые недели не трогаем). */
export async function updateSlot(id: string, x: SlotInput, studentId?: string): Promise<R> {
  if (id.startsWith("hwp_")) return { ok: false, error: "linked" };
  const { s } = await who(studentId);
  const sl = await db.studySlot.findUnique({ where: { id } });
  if (!sl || sl.studentId !== s.id) return { ok: false, error: "not found" };
  const d = clean(x, s.timezone);
  if (!d) return { ok: false, error: "bad" };
  const today = isoDay(new Date(), s.timezone);
  if (sl.repeat && sl.from < today && d.repeat) {
    // серия шла раньше: старую закрываем сегодняшним днём, новая — с сегодняшнего (отметки прошлых недель остаются у старой)
    await db.$transaction([
      db.studySlot.update({ where: { id }, data: { until: today } }),
      db.studySlot.create({ data: { ...d, studentId: s.id, byTeacher: sl.byTeacher, from: today } }),
    ]);
  } else {
    const updated = await db.studySlot.updateMany({
      where: { id, studentId: s.id, logs: sl.date && !sl.repeat ? { none: { day: sl.date, status: "done" } } : undefined },
      data: { ...d, from: d.repeat ? (sl.repeat ? sl.from : today) : d.date! },
    });
    if (!updated.count) return { ok: false, error: "completed" };
  }
  done(s.id);
  return { ok: true };
}

/** Удалить: только этот день (у повторяющегося) или весь слот / серию дальше. */
export async function removeSlot(id: string, scope: "day" | "all", day: string, studentId?: string): Promise<R> {
  if (id.startsWith("hwp_")) return { ok: false, error: "linked" };
  const { s } = await who(studentId);
  const sl = await db.studySlot.findUnique({ where: { id } });
  if (!sl || sl.studentId !== s.id) return { ok: false, error: "not found" };
  if (scope === "day" && sl.repeat && isoOk(day)) {
    await db.studyLog.upsert({ where: { slotId_day: { slotId: id, day } }, create: { slotId: id, studentId: s.id, day, status: "removed" }, update: { status: "removed", minutes: 0 } });
  } else if (sl.repeat) {
    const today = isoDay(new Date(), s.timezone);
    // прошлые недели с отметками сохраняем (они в маршруте), дальше слот не повторяется
    if (sl.from < today) await db.studySlot.update({ where: { id }, data: { until: today } });
    else await db.studySlot.delete({ where: { id } });
  } else await db.studySlot.delete({ where: { id } });
  done(s.id);
  return { ok: true };
}

/** «Сделал» / снять отметку. Минуты сделанного идут в часы маршрута (кроме домашки и слов — они считаются сами). */
export async function markSlot(id: string, day: string, on: boolean, studentId?: string): Promise<R> {
  if (id.startsWith("hwp_")) return { ok: false, error: "linked" };
  const { s } = await who(studentId);
  const sl = await db.studySlot.findUnique({ where: { id } });
  if (!sl || sl.studentId !== s.id || !isoOk(day)) return { ok: false, error: "not found" };
  if (day > isoDay(new Date(), s.timezone)) return { ok: false, error: "future" }; // будущее отметить нельзя
  if (on) await db.studyLog.upsert({ where: { slotId_day: { slotId: id, day } }, create: { slotId: id, studentId: s.id, day, status: "done", minutes: sl.durMin }, update: { status: "done", minutes: sl.durMin } });
  else await db.studyLog.deleteMany({ where: { slotId: id, day, status: "done" } });
  done(s.id);
  return { ok: true };
}

/** «Перенести»: этот день слота переносится на другой день и время (разовым слотом); пропуск без упрёков. */
export async function moveSlot(id: string, day: string, to: { date: string; startMin: number }, studentId?: string): Promise<R> {
  if (id.startsWith("hwp_")) return { ok: false, error: "linked" };
  const { s } = await who(studentId);
  const sl = await db.studySlot.findUnique({ where: { id } });
  if (!sl || sl.studentId !== s.id || !isoOk(day) || !isoOk(to.date)) return { ok: false, error: "bad" };
  const startMin = Math.max(0, Math.min(23 * 60 + 45, Math.round(to.startMin / 5) * 5));
  await db.$transaction(async (tx) => {
    if (sl.repeat) await tx.studyLog.upsert({ where: { slotId_day: { slotId: id, day } }, create: { slotId: id, studentId: s.id, day, status: "moved" }, update: { status: "moved", minutes: 0 } });
    else await tx.studySlot.delete({ where: { id } });
    await tx.studySlot.create({ data: { studentId: s.id, kind: sl.kind, title: sl.title, repeat: false, date: to.date, startMin, durMin: sl.durMin, remind: sl.remind, byTeacher: sl.byTeacher, from: to.date } });
  });
  done(s.id);
  return { ok: true };
}

/** Слот «Слова» — это настройки слов: время напоминания и дни. Перенесли в расписании — меняются настройки. */
export async function setWordsTime(startMin: number, days: number[], studentId?: string): Promise<R> {
  const { s } = await who(studentId);
  const m = Math.max(0, Math.min(23 * 60 + 55, Math.round(startMin / 5) * 5));
  const at = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const wd = [...new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  if (!wd.length) return { ok: false, error: "days" };
  await db.student.update({ where: { id: s.id }, data: { remindAt: at, wordDays: wd } });
  done(s.id); revalidatePath("/student/words");
  return { ok: true };
}
