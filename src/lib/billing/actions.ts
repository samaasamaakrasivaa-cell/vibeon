"use server";
import { revalidatePath } from "next/cache";
import type { Invoice } from "@prisma/client";
import { db } from "../db";
import { paymentDate } from "./payment-date";
import { requireUser } from "../auth/session";
import { getT } from "../i18n/server";
import { acceptInvoice, acceptInvoiceInSchedule, createInvoice, createPackWithUsage, notifyInvoice, packOptions, undoAccept } from "./engine";
import { sendMessage } from "../student/actions";
import { completeNotes, notify, notifyPayer } from "../notify";
import { buildMessage } from "../invite";
import { shortCode } from "../auth/crypto";
import { tgEnabled, botUsername } from "../notify/telegram";
import { payable } from "./lesson-pay";
import { closeRenewalNotice, detachOpenLessons, paymentReportKey, resolvePaymentReport } from "./payment-state";
import { validInvoiceAmount, validLessonPrice, writeLessonPrices } from "./prices";
import { inTeacherSchedule } from "../teacher/schedule-conflicts";
import { paidPackState } from "./paid-pack";
import { renewalDraft } from "./pack-renewals";
import { isRenewal, renewalPeriod, type RenewalSelection } from "./renewal-details";
import { pluralForm } from "@/lib/i18n/dict";

const zan = (n: number) => `${n} ${pluralForm("ru", n, ["занятие", "занятия", "занятий"])}`;

export type R = { ok: true; auto?: boolean; deliveryWarning?: boolean } | { ok: false; error: string };
const refresh = () => { revalidatePath("/teacher", "layout"); revalidatePath("/student", "layout"); };

async function teacherInvoice(id: string) {
  const me = await requireUser("TEACHER");
  const inv = await db.invoice.findUnique({ where: { id }, include: { student: true } });
  if (!inv || inv.student.teacherId !== me.id) throw new Error("not found");
  return inv;
}
async function ownStudent(id: string) {
  const me = await requireUser("TEACHER");
  const s = await db.student.findUnique({ where: { id } });
  if (!s || s.teacherId !== me.id) throw new Error("not found");
  return s;
}
async function me() {
  const u = await requireUser("STUDENT");
  const s = await db.student.findUnique({ where: { userId: u.id } });
  if (!s) throw new Error("no student");
  return { u, s };
}

// ───────── Учитель ─────────

function carriesExpectedLessonBill(invoices: Invoice[], expected: string | null | undefined) {
  if (expected === undefined) return true;
  if (expected === null) return invoices.length === 0;
  return invoices.length === 1 && invoices[0].id === expected && invoices[0].status === "SENT";
}

/** «Оплачено» у проведённого урока — всегда, даже если счёт ещё не выставлен.
 *  Урок в неоплаченном счёте: счёт только за него — счёт оплачен; в счёте за несколько уроков — урок выходит из счёта
 *  (сумма счёта уменьшается) и оплачивается отдельно. Счёта нет — оплата записывается сразу (в финансах — «Получено»). */
export async function confirmLessonPaid(lessonId: string, amount?: number, expectedInvoiceId?: string | null): Promise<R> {
  const { t } = await getT();
  const u = await requireUser("TEACHER");
  const result = await inTeacherSchedule(u.id, async (tx) => {
    const l = await tx.lessonInstance.findUnique({ where: { id: lessonId }, include: { student: true } });
    if (!l || l.teacherId !== u.id || !l.student) return { ok: false as const, error: t("pay.err.notFound") };
    if (l.student.teacherId !== u.id || !payable(l) || (l.student.payType !== "POSTPAID" && (!l.payLaterAt || expectedInvoiceId !== null)) || l.deductedAt) return { ok: false as const, error: t("pay.err.notPayable") };
    const sum = amount ?? l.price ?? (l.payLaterAt ? 0 : l.student.price) ?? 0;
    if (!validInvoiceAmount(sum)) return { ok: false as const, error: t("pay.err.noPrice") };
    const invs = await tx.invoice.findMany({ where: { studentId: l.student.id, lessonIds: { has: l.id }, status: { not: "CANCELLED" } } });
    if (!carriesExpectedLessonBill(invs, expectedInvoiceId)) return { ok: false as const, error: t("pay.err.invoiceChanged") };
    if (invs.some((i) => i.status === "PAID")) return { ok: true as const }; // уже оплачен
    const open = invs[0];
    if (open && open.lessonIds.length === 1) {
      if (amount && amount > 0 && amount !== open.amount) await tx.invoice.update({ where: { id: open.id }, data: { amount: sum } });
      if (!(await acceptInvoiceInSchedule(tx, { ...open, amount: amount && amount > 0 ? sum : open.amount }, false)))
        return { ok: false as const, error: t("pay.err.invoiceChanged") };
    } else {
      if (open) await detachOpenLessons(tx, open, [l.id], l.student.price ?? 0);
      const when = l.startsAt.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: l.student.timezone });
      const now = new Date();
      await tx.invoice.create({ data: { studentId: l.student.id, amount: sum, kind: "lessons", title: `Урок ${when}`, lessonIds: [l.id], status: "PAID", paidAt: now, closedAt: now, proofKind: "teacher", payerName: l.student.payerName, payerContact: l.student.payerContact } });
      await tx.lessonInstance.update({ where: { id: l.id }, data: { billedAt: now, payLaterAt: null } });
    }
    if (l.price === null) await tx.lessonInstance.update({ where: { id: l.id }, data: { price: l.payLaterAt ? sum : l.student.price ?? sum } });
    return { ok: true as const };
  });
  if (!result.ok) return result;
  await checksDone(u.id);
  refresh();
  return { ok: true };
}

/** «Оплатит позже» у проведённого урока без счёта (постоплата за неделю/месяц): урок уходит из «Проведённые уроки без счёта»
 *  в список «Оплатит позже» — копится там, в «Ждём оплаты» остаётся. back — вернуть обратно. */
export async function payLater(lessonId: string, back = false, expectedInvoiceId?: string | null): Promise<R> {
  const { t } = await getT();
  const u = await requireUser("TEACHER");
  const error = await inTeacherSchedule(u.id, async (tx) => {
    const lesson = await tx.lessonInstance.findFirst({ where: { id: lessonId, teacherId: u.id }, include: { student: true } });
    if (!lesson?.student || lesson.student.teacherId !== u.id || (back && lesson.student.status === "ARCHIVED") || lesson.student.payType !== "POSTPAID" || lesson.deductedAt || !payable(lesson)) return "pay.err.notPayable" as const;
    if (back && lesson.payLaterAt && lesson.price === null) return "pay.err.noPrice" as const;
    const invoices = await tx.invoice.findMany({
      where: { studentId: lesson.student.id, status: { not: "CANCELLED" }, lessonIds: { has: lessonId } },
    });
    if (invoices.some(i => i.status === "PROOF_SENT") || !carriesExpectedLessonBill(invoices, expectedInvoiceId)) return "pay.err.invoiceChanged" as const;
    if (invoices.some((invoice) => invoice.status === "PAID")) return "pay.err.notPayable" as const;
    if (!back) {
      for (const invoice of invoices) await detachOpenLessons(tx, invoice, [lessonId], lesson.student.price ?? 0);
    }
    await tx.lessonInstance.update({ where: { id: lessonId }, data: {
      payLaterAt: back ? null : lesson.payLaterAt ?? new Date(),
      ...(!back && !lesson.payLaterAt && lesson.price === null ? { price: lesson.student.price } : {}),
    } });
    return null;
  });
  if (error) return { ok: false, error: t(error) };
  refresh();
  return { ok: true };
}

/** После ошибочной отметки урок возвращается в очередь без автоматического счёта. */
async function reopenPaidLesson(inv: Invoice, teacherId: string) {
  return inTeacherSchedule(teacherId, async (tx) => {
    const current = await tx.invoice.findFirst({
      where: { id: inv.id, status: "PAID", student: { teacherId } },
      include: { student: { select: { payType: true, status: true } } },
    });
    if (!current) return null;
    if (current.kind !== "lessons" || !current.lessonIds.length || current.autoAccepted || !current.closedAt || !current.paidAt ||
        current.paidAt.getTime() !== inv.paidAt?.getTime() || current.closedAt.getTime() !== inv.closedAt?.getTime())
      return "pay.err.invoiceChanged" as const;
    if (Date.now() - current.closedAt.getTime() >= 864e5) return "fin.undoExpired" as const;
    const where = { teacherId, studentId: current.studentId, id: { in: current.lessonIds }, deductedAt: null };
    if (await tx.lessonInstance.count({ where }) !== current.lessonIds.length ||
        await tx.invoice.findFirst({ where: { id: { not: inv.id }, studentId: current.studentId,
          status: { not: "CANCELLED" }, lessonIds: { hasSome: current.lessonIds } } })) return "pay.err.invoiceChanged" as const;
    await tx.invoice.update({ where: { id: current.id }, data: { status: "CANCELLED" } });
    const retained = current.student.payType !== "POSTPAID" || current.student.status === "ARCHIVED";
    await tx.lessonInstance.updateMany({ where, data: { billedAt: null, payLaterAt: retained ? new Date() : null, noBill: true } });
    await resolvePaymentReport(tx, current.id);
    return null;
  });
}

/** Быстрая отмена ошибочной отметки в недавних оплатах действует сутки. */
export async function undoPaid(invoiceId: string): Promise<R> {
  const { t } = await getT();
  const inv = await teacherInvoice(invoiceId);
  if (inv.status !== "PAID") return { ok: true };
  const error = inv.kind === "pack" || !inv.lessonIds.length
    ? await undoAccept(inv, inv.student.teacherId, "manual")
    : await reopenPaidLesson(inv, inv.student.teacherId);
  if (error) return { ok: false, error: t(error) };
  refresh();
  return { ok: true };
}

/** Отменить «Оплачено», отмеченное у урока (по ошибке): запись об оплате сохраняется как отменённая, урок снова не оплачен. */
export async function undoLessonPaid(lessonId: string, expectedId?: string): Promise<R> {
  const { t } = await getT();
  const u = await requireUser("TEACHER");
  const l = await db.lessonInstance.findUnique({ where: { id: lessonId } });
  if (!l || l.teacherId !== u.id || !l.studentId) return { ok: false, error: t("pay.err.notFound") };
  const inv = await db.invoice.findFirst({ where: { studentId: l.studentId, lessonIds: { has: l.id }, status: "PAID" } });
  if (!inv) return { ok: true };
  if (inv.proofKind !== "teacher" || inv.lessonIds.length !== 1 || (expectedId !== undefined && expectedId !== inv.id))
    return { ok: false, error: t("pay.err.invoiceChanged") };
  const error = await reopenPaidLesson(inv, u.id);
  if (error) return { ok: false, error: t(error) };
  refresh();
  return { ok: true };
}

/** «Отметить оплату» — учитель сам подтверждает оплату. */
/** Все чеки проверены — уведомления «Проверить скриншот» сделаны. */
async function checksDone(teacherId: string) {
  if (!(await db.invoice.count({ where: { student: { teacherId }, status: "PROOF_SENT" } })))
    await completeNotes(teacherId, { linkStarts: "/teacher/finance", kind: ["payment"] });
}

export async function markPaid(id: string): Promise<R> {
  const { t } = await getT();
  const inv = await teacherInvoice(id);
  if (inv.status === "PAID") return { ok: true };
  if (!(await acceptInvoice(inv, false))) return { ok: false, error: t("pay.err.invoiceChanged") };
  await checksDone(inv.student.teacherId);
  if (inv.kind === "pack" && inv.student.status !== "ARCHIVED" && inv.student.payType === "PACK") await notifyPayer(inv.studentId, `Оплата ${new Intl.NumberFormat("ru-RU").format(inv.amount)} ₽ за занятия английским (${inv.student.name}) получена. Спасибо!`);
  if (inv.kind === "pack" && inv.student.status !== "ARCHIVED" && inv.student.payType === "PACK" && inv.student.userId) await notify({ userId: inv.student.userId, kind: "paid", title: `Оплата получена: ${new Intl.NumberFormat("ru-RU").format(inv.amount)} ₽. Спасибо!`, link: "/student/payments?tab=bills" });
  refresh();
  return { ok: true };
}

/** Счёт для правки: сумма и уроки в нём (дата, цена). */
export async function invoiceDetails(id: string) {
  const inv = await teacherInvoice(id);
  const ls = inv.lessonIds.length ? await db.lessonInstance.findMany({ where: { id: { in: inv.lessonIds }, studentId: inv.studentId, teacherId: inv.student.teacherId }, select: { id: true, startsAt: true, price: true }, orderBy: { startsAt: "asc" } }) : [];
  return { amount: inv.amount, status: inv.status, title: inv.title, lessons: ls.map((l) => ({ id: l.id, at: l.startsAt.toISOString(), price: l.price ?? inv.student.price ?? 0 })) };
}

/** Preserve the received amount when editing lesson prices on a paid bill. */
export async function updateInvoice(id: string, input: { amount?: number; lessons?: { id: string; price: number }[] }): Promise<R> {
  const { t } = await getT();
  const teacher = await requireUser("TEACHER");
  const error = await inTeacherSchedule(teacher.id, async (tx) => {
    const invoice = await tx.invoice.findFirst({ where: { id, student: { teacherId: teacher.id } }, include: { student: true } });
    if (!invoice) return "pay.err.notFound" as const;
    if (invoice.status === "CANCELLED") return "pay.editCancelled" as const;
    if (isRenewal(invoice)) return "fin.renewalChanged" as const;
    if (input.lessons?.length) {
      const prices = new Map(input.lessons.map((lesson) => [lesson.id, lesson.price]));
      if (prices.size !== input.lessons.length ||
          input.lessons.some((lesson) => !invoice.lessonIds.includes(lesson.id) || !validLessonPrice(lesson.price))) return "sch.priceBad" as const;
      const lessons = await tx.lessonInstance.findMany({
        where: { studentId: invoice.studentId, id: { in: invoice.lessonIds } }, select: { id: true, price: true },
      });
      const amount = lessons.reduce((sum, lesson) => sum + (prices.get(lesson.id) ?? lesson.price ?? invoice.student.price ?? 0), 0);
      if (lessons.length !== new Set(invoice.lessonIds).size || !validInvoiceAmount(amount)) return "sch.priceBad" as const;
      if (!(await writeLessonPrices(tx, invoice.studentId, invoice.student.price ?? 0, prices))) return "sch.priceBad" as const;
    } else {
      const amount = input.amount ?? invoice.amount;
      if (invoice.status === "PAID" || invoice.lessonIds.length || !validInvoiceAmount(amount)) return "sch.priceBad" as const;
      await tx.invoice.update({ where: { id }, data: { amount } });
    }
    return null;
  });
  if (error) return { ok: false, error: t(error) };
  refresh();
  return { ok: true };
}

/** «ОК» у автоматически принятой оплаты — строка закрывается. */
export async function closeInvoice(id: string): Promise<R> {
  const { t } = await getT();
  const inv = await teacherInvoice(id);
  const updated = await inTeacherSchedule(inv.student.teacherId, (tx) => tx.invoice.updateMany({
    where: { id, status: "PAID", autoAccepted: true, closedAt: null }, data: { closedAt: new Date() },
  }));
  if (!updated.count) return { ok: false, error: t("pay.err.invoiceChanged") };
  await checksDone(inv.student.teacherId);
  refresh();
  return { ok: true };
}

/** «Отменить» — автоприём отменяется, счёт снова ждёт проверки. */
export async function undoAuto(id: string): Promise<R> {
  const { t } = await getT();
  const inv = await teacherInvoice(id);
  const error = await undoAccept(inv, inv.student.teacherId, "auto");
  if (error) return { ok: false, error: t(error) };
  refresh();
  return { ok: true };
}

/** Return to the unpaid state without recording a transfer. */
export async function rejectProof(id: string): Promise<R> {
  const inv = await teacherInvoice(id);
  await inTeacherSchedule(inv.student.teacherId, async (tx) => {
    const updated = await tx.invoice.updateMany({
      where: { id, status: "PROOF_SENT" }, data: { status: "SENT", autoAccepted: false },
    });
    if (updated.count) await resolvePaymentReport(tx, id);
  });
  await checksDone(inv.student.teacherId);
  refresh();
  return { ok: true };
}

export async function resendInvoice(id: string): Promise<R> {
  const inv = await teacherInvoice(id);
  if (inv.kind === "lessons" && inv.student.payType !== "POSTPAID") return { ok: false, error: (await getT()).t("pay.err.invoiceChanged") };
  const sent = await db.invoice.updateMany({ where: { id, status: "SENT", student: { status: { not: "ARCHIVED" }, teacherId: inv.student.teacherId, payType: inv.student.payType } }, data: { remindedAt: new Date(), remindCount: { increment: 1 } } });
  if (!sent.count) return { ok: false, error: (await getT()).t("pay.err.invoiceChanged") };
  await notifyInvoice(inv.student, { ...inv, remindCount: inv.remindCount + 1 }, true, isRenewal(inv));
  refresh();
  return { ok: true };
}

export async function cancelInvoice(id: string): Promise<R> {
  const inv = await teacherInvoice(id);
  const cancelled = await inTeacherSchedule(inv.student.teacherId, async (tx) => {
    const current = await tx.invoice.findFirst({ where: { id, student: { teacherId: inv.student.teacherId }, status: { in: ["SENT", "PROOF_SENT"] } },
      include: { student: { select: { payType: true, status: true } } } });
    if (!current) return false;
    if (current.kind === "pack" && await tx.pack.findUnique({ where: { invoiceId: id } })) return false;
    await tx.invoice.update({ where: { id }, data: { status: "CANCELLED" } });
    if (isRenewal(current)) await closeRenewalNotice(tx, id);
    if (current.lessonIds.length) {
      await tx.lessonInstance.updateMany({ where: { id: { in: current.lessonIds }, teacherId: inv.student.teacherId, studentId: current.studentId, deductedAt: null },
        data: { billedAt: null, ...(current.student.payType === "PACK" || current.student.status === "ARCHIVED" ? { payLaterAt: new Date() } : {}) } });
    }
    await resolvePaymentReport(tx, id);
    return true;
  });
  if (!cancelled) return { ok: false, error: (await getT()).t("pay.err.invoiceChanged") };
  await checksDone(inv.student.teacherId);
  refresh();
  return { ok: true };
}

/** Выставить счёт сейчас: постоплата — за все проведённые и ещё не оплаченные уроки. */
export async function billNow(studentId: string): Promise<R> {
  const { t } = await getT();
  const s = await ownStudent(studentId);
  if (s.payType !== "POSTPAID" || s.status === "ARCHIVED") return { ok: false, error: t("pay.err.notPayable") };
  const candidates = await db.lessonInstance.findMany({ where: { studentId, teacherId: s.teacherId, startsAt: { lte: new Date() },
       billedAt: null, payLaterAt: null, deductedAt: null, NOT: { isTrial: true, OR: [{ price: null }, { price: { lte: 0 } }] }, // платный пробный — в счёт; бесплатный — нет
       OR: [{ status: "DONE" }, { status: "MISSED", charged: true }] }, orderBy: { startsAt: "asc" } });
  const lessons = candidates.filter(l => (l.price ?? s.price ?? 0) > 0);
  if (!lessons.length) return { ok: false, error: candidates.some(l => (l.price ?? s.price) === null) ? t("pay.err.noPrice") : t("pay.err.nothingToBill") };
  const amount = lessons.reduce((a, l) => a + (l.price ?? s.price ?? 0), 0);
  const invoice = await createInvoice(s, { amount, kind: "lessons", lessonIds: lessons.map((l) => l.id), title: lessons.length === 1 ? "Урок" : `Уроки: ${lessons.length}` });
  if (!invoice) return { ok: false, error: t("pay.err.invoiceChanged") };
  refresh();
  return { ok: true };
}

/** Преподаватель выставляет счёт за выбранный абонемент. */
export async function requestPackPayment(studentId: string, lessons: number, amount: number, previous: string | null = null): Promise<R> {
  const { t } = await getT();
  const s = await ownStudent(studentId);
  if (!Number.isInteger(lessons) || lessons < 1 || lessons > 100 ||
      !Number.isInteger(amount) || amount < 1 || amount >= 10_000_000) {
    return { ok: false, error: t("prof.err.pack") };
  }
  const inv = await createInvoice(s, { amount, kind: "pack", title: `Абонемент, ${zan(lessons)}`, packLessons: lessons, previous });
  if (!inv) return { ok: false, error: t("pay.err.openPack") };
  refresh();
  return { ok: true };
}

export async function readRenewal(studentId: string, packId: string, replace?: string, correction = false) {
  const teacher = await requireUser("TEACHER");
  if (typeof studentId !== "string" || typeof packId !== "string" ||
      (replace !== undefined && typeof replace !== "string")) return null;
  return renewalDraft(db, teacher.id, studentId, packId, replace, correction === true);
}

// Past dates use local noon to avoid midnight DST transitions. Today's payment keeps the confirmation time.
export async function readPaidPack(id: string) {
  const teacher = await requireUser("TEACHER");
  if (typeof id !== "string" || !id) return null;
  return (await paidPackState(db, teacher.id, id))?.draft ?? null;
}

export async function adjustPaidPack(id: string, revision: string, total: number, day: string, amount?: number): Promise<R> {
  const teacher = await requireUser("TEACHER");
  const { t } = await getT();
  const invalid = { ok: false as const, error: t("pay.err.invoiceChanged") };
  if (typeof id !== "string" || !id || typeof revision !== "string" ||
      !Number.isInteger(total) || total < 1 || total > 100 || typeof day !== "string" ||
      (amount !== undefined && (!Number.isInteger(amount) || amount < 1 || amount >= 10_000_000))) return invalid;
  const saved = await inTeacherSchedule(teacher.id, async tx => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT s.id FROM "Student" s JOIN "Invoice" i ON i."studentId" = s.id
      WHERE i.id = ${id} AND s."teacherId" = ${teacher.id} FOR UPDATE OF s, i`;
    if (!locked.length) return false;
    const state = await paidPackState(tx, teacher.id, id);
    if (!state || state.draft.revision !== revision) return false;
    const { draft, pack, period, paidAt } = state;
    const nextAmount = amount ?? draft.amount;
    const resize = total !== draft.total;
    const money = nextAmount !== draft.amount;
    const left = total - (draft.total - draft.left);
    if (left < 0 || ((resize || money) && draft.locked)) return false;
    if (!resize && !money && day === draft.day) return true;
    const now = new Date();
    const date = day === draft.day ? paidAt : paymentDate(day, draft.timezone);
    if (date === null) return false;
    const received = date ?? now;
    const nextPeriod = period.append({
      at: now.toISOString(),
      before: { total: draft.total, left: draft.left, paidAt: paidAt.toISOString(), amount: draft.amount },
      after: { total, left, paidAt: received.toISOString(), amount: nextAmount },
    });
    if (resize || money) {
      const updated = await tx.pack.updateMany({
        where: { id: pack.id, studentId: pack.studentId, invoiceId: id, lessonsTotal: draft.total, lessonsLeft: draft.left, price: draft.amount },
        data: { ...(resize ? { lessonsTotal: total, lessonsLeft: left } : {}), ...(money ? { price: nextAmount } : {}) },
      });
      if (updated.count !== 1) return false;
    }
    // A failed invoice write must roll back the pack resize as well.
    await tx.invoice.update({
      where: { id, studentId: pack.studentId, status: "PAID", kind: "pack", paidAt, packLessons: draft.total, amount: draft.amount },
      data: { paidAt: received, period: nextPeriod,
        ...(resize ? { packLessons: total, title: `Абонемент, ${zan(total)}` } : {}),
        ...(money ? { amount: nextAmount } : {}) },
    });
    return true;
  });
  if (!saved) return invalid;
  refresh();
  return { ok: true };
}

export async function renewFinishedPack(
  studentId: string, packId: string, lessons: number, amount: number, mode: "invoice" | "paid" | "gift" | "correct",
  selection: RenewalSelection,
): Promise<R> {
  const { t } = await getT();
  const teacher = await requireUser("TEACHER");
  const invalid = { ok: false as const, error: t("fin.renewalChanged") };
  const correction = mode === "correct";
  const paid = mode === "paid" || correction;
  if (typeof studentId !== "string" || typeof packId !== "string" || (mode !== "invoice" && !paid && mode !== "gift") ||
      !Number.isInteger(lessons) || lessons < 1 || lessons > 100 || (mode === "gift" ? amount !== 0 : !validInvoiceAmount(amount)) ||
      !Array.isArray(selection?.selected) || selection.selected.length > lessons ||
      new Set(selection.selected).size !== selection.selected.length ||
      typeof selection.message !== "string" || selection.message.length > 600 ||
      (selection.replace !== undefined && ((mode !== "invoice" && !correction) || typeof selection.replace !== "string" || !selection.replace)) ||
      (selection.paymentDay !== undefined && (!paid || typeof selection.paymentDay !== "string")) ||
      (correction && (!selection.replace || !selection.paymentDay))) return invalid;
  const result = await inTeacherSchedule(teacher.id, async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Student" WHERE id = ${studentId} AND "teacherId" = ${teacher.id} FOR UPDATE`;
    if (!locked.length) return null;
    const draft = await renewalDraft(tx, teacher.id, studentId, packId, selection.replace, correction);
    if (!draft || draft.revision !== selection.revision) return null;
    const receivedAt = selection.paymentDay === undefined ? undefined : paymentDate(selection.paymentDay, draft.teacherTimezone);
    if (receivedAt === null) return null;
    const ids = new Set(selection.selected);
    const included = draft.choices.filter(l => ids.has(l.id));
    if (included.length !== ids.size) return null;
    const excluded = draft.choices.filter(l => !ids.has(l.id));
    if (mode === "gift") {
      await createPackWithUsage(tx, {
        studentId, amount, lessons, selected: selection.selected, excluded: excluded.map(l => l.id), now: new Date(),
      });
      return { invoice: null };
    }
    const period = renewalPeriod({
      correctedFrom: correction ? selection.replace : undefined,
      options: draft.options, previousId: packId, previous: draft.previous, completed: draft.completed, included,
      excluded, message: mode === "invoice" ? selection.message.trim() : "",
    });
    const student = await tx.student.findUniqueOrThrow({ where: { id: studentId, teacherId: teacher.id } });
    if (selection.replace) {
      if (await tx.pack.findUnique({ where: { invoiceId: selection.replace } })) return null;
      const closed = await tx.invoice.updateMany({
        where: { id: selection.replace, studentId, kind: "pack", paidAt: null, amount: draft.amount,
          status: correction ? { in: ["SENT", "PROOF_SENT"] } : "SENT" },
        data: { status: "CANCELLED" },
      });
      if (!closed.count) return null;
      if (correction) await resolvePaymentReport(tx, selection.replace);
      await closeRenewalNotice(tx, selection.replace);
    }
    const invoice = await tx.invoice.create({ data: {
      studentId, kind: "pack", title: `Абонемент, ${zan(lessons)}`, packLessons: lessons, amount, period,
      payerName: student.payerName, payerContact: student.payerContact,
      proofKind: paid ? "teacher" : null,
    } });
    if (paid && !(await acceptInvoiceInSchedule(tx, invoice, false, receivedAt))) throw new Error("Unable to record pack payment");
    return { student, invoice, language: draft.language, left: lessons - included.length };
  });
  if (!result) return invalid;
  if (correction && result.invoice) {
    // Money is committed. A failed delivery must not invite the teacher to record it again.
    const sum = amount.toLocaleString("ru-RU") + " ₽";
    const title = result.language === "ru"
      ? `Получено ${sum}. Абонемент обновлён. Осталось ${result.left} из ${lessons}.`
      : `Payment received · ${sum}. Pack updated. ${result.left} of ${lessons} lessons left.`;
    const sent = await Promise.allSettled([
      checksDone(teacher.id),
      result.student.userId ? notify({
        userId: result.student.userId, kind: "paid", title, link: "/student/payments",
        dedupe: `pack-confirmed:${result.invoice.id}`,
      }) : undefined,
      notifyPayer(studentId, `Оплата ${sum} за занятия английским (${result.student.name}) получена. Спасибо!`),
    ]);
    refresh();
    return { ok: true, deliveryWarning: sent.some(r => r.status === "rejected" || r.value === null) };
  }
  if (mode === "invoice" && result.invoice) await notifyInvoice(result.student, result.invoice, false, true);
  refresh();
  return { ok: true };
}

export async function manualInvoice(studentId: string, amount: number, title: string): Promise<R> {
  const { t } = await getT();
  const s = await ownStudent(studentId);
  if (!(amount > 0 && amount < 10_000_000)) return { ok: false, error: t("prof.err.pack") };
  await createInvoice(s, { amount, kind: "manual", title: title.trim().slice(0, 200) || "Оплата занятий" });
  refresh();
  return { ok: true };
}

/** Реквизиты для оплаты — их ученик видит в счёте. */
export async function savePayDetails(text: string): Promise<R> {
  const u = await requireUser("TEACHER");
  const prof = await db.teacherProfile.findUnique({ where: { userId: u.id } });
  await db.teacherProfile.update({ where: { userId: u.id }, data: { settings: { ...((prof?.settings as object) ?? {}), payDetails: text.slice(0, 1000) } } });
  refresh();
  return { ok: true };
}

// ───────── Ученик ─────────

/** A student's declaration opens a teacher task and never records a transfer. */
export async function reportLessonPayment(id: string): Promise<R> {
  const { t } = await getT();
  const { s, u } = await me();
  const reported = await inTeacherSchedule(s.teacherId, async (tx) => {
    const invoice = await tx.invoice.findFirst({
      where: { id, studentId: s.id, student: { userId: u.id, teacherId: s.teacherId, status: "ACTIVE", payType: s.payType } },
      select: { status: true, lessonIds: true, kind: true, period: true },
    });
    if (!invoice) return false;
    const renewal = isRenewal(invoice) && s.payType === "PACK";
    if (!renewal && (s.status !== "ACTIVE" || invoice.kind !== "lessons" || !invoice.lessonIds.length)) return false;
    if (invoice.status === "PROOF_SENT") return true;
    if (invoice.status !== "SENT") return false;
    const lessonCount = renewal ? 0 : await tx.lessonInstance.count({ where: {
      id: { in: invoice.lessonIds }, teacherId: s.teacherId, studentId: s.id, deductedAt: null,
      // Older manual bills sometimes retained the deferred flag on an already billed lesson.
      AND: { OR: [{ payLaterAt: null }, { billedAt: { not: null } }] },
      OR: [{ status: "DONE" }, { status: "MISSED", charged: true }],
    } });
    if (lessonCount !== invoice.lessonIds.length) return false;
    await tx.invoice.update({ where: { id }, data: { status: "PROOF_SENT", proofKind: "declared", proofAt: new Date() } });
    const lang = (await tx.user.findUniqueOrThrow({ where: { id: s.teacherId }, select: { lang: true } })).lang;
    const name = [s.name, s.lastName].filter(Boolean).join(" ");
    const title = renewal
      ? (lang === "EN" ? `${name} reported a pack payment. Please confirm.` : `${name} сообщает об оплате абонемента. Проверьте и подтвердите.`)
      : lang === "EN" ? `${name} marked a lesson as paid. Please verify and confirm.`
      : `${name} сообщает об оплате занятия. Проверьте и подтвердите.`;
    const dedupe = paymentReportKey(id);
    const link = `/teacher/finance?tab=check&c=toCheck&hl=${id}#inv-${id}`;
    await tx.notification.upsert({
      where: { dedupe }, create: { userId: s.teacherId, kind: "payment", title, action: "review", link, dedupe },
      update: { title, readAt: null, doneAt: null, createdAt: new Date() },
    });
    return true;
  });
  if (!reported) return { ok: false, error: t("pay.err.invoiceChanged") };
  refresh();
  return { ok: true };
}

/** Ученик сообщает преподавателю, какой абонемент хочет. */
export async function requestPackFromTeacher(n: number): Promise<R> {
  const { t } = await getT();
  const { s } = await me();
  if (!packOptions(s).some((o) => o.n === n)) return { ok: false, error: t("pay.err.noPrices") };
  if (await db.invoice.count({ where: { studentId: s.id, kind: "pack", status: { in: ["SENT", "PROOF_SENT"] } } })) return { ok: false, error: t("pay.err.openPack") };
  const sent = await sendMessage(s.id, t("pay.packRequestMessage", { n }));
  refresh();
  return sent;
}

/** «Заморозить» и «Мне нужен чек» — готовые сообщения преподавателю. */
export async function payMessage(text: string): Promise<R> {
  const { s } = await me();
  const r = await sendMessage(s.id, text);
  refresh();
  return r;
}

/** Ссылка для плательщика: открывает бота VibeOn в Telegram, «Старт» — и ему приходят уроки, отзывы, счета. */
export async function payerLinkAction(studentId: string): Promise<{ ok: boolean; link?: string; msg?: string; error?: string }> {
  const { lang } = await getT();
  const u = await requireUser("TEACHER");
  const s = await db.student.findFirst({ where: { id: studentId, teacherId: u.id } });
  if (!s?.payerName) return { ok: false, error: "no payer" };
  if (!tgEnabled()) return { ok: false, error: "bot off" };
  const token = s.payerTgToken ?? shortCode(12);
  if (!s.payerTgToken) await db.student.update({ where: { id: s.id }, data: { payerTgToken: token } });
  const link = `https://t.me/${await botUsername()}?start=p_${token}`;
  const name = (s.payerName.split(/\s[—–-]\s/).pop() ?? s.payerName).trim();
  return { ok: true, link, msg: await buildMessage(u.id, "payer", lang, { name, teacher: [u.name, u.lastName].filter(Boolean).join(" "), link, child: s.name }) };
}
