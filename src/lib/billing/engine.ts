import { weeklyMoments } from "../teacher/moment-digest";
import "server-only";
import { backfillTelegram } from "../notify/bot";
import type { Invoice, Prisma, Student } from "@prisma/client";
import { db } from "../db";
import { mailInvoice } from "../mail";
import { env } from "../env";
import { publish } from "../live/bus";
import { readStored } from "../storage";
import { ocr } from "../ai/gateway";
import { weeklyReports } from "../roadmap/jobs";
import { notify, notifyPayer } from "../notify";
import { packEndsAt } from "../teacher/pack";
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

/** Суммы в тексте ученика: «перевела 3 000 ₽», «3000р», «3.000». */
export function amountsIn(text: string): number[] {
  return [...text.matchAll(/(\d{1,3}(?:[  .,]\d{3})+|\d{3,7})(?:[.,]\d{1,2})?\s*(?:₽|р\.?|руб|rub)?/gi)]
    .map((m) => Number(m[1].replace(/[  .,]/g, "")))
    .filter((n) => n >= 100);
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
    where: { studentId, isTrial: false, status: { not: "CANCELLED" }, OR: [{ billedAt: null }, { id: { in: openIds } }] },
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

export async function createInvoice(s: Student, data: { amount: number; kind: "lessons" | "pack" | "manual"; title: string; period?: string; lessonIds?: string[]; packLessons?: number }) {
  const invoice = {
    studentId: s.id, amount: Math.round(data.amount), kind: data.kind, title: data.title, period: data.period ?? null,
    lessonIds: data.lessonIds ?? [], packLessons: data.packLessons ?? null, payerName: s.payerName, payerContact: s.payerContact,
  };
  const inv = await inTeacherSchedule(s.teacherId, async (tx) => {
    if (data.kind === "pack") {
      const student = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Student" WHERE id = ${s.id} AND "teacherId" = ${s.teacherId} FOR UPDATE`;
      if (!student.length || await tx.invoice.findFirst({
        where: { studentId: s.id, kind: "pack", status: { in: ["SENT", "PROOF_SENT"] } }, select: { id: true },
      })) return null;
    }
    if (invoice.lessonIds.length) {
      const lessons = await tx.lessonInstance.findMany({ where: {
        id: { in: invoice.lessonIds }, studentId: s.id, billedAt: null,
        OR: [{ status: "DONE" }, { status: "MISSED", charged: true }],
      }, select: { id: true, price: true } });
      if (lessons.length !== invoice.lessonIds.length || lessons.reduce((sum, lesson) => sum + (lesson.price ?? s.price ?? 0), 0) !== invoice.amount) return null;
      await tx.lessonInstance.updateMany({ where: { id: { in: invoice.lessonIds } }, data: { billedAt: new Date() } });
    }
    return tx.invoice.create({ data: invoice });
  });
  if (!inv) return null;
  await notifyInvoice(s, inv, false);
  return inv;
}

/** Уведомление о счёте ученику (и плательщику, если счёт выставляется другому лицу и указана почта). */
export async function notifyInvoice(s: Student, inv: Invoice, reminder: boolean) {
  const rub = new Intl.NumberFormat("ru-RU").format(inv.amount) + " ₽";
  if (s.userId)
    await notify({ userId: s.userId, kind: "invoice", title: `${reminder ? `Напоминание: счёт на ${rub} ждёт оплаты` : `Новый счёт на оплату: ${rub}`}${inv.kind === "lessons" && inv.title ? ` — ${inv.title}` : ""}`, action: "decide", link: "/student/payments?tab=bills" });
  if (s.payerContact && /@.+\./.test(s.payerContact) && !s.payerContact.startsWith("@"))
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

export async function acceptInvoiceInSchedule(tx: Prisma.TransactionClient, inv: Invoice, auto: boolean) {
  const changed = await tx.invoice.updateMany({
    where: { id: inv.id, amount: inv.amount, status: { in: ["SENT", "PROOF_SENT"] } },
    data: { status: "PAID", paidAt: new Date(), autoAccepted: auto, closedAt: auto ? null : new Date() },
  });
  if (!changed.count) return false;
  if (inv.kind === "pack" && inv.packLessons && !(await tx.pack.findUnique({ where: { invoiceId: inv.id } }))) {
    await tx.pack.create({ data: { studentId: inv.studentId, lessonsTotal: inv.packLessons, lessonsLeft: inv.packLessons, price: inv.amount, invoiceId: inv.id } });
    // уроки, проведённые «в долг» после окончания прошлого абонемента, списываются из нового
    // урок, который учитель «вернул» в абонемент (charged = false), повторно не списывается
    const owed = await tx.lessonInstance.findMany({ where: { studentId: inv.studentId, deductedAt: null, isTrial: false, charged: true, status: { in: ["DONE", "MISSED"] } }, orderBy: { startsAt: "asc" }, take: inv.packLessons });
    if (owed.length) {
      const p = await tx.pack.findUnique({ where: { invoiceId: inv.id } });
      await tx.pack.update({ where: { id: p!.id }, data: { lessonsLeft: { decrement: owed.length } } });
      await tx.lessonInstance.updateMany({ where: { id: { in: owed.map((l) => l.id) } }, data: { deductedAt: new Date() } });
    }
  }
  return true;
}

/** Отменить приём оплаты (кнопка «Отменить» у автоприёма): счёт снова ждёт проверки. */
export async function undoAccept(inv: Invoice) {
  await db.$transaction(async (tx) => {
    const p = await tx.pack.findUnique({ where: { invoiceId: inv.id } });
    if (p && p.lessonsLeft === p.lessonsTotal) await tx.pack.delete({ where: { id: p.id } });
    await tx.invoice.update({ where: { id: inv.id }, data: { status: inv.proofAt ? "PROOF_SENT" : "SENT", paidAt: null, autoAccepted: false, closedAt: null } });
  });
}

/** Ученик прислал подтверждение. Текст или скриншот (сумму читает ИИ-распознавание): совпала сумма — автоприём, иначе — на проверку учителю. */
export async function submitProof(inv: Invoice, proof: { text?: string; file?: string }) {
  const text = proof.text?.trim().slice(0, 1000) || null;
  let read: { source: string; amounts: number[]; matches: boolean; text?: string; failed?: boolean };
  if (text) { const found = amountsIn(text); read = { source: "text", amounts: found, matches: found.includes(inv.amount) }; }
  else {
    read = { source: "screenshot", amounts: [], matches: false };
    try {
      const key = proof.file!.replace(/^\/api\/files\//, "");
      const file = await readStored(key);
      const st = await db.student.findUnique({ where: { id: inv.studentId }, select: { teacherId: true, userId: true } });
      if (file && st) {
        const mime = key.endsWith(".png") ? "image/png" : key.endsWith(".pdf") ? "application/pdf" : "image/jpeg";
        const seen = await ocr(file.buf, mime, { userId: st.userId ?? "", teacherId: st.teacherId });
        const found = amountsIn(seen);
        read = { source: "screenshot", amounts: found, matches: found.includes(inv.amount), text: seen.slice(0, 400) };
      }
    } catch { read.failed = true; }
  }
  let matches = read.matches;
  const updated = await db.invoice.updateMany({
    where: { id: inv.id, amount: inv.amount, status: { in: ["SENT", "PROOF_SENT"] } },
    data: { status: "PROOF_SENT", proofKind: proof.file ? "screenshot" : "text", proofFile: proof.file ?? null, proofText: text, proofAt: new Date(), aiRead: read },
  });
  if (!updated.count) return null;
  const fresh = await db.invoice.findUniqueOrThrow({ where: { id: inv.id }, include: { student: true } });
  if (matches) matches = await acceptInvoice(fresh, true);
  await notify({
      userId: fresh.student.teacherId, kind: "payment",
      title: `${fresh.student.name} ${matches ? "оплатил(а)" : "прислал(а) подтверждение оплаты"}: ${new Intl.NumberFormat("ru-RU").format(inv.amount)} ₽`,
      action: matches ? "review" : "check_screenshot", link: "/teacher/finance?tab=check",
    });
  return matches;
}

// ───────── Плановые задачи (раз в минуту) ─────────

/** Списание уроков из абонемента: проведённые и оплачиваемые пропуски. */
async function deductPacks() {
  const lessons = await db.lessonInstance.findMany({
    where: { deductedAt: null, isTrial: false, student: { payType: "PACK" }, charged: true, status: { in: ["DONE", "MISSED"] } },
    orderBy: { startsAt: "asc" },
    take: 500,
    include: { student: { select: { teacherId: true } } },
  });
  for (const l of lessons) {
    if (!l.student || !l.studentId) continue;
    const studentId = l.studentId;
    await inTeacherSchedule(l.student.teacherId, async (tx) => {
      const lesson = await tx.lessonInstance.findFirst({ where: {
        id: l.id, studentId, deductedAt: null, isTrial: false, charged: true,
        student: { payType: "PACK" }, status: { in: ["DONE", "MISSED"] },
      } });
      if (!lesson) return;
      const pack = await tx.pack.findFirst({ where: {
        studentId, lessonsLeft: { gt: 0 }, OR: [{ frozenUntil: null }, { frozenUntil: { lt: lesson.startsAt } }],
      }, orderBy: { startsAt: "asc" } });
      if (!pack) return;
      await tx.pack.update({ where: { id: pack.id }, data: { lessonsLeft: { decrement: 1 } } });
      await tx.lessonInstance.update({ where: { id: lesson.id }, data: { deductedAt: new Date() } });
    });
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
async function billPostpaid(now: Date) {
  // правило не сохранено — действует то, что показано в анкете по умолчанию: счёт через 15 минут после урока
  // (для таких учеников — только уроки последней недели, чтобы не выставить разом старые)
  const students = await db.student.findMany({ where: { payType: "POSTPAID", status: "ACTIVE", OR: [{ billRule: { in: [...Object.keys(RULE_DELAY_MIN), "every_4_weeks"] } }, { billRule: null }, { billRule: "" }] } });
  for (const s of students) {
    const rule = s.billRule || "after_15";
    let unbilled = await db.lessonInstance.findMany({
      // «Оплатит позже» и уроки с отменённой оплатой учитель ведёт сам — счёт за них не выставляем
      where: { studentId: s.id, billedAt: null, noBill: false, payLaterAt: null, NOT: { isTrial: true, OR: [{ price: null }, { price: { lte: 0 } }] }, // платный пробный — в счёт; бесплатный — нет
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
      due = unbilled.filter((l) => l.startsAt.getTime() + l.durationMin * 60000 + delay <= now.getTime());
    }
    if (!due.length) continue;
    const amount = due.reduce((a, l) => a + (l.price ?? s.price ?? 0), 0);
    if (amount <= 0) continue;
    const fmt = (d: Date) => d.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: s.timezone });
    await createInvoice(s, {
      amount, kind: "lessons", lessonIds: due.map((l) => l.id),
      title: due.length === 1 ? (due[0].group ? `Групповое занятие «${due[0].group.title}», ${fmt(due[0].startsAt)}` : `Урок ${fmt(due[0].startsAt)}`) : `Уроки: ${due.length}`,
      period: due.length > 1 ? `${fmt(due[0].startsAt)} – ${fmt(due[due.length - 1].startsAt)}` : undefined,
    });
  }
}

/** Напоминания о неоплаченных счетах раз в 1 / 3 / 7 дней (из анкеты). */
async function remind(now: Date) {
  const open = await db.invoice.findMany({
    where: { status: "SENT", NOT: { kind: "pack", student: { packs: { some: { lessonsLeft: { gt: 0 } } } } } },
    include: { student: true },
  });
  for (const inv of open) {
    const every = inv.student.remindEveryDays;
    if (!every) continue;
    const since = (inv.remindedAt ?? inv.createdAt).getTime();
    if (now.getTime() - since < every * 864e5) continue;
    await db.invoice.update({ where: { id: inv.id }, data: { remindedAt: now, remindCount: { increment: 1 } } });
    await notifyInvoice(inv.student, inv, true);
  }
}

let running = false;
/** Разово для каждого учителя: неоплаченные уроки и счета получают цену из анкеты (раньше менялись только будущие уроки). */
async function repriceOnce() {
  const profs = await db.teacherProfile.findMany({ select: { userId: true, settings: true } });
  for (const p of profs) {
    const st = (p.settings ?? {}) as Record<string, unknown>;
    if (st.repricedV2) continue; // V2: и уроки, списанные из абонемента
    const students = await db.student.findMany({ where: { teacherId: p.userId, status: { in: ["ACTIVE", "INVITED"] } }, select: { id: true } });
    for (const s of students) await repriceLessons(s.id);
    await db.teacherProfile.update({ where: { userId: p.userId }, data: { settings: { ...st, repricedV1: true, repricedV2: true } } });
  }
}

export async function runBilling(now = new Date()) {
  if (running) return;
  running = true;
  try {
    // прошедшие запланированные уроки — проведены (то же, что при открытии расписания, но для всех учителей)
    await db.$executeRaw`UPDATE "LessonInstance" SET status = 'DONE' WHERE status = 'PLANNED' AND "startsAt" + ("durationMin" * interval '1 minute') < (now() at time zone 'UTC')`;
    await repriceOnce();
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
