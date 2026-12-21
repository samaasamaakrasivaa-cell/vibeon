"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createHash, randomUUID } from "node:crypto";
import { Prisma, type LessonStatus, type PayType } from "@prisma/client";
import { callLinkOf } from "../lessons/call-link";
import { db } from "../db";
import { requireUser } from "../auth/session";
import { addDaysIso, fromZoned, hhmm, isoDay, parseIsoDay } from "../time";
import { getT } from "../i18n/server";
import { invalidatePracticeSchedule } from "../live/meeting-server";
import { invalidateLessonSessions, withLessonLifecycleLock } from "../live/lesson-session";
import { notify, notifyPayer } from "../notify";
import { paymentDate } from "../billing/payment-date";
import { retainPostpaid } from "../billing/receivables";
import { giftRenewalPrefix, isGiftRenewal } from "../billing/pack-history";
import { isRenewal, renewalTerms } from "../billing/renewal-details";
import { detachOpenLessons } from "../billing/payment-state";
import { nextPricedLessons, validLessonPrice, writeLessonPrices } from "../billing/prices";
import { scheduleRangeMinutes } from "./schedule-range";
import { hasStudentOverlap, inTeacherSchedule } from "./schedule-conflicts";
import { patchStudentForm } from "../student/form";

export type Result = { ok: true; id?: string } | { ok: false; error: string };

const SERIES_WEEKS = 26; // еженедельный урок создаётся на полгода вперёд и продлевается сам
const DURATIONS = [30, 45, 60, 90, 120];

async function me() {
  return requireUser("TEACHER");
}

export async function refreshTeacherDashboard() {
  await me();
  revalidatePath("/teacher");
}

async function ownLesson(id: string, teacherId: string) {
  const l = await db.lessonInstance.findUnique({ where: { id } });
  if (!l || l.teacherId !== teacherId) throw new Error("not found");
  return l;
}

/** Групповое занятие: уроки всех учеников с тем же slotId; обычный урок — только он сам. */
async function slotOf<T extends { id: string; slotId: string | null; teacherId: string | null }>(l: T) {
  if (!l.slotId) return [l];
  return db.lessonInstance.findMany({ where: { slotId: l.slotId, teacherId: l.teacherId } });
}

async function ownStudent(id: string, teacherId: string) {
  const s = await db.student.findUnique({ where: { id } });
  if (!s || s.teacherId !== teacherId) throw new Error("not found");
  return s;
}

function refresh(studentId?: string | null) {
  revalidatePath("/teacher", "layout");
  if (studentId) revalidatePath(`/teacher/students/${studentId}`);
}

function parseWhen(date: string, start: string, tz: string) {
  const d = parseIsoDay(date);
  const m = /^(\d{1,2}):(\d{2})$/.exec(start);
  if (!d || !m) return null;
  return fromZoned(d.y, d.m, d.d, +m[1], +m[2], tz);
}

// ───────── Уроки ─────────

/** Ник Telegram в одном виде: «@nick». Понимает «nick», «@nick», «@@nick», «t.me/nick», «https://t.me/nick». */
function tgNick(v: string) {
  const n = v.trim().replace(/^(https?:\/\/)?(www\.)?(t|telegram)\.me\//i, "").replace(/^@+/, "").replace(/[/?#].*$/, "").trim().slice(0, 40);
  return n ? "@" + n : null;
}

export async function createLesson(input: {
  studentId?: string | null;
  groupId?: string | null; // групповое занятие: урок каждому ученику группы, связанные общим slotId
  isTrial: boolean;
  trialName?: string;
  date: string;
  start: string;
  repeat: boolean;
  trialPrice?: number; // платный пробный урок: > 0 — попадает в финансы
} & ({ durationMin: number; end?: never } | { durationMin?: never; end: string })): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  const range = input.end === undefined ? null : scheduleRange({ date: input.date, start: input.start, end: input.end }, teacher.timezone);
  if (input.end !== undefined && !range) return { ok: false, error: t("sch.err.time") };
  const startsAt = range?.startsAt ?? parseWhen(input.date, input.start, teacher.timezone);
  if (!startsAt) return { ok: false, error: t("sch.err.time") };
  const presetDuration = input.durationMin ?? 60;
  const durationMin = range
    ? (range.endsAt.getTime() - range.startsAt.getTime()) / 60_000
    : DURATIONS.includes(presetDuration) ? presetDuration : 60;

  let studentId: string | null = null;
  let rows: (Prisma.LessonInstanceCreateManyInput & { studentId: string | null; startsAt: Date; durationMin: number })[];
  if (input.groupId && !input.isTrial) {
    const group = await db.group.findUnique({ where: { id: input.groupId }, include: { members: { include: { student: true } } } });
    if (!group || group.teacherId !== teacher.id) return { ok: false, error: t("sch.err.student") };
    const members = group.members.map((member) => member.student).filter((member) => member.status !== "ARCHIVED");
    if (!members.length) return { ok: false, error: t("grp.err.members") };
    const seriesId = input.repeat ? randomUUID() : null;
    rows = Array.from({ length: input.repeat ? SERIES_WEEKS : 1 }, (_, index) => {
      const slotId = randomUUID();
      const at = new Date(startsAt.getTime() + index * 7 * 864e5);
      return members.map((member) => ({
        teacherId: teacher.id, studentId: member.id, groupId: group.id, slotId, seriesId,
        startsAt: at, durationMin, price: group.price ?? member.price ?? null,
      }));
    }).flat();
  } else {
    const student = input.studentId ? await ownStudent(input.studentId, teacher.id) : null;
    studentId = student?.id ?? null;
    const trialName = input.trialName?.trim().slice(0, 80) || null;
    if (!student && !(input.isTrial && trialName)) return { ok: false, error: t(input.isTrial ? "sch.err.trialName" : "sch.err.student") };
    const repeat = input.repeat && !input.isTrial;
    const seriesId = repeat ? randomUUID() : null;
    const price = input.isTrial ? Math.max(0, Math.min(1_000_000, Math.round(input.trialPrice ?? 0))) : student?.price ?? null;
    rows = Array.from({ length: repeat ? SERIES_WEEKS : 1 }, (_, index) => ({
      teacherId: teacher.id, studentId: student?.id ?? null, durationMin, isTrial: input.isTrial,
      trialName: student ? null : trialName, price, seriesId,
      startsAt: new Date(startsAt.getTime() + index * 7 * 864e5),
    }));
  }
  const created = await inTeacherSchedule(teacher.id, async (tx) => {
    if (await hasStudentOverlap(tx, teacher.id, rows)) return false;
    await tx.lessonInstance.createMany({ data: rows });
    return true;
  });
  if (!created) return { ok: false, error: t("sch.studentOverlap") };
  refresh(studentId);
  return { ok: true };
}

export async function saveLessonNote(id: string, note: string): Promise<Result> {
  const teacher = await me();
  const l = await ownLesson(id, teacher.id);
  await db.lessonInstance.updateMany({ where: { id: { in: (await slotOf(l)).map((x) => x.id) } }, data: { note: note.trim().slice(0, 2000) || null } });
  refresh(l.studentId);
  return { ok: true };
}

/** «Комментарий после урока» с главной: уходит в заметку к следующему запланированному уроку этого ученика (у группы — группы),
 *  чтобы на нём было видно, на чём остановились. Заметка следующего урока заменяется этим текстом (учитель видит её заранее). */
export async function afterLessonNote(id: string, note: string): Promise<Result & { date?: string }> {
  const { t } = await getT();
  const teacher = await me();
  const l = await ownLesson(id, teacher.id);
  const who = l.groupId ? { groupId: l.groupId } : l.studentId ? { studentId: l.studentId, groupId: null } : null;
  if (!who) return { ok: false, error: t("today.noNext") };
  const next = await db.lessonInstance.findFirst({ where: { teacherId: teacher.id, ...who, status: "PLANNED", startsAt: { gt: l.startsAt } }, orderBy: { startsAt: "asc" } });
  if (!next) return { ok: false, error: t("today.noNext") };
  await db.lessonInstance.updateMany({ where: { id: { in: (await slotOf(next)).map((x) => x.id) } }, data: { note: note.trim().slice(0, 2000) || null } });
  refresh(l.studentId);
  return { ok: true, date: next.startsAt.toISOString() };
}

/** Show the scope before changing the student's standard price from this lesson onwards. */
export async function lessonPriceScope(id: string) {
  const teacher = await me();
  const lesson = await ownLesson(id, teacher.id);
  if (!lesson.studentId || lesson.isTrial || lesson.groupId) return null;
  const [past, planned] = await Promise.all(["DONE", "PLANNED"].map((status) =>
    db.lessonInstance.count({
      where: { ...nextPricedLessons({ ...lesson, studentId: lesson.studentId!, teacherId: teacher.id }),
        status: status === "DONE" ? { in: ["DONE", "MISSED"] } : "PLANNED" },
    }),
  ));
  return { past, planned, startsAt: lesson.startsAt.toISOString(), timezone: teacher.timezone };
}

export async function setLessonPrice(id: string, price: number, fromLesson = false): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  if (!validLessonPrice(price)) return { ok: false, error: t("sch.priceBad") };
  const changed = await inTeacherSchedule(teacher.id, async (tx) => {
    const lesson = await tx.lessonInstance.findFirst({
      where: { id, teacherId: teacher.id }, include: { student: { select: { id: true, price: true } } },
    });
    if (!lesson) return "pay.err.notFound" as const;
    if (!lesson.student) {
      if (fromLesson) return "sch.priceBad" as const;
      await tx.lessonInstance.update({ where: { id }, data: { price } });
      return null;
    }
    const student = lesson.student;
    if (fromLesson && (lesson.isTrial || lesson.groupId)) return "sch.priceBad" as const;
    const later = fromLesson ? await tx.lessonInstance.findMany({
      where: nextPricedLessons({ ...lesson, studentId: student.id, teacherId: teacher.id }), select: { id: true },
    }) : [];
    const prices = new Map([id, ...later.map((entry) => entry.id)].map((key) => [key, price] as const));
    if (!(await writeLessonPrices(tx, student.id, student.price ?? 0, prices))) return "sch.priceBad" as const;
    if (fromLesson) await tx.student.update({ where: { id: student.id }, data: { price } });
    return null;
  });
  if (changed) return { ok: false, error: t(changed) };
  refresh();
  revalidatePath("/student", "layout");
  return { ok: true };
}

/** Ссылка на созвон — одна на ученика (у группы — на группу): из урока, расписания или анкеты сохраняется в анкету / настройки группы,
 *  и все уроки этого ученика (группы) берут её оттуда. Пусто — убрать ссылку. */
export async function setCallLink(lessonId: string, link: string): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  const l = await ownLesson(lessonId, teacher.id);
  const v = (link ?? "").trim().slice(0, 500);
  if (v && !/^https?:\/\/\S+$/i.test(v)) return { ok: false, error: t("tp.err.link") };
  if (l.groupId) {
    await db.group.update({ where: { id: l.groupId }, data: { callLink: v || null } });
    await db.lessonInstance.updateMany({ where: { groupId: l.groupId }, data: { callLink: null } });
  } else if (l.studentId) {
    await db.student.update({ where: { id: l.studentId }, data: { callLink: v || null } });
    await db.lessonInstance.updateMany({ where: { studentId: l.studentId, groupId: null }, data: { callLink: null } });
  } else {
    await db.lessonInstance.update({ where: { id: l.id }, data: { callLink: v || null } }); // пробный урок без ученика
  }
  refresh(l.studentId);
  revalidatePath(`/class/${lessonId}`);
  return { ok: true };
}

/** Ссылка из карточки на главной относится к одному занятию. */
export async function setLessonCallLink(lessonId: string, link: string): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  const lesson = await ownLesson(lessonId, teacher.id);
  const value = callLinkOf(link.trim());
  if (!value || value.length > 500) return { ok: false, error: t("tp.err.link") };
  if (lesson.status !== "PLANNED") return { ok: false, error: t("sch.callSaveError") };

  await db.lessonInstance.updateMany({
    where: { teacherId: teacher.id, ...(lesson.slotId ? { slotId: lesson.slotId } : { id: lesson.id }) },
    data: { callLink: value },
  });
  refresh(lesson.studentId);
  revalidatePath("/student");
  return { ok: true };
}

export async function setLessonStatus(id: string, status: LessonStatus, charged = true): Promise<Result> {
  const teacher = await me();
  const l = await ownLesson(id, teacher.id);
  if (!["DONE", "MISSED", "CANCELLED", "PLANNED"].includes(status)) return { ok: false, error: "status" };
  const ids = (await slotOf(l)).map((x) => x.id);
  if (!ids.length) return { ok: false, error: "not found" };
  const changed = await withLessonLifecycleLock(teacher.id, l, () => inTeacherSchedule(teacher.id, async (tx) => {
    if (status === "PLANNED" || status === "DONE") {
      const restored = await tx.lessonInstance.findMany({ where: { id: { in: ids }, status: "CANCELLED" } });
      if (await hasStudentOverlap(tx, teacher.id, restored, ids)) return false;
      const [overlap] = await tx.$queryRaw<{ id: string }[]>`
        SELECT occupied.id FROM "LessonInstance" AS restored
        JOIN "LessonInstance" AS occupied ON occupied."teacherId" = restored."teacherId"
          AND occupied."startsAt" < restored."startsAt" + restored."durationMin" * interval '1 minute'
          AND restored."startsAt" < occupied."startsAt" + occupied."durationMin" * interval '1 minute'
        WHERE restored.id IN (${Prisma.join(ids)})
          AND restored.status = 'CANCELLED'
          AND occupied.id NOT IN (${Prisma.join(ids)})
          AND ((${status} = 'DONE' AND occupied.status = 'DONE')
            OR (occupied.status = 'PLANNED'
              AND restored."startsAt" + restored."durationMin" * interval '1 minute' > ${new Date()}))
        LIMIT 1
      `;
      if (overlap) return false;
    }
    const willCharge = status === "MISSED" ? charged : status === "DONE";
    if (status === "CANCELLED" || (status === "MISSED" && !charged)) {
      const invoices = await tx.invoice.findMany({
        where: { student: { teacherId: teacher.id }, lessonIds: { hasSome: ids }, status: { in: ["SENT", "PROOF_SENT"] } },
        include: { student: { select: { price: true } } },
      });
      const lessons = await tx.lessonInstance.findMany({ where: { id: { in: ids } }, select: { id: true, studentId: true, deductedAt: true } });
      const returns = await correctionPackReturns(tx, lessons);
      if (!returns) return "sch.correctionPack" as const;
      await returnCorrectionPacks(tx, returns);
      for (const invoice of invoices) await detachOpenLessons(tx, invoice, ids, invoice.student.price ?? 0);
    }
    await tx.lessonInstance.updateMany({ where: { id: { in: ids } }, data: {
      status, charged: willCharge,
      ...(status === "CANCELLED" || (status === "MISSED" && !charged) ? { deductedAt: null } : {}),
    } });
    if (status !== "DONE") await invalidateLessonSessions(tx, ids);
    return true;
  })).catch((failure) => {
    if (failure instanceof ScheduleCorrectionConflict) return failure.label;
    throw failure;
  });
  if (changed !== true) return { ok: false, error: (await getT()).t(changed || "sch.restoreConflict") };
  await invalidatePracticeSchedule(teacher.id,l).catch(() => undefined);
  refresh(l.studentId);
  revalidatePath("/student", "layout");
  return { ok: true };
}

export async function moveLesson(id: string, date: string, start: string, fix = false): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  const l = await ownLesson(id, teacher.id);
  const startsAt = parseWhen(date, start, teacher.timezone);
  if (!startsAt) return { ok: false, error: t("sch.err.time") };
  // Переносится только этот урок; еженедельная серия остаётся в своё время.
  // fix — исправление ошибки (неверно поставили дату): не считается переносом и не попадает в статистику переносов.
  const past = startsAt.getTime() + l.durationMin * 60000 < Date.now();
  const moved = await withLessonLifecycleLock(teacher.id, l, () => inTeacherSchedule(teacher.id, async (tx) => {
    const lessons = await tx.lessonInstance.findMany({ where: {
      teacherId: teacher.id, ...(l.slotId ? { slotId: l.slotId } : { id: l.id }),
    } });
    const ids = lessons.map((lesson) => lesson.id);
    if (startsAt.getTime() === l.startsAt.getTime()) {
      if (fix) await tx.lessonInstance.updateMany({ where: { id: { in: ids } }, data: { movedFrom: null } });
      return null;
    }
    const rescheduled = lessons.filter((lesson) => !(fix && past && lesson.status === "CANCELLED"));
    if (await hasStudentOverlap(tx, teacher.id, rescheduled.map((lesson) => ({ ...lesson, startsAt })), ids)) return "sch.studentOverlap" as const;
    if (!past) {
      const deductedIds = lessons.filter((lesson) => lesson.deductedAt).map((lesson) => lesson.id);
      if (deductedIds.length && await tx.invoice.findFirst({
        where: { lessonIds: { hasSome: deductedIds }, status: { not: "CANCELLED" } },
      })) return "sch.correctionInvoice" as const;
      const returns = await correctionPackReturns(tx, lessons);
      if (!returns) return "sch.correctionPack" as const;
      await returnCorrectionPacks(tx, returns);
    }
    if (!fix || !past) {
      const invoices = await tx.invoice.findMany({
        where: { student: { teacherId: teacher.id }, lessonIds: { hasSome: ids }, status: { in: ["SENT", "PROOF_SENT"] } },
        include: { student: { select: { price: true } } },
      });
      for (const invoice of invoices) await detachOpenLessons(tx, invoice, ids, invoice.student.price ?? 0);
    }
    for (const lesson of lessons) {
      await tx.lessonInstance.update({
        where: { id: lesson.id },
        data: { startsAt, movedFrom: fix ? null : lesson.movedFrom ?? lesson.startsAt, seriesId: null, status: fix && past ? lesson.status : "PLANNED", ...(!past ? { deductedAt: null } : {}) },
      });
    }
    await invalidateLessonSessions(tx, ids);
    return null;
  })).catch((failure) => {
    if (failure instanceof ScheduleCorrectionConflict) return failure.label;
    throw failure;
  });
  if (moved) return { ok: false, error: t(moved) };
  await invalidatePracticeSchedule(teacher.id,l).catch(() => undefined);
  refresh(l.studentId);
  revalidatePath("/student", "layout");
  return { ok: true };
}

// Older deductions are attached to a lesson, but do not record a pack ID. Only return unambiguous uses.
async function correctionPackReturns(
  tx: Prisma.TransactionClient,
  lessons: { id: string; studentId: string | null; deductedAt: Date | null }[],
) {
  const returns = new Map<string, { count: number; left: number; total: number }>();
  for (const { id, studentId, deductedAt } of lessons) {
    if (!deductedAt) continue;
    if (!studentId) return null;
    const packs = await tx.pack.findMany({ where: { studentId, startsAt: { lte: deductedAt } } });
    // Payment may predate approval. The pack and its selected deductions share the approval time.
    const issued = packs.flatMap(p => p.invoiceId && p.startsAt.getTime() === deductedAt.getTime() ? [p.invoiceId] : []);
    const bills = await tx.invoice.findMany({
      where: { studentId, kind: "pack", status: "PAID", id: { in: issued } },
      select: { id: true, kind: true, period: true },
    });
    const sources = bills.filter(b => renewalTerms(b)?.included.some(l => l.id === id));
    const gifts = packs.filter(p => isGiftRenewal(p) && p.startsAt.getTime() === deductedAt.getTime());
    if (sources.length + gifts.length > 1) return null;
    const used = packs.filter(p => p.lessonsLeft < p.lessonsTotal &&
      (!sources.length || p.invoiceId === sources[0].id) && (!gifts.length || p.id === gifts[0].id));
    if (used.length !== 1) return null;
    const pack = used[0];
    const count = (returns.get(pack.id)?.count ?? 0) + 1;
    if (pack.lessonsLeft + count > pack.lessonsTotal) return null;
    returns.set(pack.id, { count, left: pack.lessonsLeft, total: pack.lessonsTotal });
  }
  return returns;
}

class ScheduleCorrectionConflict extends Error {
  constructor(readonly label: "sch.correctionInvoice" | "sch.correctionPack" = "sch.correctionInvoice") {
    super(label);
  }
}

async function returnCorrectionPacks(
  tx: Prisma.TransactionClient,
  returns: NonNullable<Awaited<ReturnType<typeof correctionPackReturns>>>,
) {
  for (const [id, pack] of returns) {
    const updated = await tx.pack.updateMany({
      where: { id, lessonsLeft: pack.left, lessonsTotal: pack.total },
      data: { lessonsLeft: { increment: pack.count } },
    });
    if (!updated.count) throw new ScheduleCorrectionConflict("sch.correctionPack");
  }
}

export async function deleteLesson(id: string, scope: "one" | "following" = "one"): Promise<Result> {
  const teacher = await me();
  const l = await db.lessonInstance.findUnique({ where: { id, teacherId: teacher.id } });
  if (!l) return { ok: true };
  const error = await withLessonLifecycleLock(teacher.id, l, () => inTeacherSchedule(teacher.id, async (tx) => {
    const current = await tx.lessonInstance.findUnique({ where: { id, teacherId: teacher.id } });
    if (!current) return null;
    const seriesId = scope === "following" ? current.seriesId : null;
    const targets = await tx.lessonInstance.findMany({ where: {
      teacherId: teacher.id,
      ...(seriesId ? { seriesId, startsAt: { gte: current.startsAt } } : current.slotId ? { slotId: current.slotId } : { id }),
    } });
    const ids = targets.map((lesson) => lesson.id);
    const invoices = await tx.invoice.findMany({ where: { lessonIds: { hasSome: ids }, status: { not: "CANCELLED" } } });
    if (invoices.some((invoice) => invoice.status !== "SENT" || invoice.proofAt)) return "sch.correctionInvoice";
    const returns = await correctionPackReturns(tx, targets);
    if (!returns) return "sch.correctionPack";

    const removed = new Set(ids);
    for (const invoice of invoices) {
      const remaining = await tx.lessonInstance.findMany({ where: {
        id: { in: invoice.lessonIds.filter((lessonId) => !removed.has(lessonId)) }, studentId: invoice.studentId,
      }, select: { id: true, price: true } });
      const amount = remaining.reduce((sum, lesson) => sum + (lesson.price ?? 0), 0);
      // A receipt can arrive while a teacher is reviewing the lesson. Recheck under the invoice write lock.
      const updated = await tx.invoice.updateMany({
        where: { id: invoice.id, status: "SENT", proofAt: null },
        data: { lessonIds: remaining.map((lesson) => lesson.id), ...(amount > 0 ? { amount } : { status: "CANCELLED" }) },
      });
      if (!updated.count) throw new ScheduleCorrectionConflict();
    }
    await returnCorrectionPacks(tx, returns);
    await tx.lessonInstance.deleteMany({ where: { id: { in: ids } } });
    if (seriesId) await tx.lessonInstance.updateMany({ where: { seriesId, teacherId: teacher.id }, data: { seriesId: null } });
    return null;
  })).catch((failure) => {
    if (failure instanceof ScheduleCorrectionConflict) return failure.label;
    throw failure;
  });
  if (error) return { ok: false, error: (await getT()).t(error) };
  refresh(l.studentId);
  return { ok: true };
}

export async function makeWeekly(id: string): Promise<Result> {
  const teacher = await me();
  const l = await ownLesson(id, teacher.id);
  const created = await inTeacherSchedule(teacher.id, async (tx) => {
    const current = await tx.lessonInstance.findUnique({ where: { id, teacherId: teacher.id } });
    if (!current || current.seriesId || current.isTrial) return true;
    const slot = current.slotId
      ? await tx.lessonInstance.findMany({ where: { slotId: current.slotId, teacherId: teacher.id } })
      : [current];
    const seriesId = randomUUID();
    const rows = Array.from({ length: SERIES_WEEKS - 1 }, (_, index) => {
      const slotId = current.slotId ? randomUUID() : null;
      const startsAt = new Date(current.startsAt.getTime() + (index + 1) * 7 * 864e5);
      return slot.map((lesson) => ({
        teacherId: teacher.id, studentId: lesson.studentId, groupId: lesson.groupId, slotId,
        durationMin: lesson.durationMin, price: lesson.price, seriesId, startsAt,
      }));
    }).flat();
    if (await hasStudentOverlap(tx, teacher.id, rows)) return false;
    await tx.lessonInstance.updateMany({ where: { id: { in: slot.map((lesson) => lesson.id) } }, data: { seriesId } });
    await tx.lessonInstance.createMany({ data: rows });
    return true;
  });
  if (!created) return { ok: false, error: (await getT()).t("sch.studentOverlap") };
  refresh(l.studentId);
  return { ok: true };
}

/** Перевести пробный урок на ученика (после приглашения). */
export async function attachTrialToStudent(lessonId: string, studentId: string): Promise<Result> {
  const teacher = await me();
  await ownStudent(studentId, teacher.id);
  const attached = await inTeacherSchedule(teacher.id, async (tx) => {
    const lesson = await tx.lessonInstance.findUniqueOrThrow({ where: { id: lessonId, teacherId: teacher.id } });
    if (lesson.status !== "CANCELLED" && await hasStudentOverlap(tx, teacher.id, [{ ...lesson, studentId }], [lessonId])) return false;
    await tx.lessonInstance.update({ where: { id: lessonId }, data: { studentId, trialName: null } });
    return true;
  });
  if (!attached) return { ok: false, error: (await getT()).t("sch.studentOverlap") };
  refresh(studentId);
  return { ok: true };
}

// ───────── Ученики ─────────

const clean = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "") || null;

export async function updateStudentProfile(id: string, f: Record<string, string>): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  await ownStudent(id, teacher.id);
  const name = clean(f.name, 80);
  if (!name) return { ok: false, error: t("auth.err.name") };
  const bday = f.birthday && /^\d{4}-\d{2}-\d{2}$/.test(f.birthday) ? new Date(f.birthday + "T12:00:00Z") : null;
  const started = f.startedAt && /^\d{4}-\d{2}-\d{2}$/.test(f.startedAt) ? new Date(f.startedAt + "T12:00:00Z") : null;
  await db.student.update({
    where: { id },
    data: {
      name, lastName: clean(f.lastName, 80), email: clean(f.email)?.toLowerCase() ?? null, telegram: tgNick(f.telegram ?? ""),
      timezone: clean(f.timezone, 60) ?? "Europe/Moscow", callLink: clean(f.callLink, 500), course: clean(f.course, 120),
      level: clean(f.level, 60), interests: clean(f.interests, 300), examGoal: clean(f.examGoal, 120), source: clean(f.source, 120),
      birthday: bday, startedAt: started,
    },
  });
  if (f.phone !== undefined) {
    if (!await patchStudentForm(id, { teacherId: teacher.id }, { phone: clean(f.phone, 40) })) return { ok: false, error: "not found" };
  }
  refresh(id);
  return { ok: true };
}

export async function savePrivateNote(id: string, text: string): Promise<Result> {
  const teacher = await me();
  await ownStudent(id, teacher.id);
  await db.student.update({ where: { id }, data: { privateNote: text.slice(0, 5000) || null } });
  return { ok: true };
}

const NOTE_KEYS = ["interests", "work", "motivation", "learning", "behavior", "works", "mistakes", "personal", "agreements"] as const;
/** Личные заметки по категориям: каждая — отдельное поле; пустое — убираем. */
export async function savePrivateNoteKey(id: string, key: string, text: string): Promise<Result> {
  const teacher = await me();
  const s = await ownStudent(id, teacher.id);
  if (!(NOTE_KEYS as readonly string[]).includes(key)) return { ok: false, error: "key" };
  const cur = { ...((s.privateNotes as Record<string, string>) ?? {}) };
  const v = text.slice(0, 3000);
  if (v.trim()) cur[key] = v; else delete cur[key];
  await db.student.update({ where: { id }, data: { privateNotes: cur } });
  return { ok: true };
}

export async function savePayment(
  id: string,
  p: { payType: PayType; billRule: string; remindEveryDays: number | null; price: number | null; packPrices: { n: number; price: number; main?: boolean }[]; payerOn: boolean; payerName: string; payerContact: string },
): Promise<Result> {
  const teacher = await me();
  if ((p.price != null && !validLessonPrice(p.price)) || p.packPrices.some(x => !Number.isInteger(x.price) || x.price < 0 || x.price >= 10_000_000))
    return { ok: false, error: (await getT()).t("prof.err.pack") };
  const price = p.price || null;
  const packPrices = (p.packPrices ?? []).filter((x) => Number.isInteger(x.n) && x.n >= 1 && x.n <= 60 && x.price > 0 && x.price < 10_000_000).map((x) => ({ n: x.n, price: Math.round(x.price), ...(x.main ? { main: true } : {}) }));
  const saved = await inTeacherSchedule(teacher.id, async (tx) => {
    const student = await tx.student.findFirstOrThrow({ where: { id, teacherId: teacher.id }, select: { id: true, teacherId: true, payType: true, price: true } });
    if (p.payType !== "PACK") {
      const open = await tx.invoice.findFirst({ where: { studentId: id, kind: "pack", status: { in: ["SENT", "PROOF_SENT"] } } });
      if (open && isRenewal(open)) return false;
    }
    if (p.payType === "PACK" || price !== student.price) await retainPostpaid(tx, student, p.payType === "PACK");
    if (price && price !== student.price) {
      const profile = await tx.teacherProfile.findUnique({ where: { userId: teacher.id }, select: { settings: true } });
      await tx.teacherProfile.update({ where: { userId: teacher.id }, data: { settings: { ...((profile?.settings as object) ?? {}), lastPrice: price } } });
      await tx.lessonInstance.updateMany({
        where: { ...nextPricedLessons({ studentId: id, teacherId: teacher.id, startsAt: new Date() }), status: "PLANNED" },
        data: { price },
      });
    }
    await tx.student.update({
      where: { id },
      data: {
        payType: p.payType === "PACK" ? "PACK" : "POSTPAID",
        billRule: clean(p.billRule, 40),
        remindEveryDays: [1, 3, 7].includes(p.remindEveryDays ?? 0) ? p.remindEveryDays : null,
        price, packPrices,
        payerName: p.payerOn ? clean(p.payerName, 120) : null,
        payerContact: p.payerOn ? clean(p.payerContact, 200) : null,
      },
    });
    return true;
  });
  if (!saved) return { ok: false, error: (await getT()).t("pay.cancelRenewalFirst") };
  revalidatePath("/student", "layout");
  refresh(id);
  return { ok: true };
}

export async function addPack(id: string, lessons: number, price: number, start?: string, operation?: string, previous?: string | null, gift = false): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  const day = start || isoDay(new Date(), teacher.timezone);
  const date = paymentDate(day, teacher.timezone);
  if (!Number.isInteger(lessons) || lessons < 1 || lessons > 100 || !Number.isInteger(price) || (gift === true ? price !== 0 : price <= 0) || price >= 10_000_000 ||
      date === null || !operation || !/^[a-f0-9-]{36}$/i.test(operation)) return { ok: false, error: t("prof.err.pack") };
  const invoiceId = "paid-" + createHash("sha256").update(JSON.stringify([teacher.id, id, operation])).digest("hex");
  const added = await inTeacherSchedule(teacher.id, async tx => {
    const owner = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Student" WHERE id = ${id} AND "teacherId" = ${teacher.id} FOR UPDATE`;
    if (!owner.length) return false;
    const giftId = giftRenewalPrefix + invoiceId;
    const free = await tx.pack.findUnique({ where: { id: giftId } });
    if (free) return gift === true && free.studentId === id && free.lessonsTotal === lessons;
    const existing = await tx.invoice.findUnique({ where: { id: invoiceId } });
    if (existing) return existing.status === "PAID" && existing.studentId === id && existing.packLessons === lessons &&
      existing.amount === price && !!existing.paidAt && isoDay(existing.paidAt, teacher.timezone) === day;
    const student = await tx.student.findFirst({ where: { id, teacherId: teacher.id, payType: "PACK", status: { not: "ARCHIVED" } },
      include: { packs: { orderBy: [{ startsAt: "desc" }, { id: "desc" }] } } });
    if (!student || (student.packs[0]?.id ?? null) !== previous ||
        (student.packs.length && student.packs.every(p => p.lessonsLeft <= 0))) return false;
    if (await tx.invoice.findFirst({ where: { studentId: id, kind: "pack", status: { in: ["SENT", "PROOF_SENT"] } } })) return false;
    const now = new Date();
    if (gift === true) {
      await tx.pack.create({ data: { id: giftId, studentId: id, lessonsTotal: lessons, lessonsLeft: lessons, price: 0, startsAt: now } });
      return true;
    }
    await tx.invoice.create({ data: {
      id: invoiceId, studentId: id, status: "PAID", kind: "pack", title: t("prof.pack") + " · " + lessons,
      packLessons: lessons, amount: price, paidAt: date ?? now, closedAt: now, proofKind: "teacher", lessonIds: [],
      payerName: student.payerName, payerContact: student.payerContact,
    } });
    await tx.pack.create({ data: { studentId: id, lessonsTotal: lessons, lessonsLeft: lessons, price, startsAt: now, invoiceId } });
    return true;
  });
  if (!added) return { ok: false, error: t("fin.renewalChanged") };
  refresh(id);
  return { ok: true };
}

/** Заморозить абонемент до даты (уроки до неё из этого абонемента не списываются); пусто — разморозить. */
export async function packFreeze(studentId: string, until: string | null): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  await ownStudent(studentId, teacher.id);
  const pack = await db.pack.findFirst({ where: { studentId }, orderBy: { startsAt: "desc" } });
  if (!pack) return { ok: false, error: t("prof.noPack") };
  const d = until ? parseWhen(until, "23:59", teacher.timezone) : null;
  if (until && !d) return { ok: false, error: t("sch.err.time") };
  await db.pack.update({ where: { id: pack.id }, data: { frozenUntil: d } });
  refresh(studentId);
  return { ok: true };
}

function packLessonDay(date: string, timezone: string) {
  const from = parseWhen(date, "00:00", timezone);
  if (!from || isoDay(from, timezone) !== date || date > isoDay(new Date(), timezone)) return null;
  const to = parseWhen(addDaysIso(date, 1), "00:00", timezone);
  return to ? { gte: from, lt: to } : null;
}

export async function packLessonsForDate(studentId: string, date: string) {
  const teacher = await me();
  await ownStudent(studentId, teacher.id);
  const startsAt = packLessonDay(date, teacher.timezone);
  if (!startsAt) return [];
  const lessons = await db.lessonInstance.findMany({
    where: { teacherId: teacher.id, studentId, startsAt, isTrial: false, payLaterAt: null, billedAt: null, status: { in: ["PLANNED", "DONE", "MISSED"] } },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    select: { id: true, startsAt: true, price: true, status: true },
  });
  return lessons.map(({ id, startsAt, price, status }) => ({ id, time: hhmm(startsAt, teacher.timezone), price, status }));
}

export async function packDeduct(studentId: string, packId: string, date: string, selection: { lessonId: string } | { start: string }): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  const student = await ownStudent(studentId, teacher.id);
  const startsAt = packLessonDay(date, teacher.timezone);
  const outsideAt = "start" in selection ? parseWhen(date, selection.start, teacher.timezone) : null;
  if (!startsAt || ("start" in selection && (!outsideAt || outsideAt > new Date()))) {
    return { ok: false, error: t("sch.err.time") };
  }
  const error = await inTeacherSchedule(teacher.id, async (tx) => {
    const pack = await tx.pack.findUnique({ where: { id: packId, studentId } });
    if (!pack) return "prof.noPack" as const;
    const deductionTime = new Date();
    if (pack.startsAt > deductionTime) return "prof.packDeductUnavailable" as const;

    if ("lessonId" in selection) {
      const lesson = await tx.lessonInstance.findFirst({
        where: { id: selection.lessonId, teacherId: teacher.id, studentId, startsAt, isTrial: false, status: { in: ["PLANNED", "DONE", "MISSED"] } },
      });
      if (!lesson || lesson.payLaterAt || lesson.billedAt || (lesson.status === "PLANNED" && lesson.startsAt > deductionTime)) {
        return "prof.packDeductUnavailable" as const;
      }
      const invoice = await tx.invoice.findFirst({
        where: { studentId, lessonIds: { has: lesson.id }, status: { not: "CANCELLED" } },
        select: { id: true },
      });
      if (invoice) return "sch.correctionInvoice" as const;
      if (lesson.deductedAt) {
        if (pack.lessonsLeft < pack.lessonsTotal) return "prof.packAlreadyDeducted" as const;
        // Legacy rows recorded the moment of deduction but did not identify the pack.
        // Debit only when no pack available at that moment has consumed a lesson.
        const possibleDebit = await tx.pack.findMany({
          where: { studentId, startsAt: { lte: lesson.deductedAt } },
          select: { lessonsLeft: true, lessonsTotal: true },
        });
        if (possibleDebit.some((row) => row.lessonsLeft < row.lessonsTotal)) {
          return "sch.correctionPack" as const;
        }
      }
      if (pack.lessonsLeft <= 0) return "prof.packEmpty" as const;
      await tx.lessonInstance.update({
        where: { id: lesson.id },
        data: { deductedAt: deductionTime, charged: true, ...(lesson.status === "PLANNED" ? { status: "DONE" } : {}) },
      });
    } else {
      if (!outsideAt) return "sch.err.time" as const;
      const fallback = { teacherId: teacher.id, studentId, startsAt: outsideAt, durationMin: 60, price: student.price ?? null };
      if (await hasStudentOverlap(tx, teacher.id, [fallback])) return "prof.packChooseScheduled" as const;
      if (pack.lessonsLeft <= 0) return "prof.packEmpty" as const;
      await tx.lessonInstance.create({ data: { ...fallback, deductedAt: deductionTime, status: "DONE" } });
    }
    await tx.pack.update({ where: { id: pack.id }, data: { lessonsLeft: { decrement: 1 } } });
    return null;
  });
  if (error) return { ok: false, error: t(error) };
  refresh(studentId);
  return { ok: true };
}

/** Вернуть урок в абонемент (списан по ошибке, например урок был до покупки абонемента): больше не списывается автоматически. */
export async function packReturn(lessonId: string): Promise<Result> {
  const teacher = await me();
  const error = await inTeacherSchedule(teacher.id, async (tx) => {
    const lesson = await tx.lessonInstance.findUnique({ where: { id: lessonId, teacherId: teacher.id } });
    if (!lesson?.deductedAt) return null;
    const invoice = await tx.invoice.findFirst({
      where: { lessonIds: { has: lesson.id }, status: { not: "CANCELLED" } },
    });
    if (invoice) return "sch.correctionInvoice" as const;
    const returns = await correctionPackReturns(tx, [lesson]);
    if (!returns) return "sch.correctionPack" as const;
    await returnCorrectionPacks(tx, returns);
    await tx.lessonInstance.update({ where: { id: lesson.id }, data: { deductedAt: null, charged: false } });
    return null;
  }).catch((failure) => {
    if (failure instanceof ScheduleCorrectionConflict) return failure.label;
    throw failure;
  });
  if (error) return { ok: false, error: (await getT()).t(error) };
  refresh();
  return { ok: true };
}

/** «Попросить подключить» Telegram-бот: ученику — сообщение в чате и напоминание в кабинете (раз в сутки, не чаще). */
export async function requestTgConnect(studentId: string): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  const s = await ownStudent(studentId, teacher.id);
  if (!s.userId) return { ok: false, error: t("prof.tgNoUser") };
  const day = new Date().toISOString().slice(0, 10);
  const n = await notify({ userId: s.userId, kind: "message", title: "Подключите Telegram-бот VibeOn: туда придут напоминания об уроках и оплатах и результаты тестов", action: "open", link: "/student/welcome", dedupe: `tgask:${s.id}:${day}` });
  if (n) await db.message.create({ data: { studentId: s.id, senderId: teacher.id, text: "Пожалуйста, подключите Telegram-бот VibeOn — туда будут приходить напоминания об уроках и оплатах, домашка и результаты ваших тестов. Нажмите «Подключить Telegram» прямо под этим сообщением — бот откроется в Telegram, останется нажать «Старт»." } });
  return { ok: true };
}

export async function archiveStudent(id: string, archive: boolean): Promise<Result> {
  const teacher = await me();
  await ownStudent(id, teacher.id);
  await inTeacherSchedule(teacher.id, async tx => {
    const student = await tx.student.findFirstOrThrow({ where: { id, teacherId: teacher.id } });
    if (archive && student.status !== "ARCHIVED") await retainPostpaid(tx, student, true);
    await tx.student.update({ where: { id, teacherId: teacher.id }, data: { status: archive ? "ARCHIVED" : "ACTIVE", archivedAt: archive ? new Date() : null } });
    if (archive) await tx.lessonInstance.deleteMany({ where: { studentId: id, teacherId: teacher.id, status: "PLANNED", startsAt: { gt: new Date() } } });
  });
  refresh(id);
  return { ok: true };
}

export async function deleteStudent(id: string): Promise<never> {
  const teacher = await me();
  const s = await ownStudent(id, teacher.id);
  await db.$transaction(async (tx) => {
    await tx.student.delete({ where: { id } });
    // Аккаунт ученика удаляется вместе с анкетой (персональные данные — по запросу о удалении).
    if (s.userId) await tx.user.delete({ where: { id: s.userId } });
  });
  redirect("/teacher/students");
}

/** Отметка «сделано» в «Что нового». */
/** Фидбэк ученику из анкеты (не привязан к уроку): в историю, ученику — уведомление, плательщику — в Telegram. */
export async function addFeedback(studentId: string, text: string): Promise<Result> {
  const teacher = await me();
  const st = await ownStudent(studentId, teacher.id);
  const body = text.trim().slice(0, 5000);
  if (!body) return { ok: false, error: "empty" };
  await db.feedback.create({ data: { studentId, text: body } });
  if (st.userId) await notify({ userId: st.userId, kind: "feedback", title: `${teacher.name}: ${body.slice(0, 120)}`, action: "open_profile", link: "/student/progress?tab=feedback" });
  await notifyPayer(studentId, `Отзыв преподавателя (${st.name}):\n${body.slice(0, 1500)}`);
  revalidatePath(`/teacher/students/${studentId}`);
  return { ok: true };
}

/** Удаление пустой карточки приглашения. Уроки и финансовые записи защищены. */
export async function deleteInvite(studentId: string): Promise<Result> {
  const { t } = await getT();
  const teacher = await requireUser("TEACHER");
  const result = await inTeacherSchedule(teacher.id, async (tx) => {
    const eligible = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Student" WHERE id = ${studentId} AND "teacherId" = ${teacher.id}
        AND "userId" IS NULL AND status = 'INVITED' FOR UPDATE
    `;
    if (!eligible.length) return "pay.err.notFound" as const;
    const deleted = await tx.student.deleteMany({ where: {
      id: studentId, lessons: { none: {} }, invoices: { none: {} }, packs: { none: {} },
    } });
    return deleted.count ? null : "inviteT.keepHistory" as const;
  });
  if (result) return { ok: false, error: t(result) };
  revalidatePath("/teacher/students");
  return { ok: true };
}

/** Свой шаблон сообщения (приглашение / ссылка для входа / плательщику). Пустой — вернуть стандартный. */
export async function saveMsgTemplate(kind: "invite" | "access" | "payer", tpl: string): Promise<Result> {
  const u = await requireUser("TEACHER");
  if (!["invite", "access", "payer"].includes(kind)) return { ok: false, error: "bad kind" };
  const prof = await db.teacherProfile.findUnique({ where: { userId: u.id }, select: { settings: true } });
  const st = ((prof?.settings as Record<string, unknown>) ?? {}) as { msgTpl?: Record<string, string> };
  const msgTpl = { ...(st.msgTpl ?? {}) };
  const v = tpl.trim().slice(0, 1500);
  if (v) msgTpl[kind] = v; else delete msgTpl[kind];
  await db.teacherProfile.update({ where: { userId: u.id }, data: { settings: { ...st, msgTpl } } });
  return { ok: true };
}

/** Скрыть блок «С чего начать» на главной (крестик). */
export async function hideFirstSteps(): Promise<Result> {
  const u = await requireUser("TEACHER");
  const prof = await db.teacherProfile.findUnique({ where: { userId: u.id }, select: { settings: true } });
  await db.teacherProfile.update({ where: { userId: u.id }, data: { settings: { ...((prof?.settings as object) ?? {}), firstStepsHidden: true } } });
  revalidatePath("/teacher");
  return { ok: true };
}

/** Открыли уведомление: прочитано; если действие — просто посмотреть (анкету, отзыв), оно и сделано. */
export async function openNotification(id: string): Promise<Result> {
  const user = await requireUser();
  const n = await db.notification.findUnique({ where: { id } });
  if (!n || n.userId !== user.id) return { ok: false, error: "not found" };
  const viewOnly = !(user.role === "STUDENT" && ["homework", "hw_due", "homework_reminder"].includes(n.kind)) && (!n.action || n.action === "open_profile" || n.action === "open");
  await db.notification.update({ where: { id }, data: { readAt: n.readAt ?? new Date(), ...(viewOnly && !n.doneAt ? { doneAt: new Date() } : {}) } });
  return { ok: true };
}

export async function setNotificationDone(id: string, done: boolean): Promise<Result> {
  const user = await requireUser();
  const n = await db.notification.findUnique({ where: { id } });
  if (!n || n.userId !== user.id) return { ok: false, error: "not found" };
  if (user.role === "STUDENT" && ["homework", "hw_due", "homework_reminder"].includes(n.kind)) return {ok:false, error:"homework"};
  await db.notification.update({ where: { id }, data: { doneAt: done ? new Date() : null, readAt: n.readAt ?? new Date() } });
  revalidatePath("/teacher");
  revalidatePath("/student");
  return { ok: true };
}

export async function markAllRead(): Promise<Result> {
  const user = await requireUser();
  await db.notification.updateMany({ where: { userId: user.id, readAt: null }, data: { readAt: new Date() } });
  revalidatePath("/teacher");
  revalidatePath("/student");
  return { ok: true };
}

/** Профиль учителя: имя, часовой пояс, ссылка на звонок по умолчанию. */
export async function updateTeacherProfile(f: { name: string; lastName: string; phone: string; timezone: string; callLink: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const { t } = await getT();
  const u = await requireUser("TEACHER");
  const name = f.name.trim().slice(0, 80);
  if (!name) return { ok: false, error: t("auth.err.name") };
  const link = f.callLink.trim().slice(0, 500);
  if (link && !/^https?:\/\//.test(link)) return { ok: false, error: t("tp.err.link") };
  await db.user.update({ where: { id: u.id }, data: { name, lastName: f.lastName.trim().slice(0, 80) || null, phone: f.phone.trim().slice(0, 40) || null, timezone: f.timezone || u.timezone } });
  await db.teacherProfile.update({ where: { userId: u.id }, data: { callLink: link || null } });
  revalidatePath("/teacher", "layout");
  return { ok: true };
}

/** Одно поле анкеты — правка прямо в карточке (сохраняется при уходе с поля). */
export async function setStudentField(id: string, key: string, value: string): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  await ownStudent(id, teacher.id);
  const v = value.trim();
  const day = (x: string) => (/^\d{4}-\d{2}-\d{2}$/.test(x) ? new Date(x + "T12:00:00Z") : null);
  let data: Record<string, unknown> | undefined;
  let form: Prisma.InputJsonObject | undefined;
  switch (key) {
    case "name": if (!v) return { ok: false, error: t("auth.err.name") }; data = { name: v.slice(0, 80) }; break;
    case "lastName": data = { lastName: v.slice(0, 80) || null }; break;
    case "email": if (v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return { ok: false, error: t("auth.err.email") }; data = { email: v.toLowerCase().slice(0, 200) || null }; break;
    case "telegram": data = { telegram: tgNick(v) }; break;
    case "callLink": if (v && !/^https?:\/\//.test(v)) return { ok: false, error: t("tp.err.link") }; data = { callLink: v.slice(0, 500) || null }; break;
    case "timezone": data = { timezone: v || "Europe/Moscow" }; break;
    case "level": data = { level: v.slice(0, 60) || null }; break;
    case "interests": data = { interests: v.slice(0, 300) || null }; break;
    case "examGoal": data = { examGoal: v.slice(0, 120) || null }; break;
    case "source": data = { source: v.slice(0, 120) || null }; break;
    case "birthday": data = { birthday: day(v) }; break;
    case "startedAt": data = { startedAt: day(v) }; break;
    case "course": {
      const c = v ? await db.course.findUnique({ where: { id: v } }) : null;
      if (c && c.teacherId !== teacher.id) return { ok: false, error: "not found" };
      data = { courseId: c?.id ?? null, course: c?.title ?? null };
      break;
    }
    case "phone": form = { phone: v.slice(0, 40) || null }; break;
    case "gender": data = { gender: v === "f" || v === "m" ? v : null }; break;
    case "vk": form = { vk: v.slice(0, 120) || null }; break;
    // другие соцсети — список ссылок (ВКонтакте, Instagram, что угодно); старое поле «ВКонтакте» переезжает сюда
    case "socials": {
      let list: unknown = [];
      try { list = JSON.parse(v || "[]"); } catch { return { ok: false, error: "field" }; }
      const xs = (Array.isArray(list) ? list : []).filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 160)).filter(Boolean).slice(0, 8);
      form = { socials: xs, vk: null };
      break;
    }
    default: return { ok: false, error: "field" };
  }
  if (form) {
    if (!await patchStudentForm(id, { teacherId: teacher.id }, form)) return { ok: false, error: "not found" };
  } else if (data) await db.student.update({ where: { id }, data });
  refresh(id);
  return { ok: true };
}

// ───────── Нерабочее время ─────────

export type TimeOffInput = { date: string; start: string; end: string; weekly: boolean; note?: string };

function scheduleRange(x: Pick<TimeOffInput, "date" | "start" | "end">, tz: string) {
  if (scheduleRangeMinutes(x.start, x.end) === null) return null;
  const startsAt = parseWhen(x.date, x.start, tz);
  const endsAt = parseWhen(x.date, x.end, tz);
  const endClock = x.end === "24:00" ? "00:00" : x.end;
  if (!startsAt || !endsAt || endsAt <= startsAt) return null;
  if (isoDay(startsAt, tz) !== x.date || hhmm(startsAt, tz) !== x.start || hhmm(endsAt, tz) !== endClock) return null;
  return { startsAt, endsAt };
}

/** Отметить время нерабочим (выходной, свои дела): в расписании его видно, уроки туда лучше не ставить. */
export async function createTimeOff(x: TimeOffInput): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  const r = scheduleRange(x, teacher.timezone);
  if (!r) return { ok: false, error: t("off.err") };
  await db.timeOff.create({ data: { teacherId: teacher.id, ...r, weekly: !!x.weekly, note: x.note?.trim().slice(0, 120) || null } });
  revalidatePath("/teacher/schedule");
  return { ok: true };
}

export async function updateTimeOff(id: string, x: TimeOffInput): Promise<Result> {
  const { t } = await getT();
  const teacher = await me();
  const cur = await db.timeOff.findUnique({ where: { id } });
  if (!cur || cur.teacherId !== teacher.id) return { ok: false, error: t("off.err") };
  const r = scheduleRange(x, teacher.timezone);
  if (!r) return { ok: false, error: t("off.err") };
  // у повторяющегося меняем время и день недели, а начало серии оставляем прежним, если новая дата позже
  await db.timeOff.update({ where: { id }, data: { ...r, weekly: !!x.weekly, note: x.note?.trim().slice(0, 120) || null } });
  revalidatePath("/teacher/schedule");
  return { ok: true };
}

export async function deleteTimeOff(id: string): Promise<Result> {
  const teacher = await me();
  await db.timeOff.deleteMany({ where: { id, teacherId: teacher.id } });
  revalidatePath("/teacher/schedule");
  return { ok: true };
}
