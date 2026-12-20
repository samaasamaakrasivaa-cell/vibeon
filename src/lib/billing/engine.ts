import { weeklyMoments } from "../teacher/moment-digest";
import "server-only";
import { backfillTelegram } from "../notify/bot";
import type { Invoice, Prisma, Student } from "@prisma/client";
import { db } from "../db";
import { mailInvoice } from "../mail";
import { env } from "../env";
import { publish } from "../live/bus";
import { weeklyReports } from "../roadmap/jobs";
import { notify, notifyPayer } from "../notify";
import { packEndsAt } from "../teacher/pack";
import { randomUUID } from "node:crypto";
import { giftRenewalPrefix, isGiftRenewal, pendingPackLesson, renewalCandidates } from "./pack-history";
import { isRenewal, payerEmail, renewalTerms, coverageEntry } from "./renewal-details";
import { closeRenewalNotice, invoiceReminderPrefix, packRenewalInvoicePrefix, resolvePaymentReport } from "./payment-state";
import { inTeacherSchedule } from "../teacher/schedule-conflicts";
import { translate } from "@/lib/i18n/dict";

// ───────── Цены ─────────

export type PackOption = { n: number; price: number; main?: boolean };

/** Варианты абонементов ученика: из анкеты, иначе — цена урока × количество. */
export function packOptions(s: Pick<Student, "packPrices" | "price">): PackOption[] {
  const list = ((s.packPrices as PackOption[]) ?? []).filter((x) => x.n > 0 && x.price > 0);
  if (list.length) return list.sort((a, b) => a.n - b.n);
  return s.price ? [4, 8, 12].map((n) => ({ n, price: s.price! * n })) : [];
}

// ───────── Цена уроков ─────────

/** Цена из анкеты (или цена группы) — во все ещё не оплаченные уроки ученика: будущие, проведённые без счёта и в счетах,
 *  которые ещё ждут оплаты; суммы таких счетов пересчитываются. Уроки из абонемента — тоже (деньги за них — в абонементе). Оплаченные по счёту уроки не меняются. */
export async function repriceLessons(studentId: string) {
  const s = await db.student.findUnique({ where: { id: studentId } });
  if (!s) return;
  const open = await db.invoice.findMany({ where: { studentId, kind: "lessons", status: "SENT" } });
  const openIds = open.flatMap((i) => i.lessonIds);
  const lessons = await db.lessonInstance.findMany({
    // урок из абонемента: деньги — за абонемент, цена урока лишь показывает, сколько он стоит, — тоже по анкете
    where: { studentId, isTrial: false, payLaterAt: null, status: { not: "CANCELLED" }, OR: [{ billedAt: null }, { id: { in: openIds } }] },
    select: { id: true, price: true, groupId: true, group: { select: { price: true } } },
  });
  const byPrice = new Map<number, string[]>();
  for (const l of lessons) {
    const target = (l.groupId ? l.group?.price : null) ?? s.price; // групповое занятие — по цене группы, если она задана
    if (target == null || l.price === target) continue;
    byPrice.set(target, [...(byPrice.get(target) ?? []), l.id]);
  }
  for (const [price, ids] of byPrice) await db.lessonInstance.updateMany({ where: { id: { in: ids } }, data: { price } });
  for (const inv of open) {
    if (!inv.lessonIds.length) continue;
    const ls = await db.lessonInstance.findMany({ where: { id: { in: inv.lessonIds } }, select: { price: true } });
    const amount = ls.reduce((a, l) => a + (l.price ?? s.price ?? 0), 0);
    if (amount > 0 && amount !== inv.amount) await db.invoice.update({ where: { id: inv.id }, data: { amount } });
  }
}

// ───────── Счета ─────────

const RULE_DELAY_MIN: Record<string, number> = { after_5: 5, after_15: 15, after_30: 30, after_60: 60, next_day: 24 * 60 };

export async function createInvoice(s: Student, data: { amount: number; kind: "lessons" | "pack" | "manual"; title: string; period?: string; lessonIds?: string[]; packLessons?: number; previous?: string | null; automatic?: boolean }) {
  const invoice = {
    studentId: s.id, amount: Math.round(data.amount), kind: data.kind, title: data.title, period: data.period ?? null,
    lessonIds: data.lessonIds ?? [], packLessons: data.packLessons ?? null, payerName: s.payerName, payerContact: s.payerContact,
  };
  const inv = await inTeacherSchedule(s.teacherId, async (tx) => {
    if (data.kind === "pack") {
      const student = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Student" WHERE id = ${s.id} AND "teacherId" = ${s.teacherId} AND "payType" = 'PACK' AND status <> 'ARCHIVED' FOR UPDATE`;
      const packs = await tx.pack.findMany({ where: { studentId: s.id }, orderBy: [{ startsAt: "desc" }, { id: "desc" }], select: { id: true, lessonsLeft: true } });
      if ((packs[0]?.id ?? null) !== (data.previous ?? null)) return null;
      if (packs.length && packs.every(pack => pack.lessonsLeft <= 0)) return null;
      if (!student.length || await tx.invoice.findFirst({
        where: { studentId: s.id, kind: "pack", status: { in: ["SENT", "PROOF_SENT"] } }, select: { id: true },
      })) return null;
    }
    if (invoice.lessonIds.length) {
      const lessons = await tx.lessonInstance.findMany({ where: {
        id: { in: invoice.lessonIds }, studentId: s.id, teacherId: s.teacherId, billedAt: null, deductedAt: null, payLaterAt: null,
        student: { teacherId: s.teacherId, payType: "POSTPAID", price: s.price, status: data.automatic ? "ACTIVE" : { not: "ARCHIVED" } },
        ...(data.automatic ? { noBill: false } : {}),
        OR: [{ status: "DONE" }, { status: "MISSED", charged: true }],
      }, select: { id: true, price: true } });
      if (await tx.invoice.findFirst({ where: { studentId: s.id, status: { not: "CANCELLED" }, lessonIds: { hasSome: invoice.lessonIds } } })) return null;
      if (lessons.length !== invoice.lessonIds.length || lessons.some(l => (l.price ?? s.price ?? 0) <= 0) || lessons.reduce((sum, lesson) => sum + (lesson.price ?? s.price ?? 0), 0) !== invoice.amount) return null;
      if (s.price) await tx.lessonInstance.updateMany({
        where: { id: { in: invoice.lessonIds }, studentId: s.id, price: null }, data: { price: s.price },
      });
      await tx.lessonInstance.updateMany({ where: { id: { in: invoice.lessonIds } }, data: { billedAt: new Date() } });
    }
    return tx.invoice.create({ data: invoice });
  });
  if (!inv) return null;
  await notifyInvoice(s, inv, data.kind === "lessons" && s.payType === "POSTPAID");
  return inv;
}

/** Уведомление о счёте ученику (и плательщику, если счёт выставляется другому лицу и указана почта). */
export async function notifyInvoice(s: Student, inv: Invoice, reminder: boolean, packRenewal = false) {
  const rub = new Intl.NumberFormat("ru-RU").format(inv.amount) + " ₽";
  if (inv.kind === "lessons" && s.payType === "POSTPAID") {
    if (s.userId) {
      const language = (await db.user.findUnique({ where: { id: s.userId }, select: { lang: true } }))?.lang === "EN" ? "en" : "ru";
      await notify({
        userId: s.userId, kind: "invoice",
        title: translate(language, "pay.lessonReminder", { amount: rub }),
        action: "decide", link: `/student/payments?tab=bills#inv-${inv.id}`,
        dedupe: `${invoiceReminderPrefix}${inv.id}:${inv.remindCount}:${inv.amount}`,
      });
    }
    publish(`student:${s.id}`, "invoice", { id: inv.id });
    return;
  }
  if (packRenewal && s.userId) {
    const language = (await db.user.findUnique({ where: { id: s.userId }, select: { lang: true } }))?.lang === "EN" ? "en" : "ru";
    await notify({
      userId: s.userId, kind: "invoice", title: translate(language, "pay.packRenewalInvoice", { amount: rub }),
      action: "decide", link: `/student/payments?tab=bills#inv-${inv.id}`,
      dedupe: `${packRenewalInvoicePrefix}${inv.id}:${inv.amount}` + (reminder ? `:${inv.remindCount}` : ""),
    });
  } else if (s.userId)
    await notify({ userId: s.userId, kind: "invoice", title: `${reminder ? `Напоминание: счёт на ${rub} ждёт оплаты` : `Новый счёт на оплату: ${rub}`}${inv.kind === "lessons" && inv.title ? ` — ${inv.title}` : ""}`, action: "decide", link: "/student/payments?tab=bills" });
  if (payerEmail(s.payerContact))
    await mailInvoice(s.payerContact, s.payerName ?? "", `${s.name} ${s.lastName ?? ""}`.trim(), inv.title ?? "", rub, `${env.appUrl}/login`, reminder);
  if (s.payerChatId) {
    const prof = await db.teacherProfile.findUnique({ where: { userId: s.teacherId }, select: { settings: true } });
    const details = (prof?.settings as { payDetails?: string } | null)?.payDetails;
    await notifyPayer(s.id, `${reminder ? "Напоминание: ждёт оплаты счёт" : "Новый счёт"} за занятия английским (${s.name}): ${rub}${inv.title ? ` — ${inv.title}` : ""}.${details ? `\nРеквизиты: ${details}` : ""}`);
  }
  publish(`student:${s.id}`, "invoice", { id: inv.id });
}

/** Принять оплату: счёт оплачен; для абонемента — новый абонемент. */
export async function acceptInvoice(inv: Invoice, auto: boolean) {
  const student = await db.student.findUniqueOrThrow({ where: { id: inv.studentId }, select: { teacherId: true } });
  return inTeacherSchedule(student.teacherId, (tx) => acceptInvoiceInSchedule(tx, inv, auto));
}

export async function acceptInvoiceInSchedule(tx: Prisma.TransactionClient, inv: Invoice, auto: boolean, receivedAt?: Date) {
  const current = await tx.invoice.findFirst({
    where: { id: inv.id, studentId: inv.studentId, amount: inv.amount, status: { in: ["SENT", "PROOF_SENT"] } },
    include: { student: { select: { teacherId: true, payType: true } } },
  });
  if (!current) return false;
  if (current.kind === "pack" && await tx.pack.findUnique({ where: { invoiceId: current.id } })) return false;
  const terms = renewalTerms(current);
  const now = new Date();
  let selected: string[] = [];
  if (isRenewal(current)) {
    if (!terms || !current.packLessons || terms.included.length > current.packLessons || current.student.payType !== "PACK") return false;
    const packs = await tx.pack.findMany({ where: { studentId: current.studentId }, orderBy: [{ startsAt: "desc" }, { id: "desc" }] });
    if (packs[0]?.id !== terms.previousId || packs.some(p => p.lessonsLeft > 0)) return false;
    const choices = await renewalCandidates(tx, current.studentId, current.student.teacherId, packs[0]);
    const available = new Map(choices.map(l => [l.id, coverageEntry(l)]));
    if (terms.included.some(l => available.get(l.id)?.at !== l.at || available.get(l.id)?.missed !== l.missed)) return false;
    selected = terms.included.map(l => l.id);
  } else if (current.kind === "pack" && current.packLessons) {
    // Older invoices did not record a selection.
    const owed = await tx.lessonInstance.findMany({
      where: { studentId: current.studentId, ...pendingPackLesson, startsAt: { lte: now } },
      orderBy: { startsAt: "asc" }, take: current.packLessons, select: { id: true },
    });
    selected = owed.map(l => l.id);
  }
  const changed = await tx.invoice.updateMany({
    where: { id: current.id, amount: current.amount, status: current.status },
    data: { status: "PAID", paidAt: receivedAt ?? now, autoAccepted: auto, closedAt: auto ? null : now },
  });
  if (!changed.count) return false;
  await resolvePaymentReport(tx, current.id);
  if (terms) await closeRenewalNotice(tx, current.id);
  if (current.kind === "pack" && current.packLessons) {
    await createPackWithUsage(tx, {
      studentId: current.studentId, lessons: current.packLessons, amount: current.amount, invoiceId: current.id,
      selected, excluded: terms?.excluded.map(l => l.id) ?? [], now,
    });
  }
  return true;
}

export async function createPackWithUsage(tx: Prisma.TransactionClient, input: {
  studentId: string; lessons: number; amount: number; invoiceId?: string;
  selected: string[]; excluded: string[]; now: Date;
}) {
  const { studentId, lessons, amount, invoiceId, selected, excluded, now } = input;
  await tx.pack.create({ data: {
    id: invoiceId ? undefined : giftRenewalPrefix + randomUUID(),
    studentId, lessonsTotal: lessons, startsAt: now, lessonsLeft: lessons - selected.length, price: amount, invoiceId,
  } });
  if (selected.length) {
    const updated = await tx.lessonInstance.updateMany({
      where: { id: { in: selected }, studentId, ...pendingPackLesson }, data: { deductedAt: now },
    });
    if (updated.count !== selected.length) throw new Error("Pack selection changed");
  }
  if (excluded.length) {
    // Manual-only lessons stay available for a teacher correction. Preserve attendance and price.
    await tx.lessonInstance.updateMany({
      where: { studentId, id: { in: excluded }, ...pendingPackLesson }, data: { noBill: true },
    });
  }
}

/** Отменяет подтверждение в актуальной записи и возвращает состояние счёта. */
export async function undoAccept(inv: Invoice, teacherId: string, mode: "manual" | "auto") {
  return inTeacherSchedule(teacherId, async (tx) => {
    const current = await tx.invoice.findFirst({
      where: { id: inv.id, student: { teacherId }, status: "PAID", paidAt: inv.paidAt },
    });
    if (!current || (mode === "auto" ? !current.autoAccepted || current.closedAt : current.autoAccepted || !current.closedAt))
      return "pay.err.invoiceChanged" as const;
    if (mode === "manual" && (!current.paidAt || Date.now() - current.paidAt.getTime() >= 864e5))
      return "fin.undoExpired" as const;
    if (current.kind === "pack") return "fin.renewalUsageUnknown" as const;
    await tx.invoice.update({
      where: { id: current.id },
      data: { status: current.proofAt ? "PROOF_SENT" : "SENT", paidAt: null, autoAccepted: false, closedAt: null },
    });
    return null;
  });
}

// ───────── Плановые задачи (раз в минуту) ─────────

/** Списание уроков из абонемента: проведённые и оплачиваемые пропуски. */
export async function deductPacks() {
  const cutoff = new Date();
  let after: Prisma.LessonInstanceWhereInput = {};
  while (true) {
    const lessons = await db.lessonInstance.findMany({
      where: {
        ...pendingPackLesson, ...after, startsAt: { lte: cutoff },
        student: { payType: "PACK", status: { not: "ARCHIVED" }, packs: { some: { lessonsLeft: { gt: 0 } } } },
      },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      take: 500,
      select: { id: true, startsAt: true, studentId: true, student: { select: { teacherId: true } } },
    });
    for (const l of lessons) {
      if (!l.student || !l.studentId) continue;
      const studentId = l.studentId;
      await inTeacherSchedule(l.student.teacherId, async (tx) => {
        const lesson = await tx.lessonInstance.findFirst({ where: {
          id: l.id, studentId, ...pendingPackLesson, startsAt: { lte: new Date() }, student: { payType: "PACK", status: { not: "ARCHIVED" } },
        } });
        if (!lesson) return;
        const pack = await tx.pack.findFirst({ where: {
          studentId, lessonsLeft: { gt: 0 }, OR: [{ frozenUntil: null }, { frozenUntil: { lt: lesson.startsAt } }],
        }, orderBy: { startsAt: "asc" } });
        if (!pack || (isGiftRenewal(pack) && lesson.startsAt <= pack.startsAt)) return;
        if (await tx.invoice.findFirst({ where: { studentId, status: { not: "CANCELLED" }, lessonIds: { has: lesson.id } } })) return;
        if (pack.invoiceId) {
          const bill = await tx.invoice.findUnique({ where: { id: pack.invoiceId }, select: { kind: true, period: true, createdAt: true } });
          if (bill && isRenewal(bill) && lesson.startsAt <= bill.createdAt) return;
        }
        await tx.pack.update({ where: { id: pack.id }, data: { lessonsLeft: { decrement: 1 } } });
        await tx.lessonInstance.update({ where: { id: lesson.id }, data: { deductedAt: new Date() } });
      });
    }
    if (lessons.length < 500) break;
    const last = lessons[lessons.length - 1];
    after = { OR: [{ startsAt: { gt: last.startsAt } }, { startsAt: last.startsAt, id: { gt: last.id } }] };
  }
}

/** Напомнить преподавателю о последних занятиях абонемента. */
async function remindPackRenewal() {
  const students = await db.student.findMany({ where: { payType: "PACK", status: "ACTIVE", OR: [{ billRule: { in: ["pack_left_1", "pack_left_2", "pack_end"] } }, { billRule: null }, { billRule: "" }] }, include: { packs: { orderBy: { startsAt: "desc" } } } });
  for (const s of students) {
    const left = s.packs.reduce((total, pack) => total + Math.max(0, pack.lessonsLeft), 0);
    const rule = s.billRule || "pack_left_1";
    const threshold = rule === "pack_end" ? 0 : rule === "pack_left_2" ? 2 : 1;
    const latest = s.packs[0];
    if (!latest || left > threshold || (left === 0 && threshold !== 0)) continue;

    const dedupe = `pack-renewal:${latest.id}`;
    if (await db.notification.findUnique({ where: { dedupe }, select: { id: true } })) continue;
    const teacher = await db.user.findUniqueOrThrow({ where: { id: s.teacherId }, select: { lang: true, timezone: true } });
    const lang = teacher.lang === "EN" ? "en" : "ru";
    const name = [s.name, s.lastName].filter(Boolean).join(" ");
    const available = s.packs.filter((pack) => pack.lessonsLeft > 0);
    const end = available.length === 1 ? await packEndsAt(s.id, left, available[0].frozenUntil) : null;
    const date = end?.toLocaleDateString(lang === "en" ? "en-GB" : "ru-RU", { weekday: "long", day: "numeric", month: "long", timeZone: teacher.timezone });
    const reminder = left === 0 ? "bill.packReminderEnd" : left === 1 ? "bill.packReminderOne" : "bill.packReminderTwo";
    const title = translate(lang, reminder, { name }) +
      (date ? ` ${translate(lang, "bill.packReminderDate", { date })}` : "");
    await notify({ userId: s.teacherId, kind: "pack_renewal", title, link: `/teacher/students/${s.id}`, dedupe });
  }
}

/** Постоплата: счёт после урока (через 5/15/30/60 мин или на следующий день) или раз в 4 недели. */
export async function billPostpaid(now: Date) {
  // правило не сохранено — действует то, что показано в анкете по умолчанию: счёт через 15 минут после урока
  // (для таких учеников — только уроки последней недели, чтобы не выставить разом старые)
  const students = await db.student.findMany({ where: { payType: "POSTPAID", status: "ACTIVE", OR: [{ billRule: { in: [...Object.keys(RULE_DELAY_MIN), "every_4_weeks"] } }, { billRule: null }, { billRule: "" }] } });
  for (const s of students) {
    const rule = s.billRule || "after_15";
    let unbilled = await db.lessonInstance.findMany({
      // «Оплатит позже» и уроки с отменённой оплатой учитель ведёт сам — счёт за них не выставляем
      where: { studentId: s.id, billedAt: null, noBill: false, payLaterAt: null, deductedAt: null, NOT: { isTrial: true, OR: [{ price: null }, { price: { lte: 0 } }] }, // платный пробный — в счёт; бесплатный — нет
       OR: [{ status: "DONE" }, { status: "MISSED", charged: true }] },
      orderBy: { startsAt: "asc" },
      include: { group: { select: { title: true } } },
    });
    if (!s.billRule) unbilled = unbilled.filter((l) => l.startsAt.getTime() > now.getTime() - 7 * 864e5);
    if (!unbilled.length) continue;
    let due = unbilled;
    if (rule === "every_4_weeks") {
      const first = await db.lessonInstance.findFirst({ where: { studentId: s.id, isTrial: false, OR: [{ status: "DONE" }, { status: "MISSED", charged: true }] }, orderBy: { startsAt: "asc" } });
      if (!first) continue;
      const periods = Math.floor((now.getTime() - first.startsAt.getTime()) / (28 * 864e5));
      if (periods < 1) continue;
      const boundary = new Date(first.startsAt.getTime() + periods * 28 * 864e5);
      due = unbilled.filter((l) => l.startsAt < boundary);
    } else {
      const delay = RULE_DELAY_MIN[rule] * 60000;
      due = unbilled.filter((l) => (l.finishedAt?.getTime() ?? l.startsAt.getTime() + l.durationMin * 60000) + delay <= now.getTime());
    }
    due = due.filter(l => (l.price ?? s.price ?? 0) > 0);
    if (!due.length) continue;
    const sets = rule === "every_4_weeks" ? [due] : due.map((lesson) => [lesson]);
    const fmt = (d: Date) => d.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: s.timezone });
    for (const lessons of sets) {
      const amount = lessons.reduce((sum, lesson) => sum + (lesson.price ?? s.price ?? 0), 0);
      if (amount <= 0) continue;
      const first = lessons[0];
      await createInvoice(s, {
        amount, kind: "lessons", automatic: true, lessonIds: lessons.map((lesson) => lesson.id),
        title: lessons.length === 1 ? (first.group ? `Групповое занятие «${first.group.title}», ${fmt(first.startsAt)}` : `Урок ${fmt(first.startsAt)}`) : `Уроки: ${lessons.length}`,
        period: lessons.length > 1 ? `${fmt(first.startsAt)} – ${fmt(lessons[lessons.length - 1].startsAt)}` : undefined,
      });
    }
  }
}

/** Напоминания о неоплаченных счетах раз в 1 / 3 / 7 дней (из анкеты). */
async function remind(now: Date) {
  const open = await db.invoice.findMany({
    where: { status: "SENT", student: { status: "ACTIVE" }, NOT: { kind: "pack", student: { packs: { some: { lessonsLeft: { gt: 0 } } } } } },
    include: { student: true },
  });
  for (const inv of open) {
    const every = inv.student.remindEveryDays;
    if (!every || isRenewal(inv) || (inv.kind === "lessons" && inv.student.payType !== "POSTPAID")) continue;
    const since = (inv.remindedAt ?? inv.createdAt).getTime();
    if (now.getTime() - since < every * 864e5) continue;
    const invoice = await db.invoice.updateMany({
      where: { id: inv.id, status: "SENT", remindedAt: inv.remindedAt, student: { status: "ACTIVE", payType: inv.student.payType } },
      data: { remindedAt: now, remindCount: { increment: 1 } },
    });
    if (invoice.count) await notifyInvoice(inv.student, { ...inv, remindCount: inv.remindCount + 1 }, true);
  }
}

let running = false;
export async function runBilling(now = new Date()) {
  if (running) return;
  running = true;
  try {
    // прошедшие запланированные уроки — проведены (то же, что при открытии расписания, но для всех учителей)
    await db.$executeRaw`UPDATE "LessonInstance" SET status = 'DONE' WHERE status = 'PLANNED' AND "startsAt" + ("durationMin" * interval '1 minute') < (now() at time zone 'UTC')`;
    await deductPacks();
    await remindPackRenewal();
    await billPostpaid(now);
    await remind(now);
    await weeklyReports(now);
    await weeklyMoments(now).catch((e) => console.error("[moments]", e)); // воскресенье 22:00 — события учеников на неделю
    await backfillTelegram().catch((e) => console.error("[tg-username]", e));
  } catch (e) {
    console.error("[billing]", e);
  } finally {
    running = false;
  }
}
