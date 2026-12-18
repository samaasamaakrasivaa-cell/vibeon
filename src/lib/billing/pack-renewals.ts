import "server-only";
import { isoDay } from "../time";
import { createHash } from "node:crypto";
import { packHistory, renewalCandidates } from "./pack-history";
import { coverageEntry, payerEmail, renewalTerms, type RenewalDraft } from "./renewal-details";
import type { Pack, Prisma } from "@prisma/client";

import { financeStudentScope } from "./students";

export async function packRenewalOffers(db: Prisma.TransactionClient, teacherId: string, studentId?: string) {
  const students = await db.student.findMany({
    where: {
      id: studentId, ...financeStudentScope(teacherId), payType: "PACK",
      packs: { some: {}, none: { lessonsLeft: { gt: 0 } } },
      invoices: { none: { kind: "pack", status: { in: ["SENT", "PROOF_SENT"] } } },
    },
    select: {
      id: true, name: true, lastName: true, avatar: true,
      packs: { orderBy: [{ startsAt: "desc" }, { id: "desc" }], take: 1, select: { id: true, lessonsTotal: true, price: true } },
    },
    orderBy: { name: "asc" },
  });
  return students.flatMap(({ packs: [last], ...student }) => {
    if (!last) return [];
    const option = { n: last.lessonsTotal, price: last.price };
    const valid = Number.isInteger(option.n) && option.n >= 1 && option.n <= 100 &&
      Number.isInteger(option.price) && option.price > 0 && option.price < 10_000_000;
    return [{ student, packId: last.id, lessons: option.n, amount: option.price, valid }];
  });
}

function packSummary(pack: Pick<Pack, "lessonsTotal" | "startsAt">, paidAt?: Date | null) {
  return { total: pack.lessonsTotal, since: (paidAt ?? pack.startsAt).toISOString(), purchased: !!paidAt };
}

// Supplement the approved dates without changing the saved invoice format.
export async function previousPackSummary(tx: Prisma.TransactionClient, studentId: string, previousId: string) {
  const pack = await tx.pack.findFirst({
    where: { id: previousId, studentId },
    select: { lessonsTotal: true, startsAt: true, invoiceId: true },
  });
  if (!pack) return null;
  const payment = pack.invoiceId && await tx.invoice.findFirst({
    where: { id: pack.invoiceId, studentId, kind: "pack", status: "PAID" }, select: { paidAt: true },
  });
  return packSummary(pack, payment ? payment.paidAt : null);
}

export async function renewalDraft(
  tx: Prisma.TransactionClient, teacherId: string, studentId: string, packId: string, replace?: string, correction = false,
): Promise<RenewalDraft | null> {
  const student = await tx.student.findFirst({
    where: { id: studentId, ...financeStudentScope(teacherId), payType: "PACK" },
    select: {
      userId: true, packPrices: true, timezone: true, payerContact: true, payerChatId: true,
      teacher: { select: { user: { select: { timezone: true } } } }, user: { select: { lang: true, timezone: true } },
      packs: { orderBy: [{ startsAt: "desc" }, { id: "desc" }] },
      invoices: { where: { kind: "pack" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, status: true, proofAt: true, closedAt: true, kind: true, period: true, paidAt: true, amount: true, packLessons: true } },
      lessons: { where: { deductedAt: { not: null } }, select: { id: true, startsAt: true, status: true, deductedAt: true } },
    },
  });
  const pack = student?.packs[0];
  if (!student || !pack || pack.id !== packId || student.packs.some(p => p.lessonsLeft > 0)) return null;
  const open = student.invoices.filter(i => i.status === "SENT" || i.status === "PROOF_SENT");
  const existing = open[0];
  const saved = existing && renewalTerms(existing);
  if (correction && !replace) return null;
  if (replace) {
    if (open.length !== 1 || existing.id !== replace || saved?.previousId !== packId ||
        (!correction && existing.status !== "SENT") || existing.paidAt || existing.closedAt ||
        !existing.packLessons || student.packs.some(p => p.invoiceId === replace)) return null;
  } else if (open.length) return null;
  const [history] = packHistory(student.packs, student.lessons, student.invoices);
  const candidates = await renewalCandidates(tx, studentId, teacherId, pack);
  const choices = candidates.map(l => ({ id: l.id, ...coverageEntry(l) }));
  const language = student.user?.lang === "EN" ? "en" : "ru";
  const timezone = student.user?.timezone ?? student.timezone;
  const previous = history.used.map(coverageEntry);
  const previousPack = packSummary(pack, history.paidAt);
  const prices = new Map<number, number>();
  if (Array.isArray(student.packPrices)) {
    for (const item of student.packPrices) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const { n, price } = item;
      if (typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 100 &&
          typeof price === "number" && Number.isInteger(price) && price > 0 && price < 10000000) prices.set(n, price);
    }
  }
  const options = Array.from(prices, ([n, price]) => ({ n, price })).sort((a, b) => a.n - b.n);
  const lessons = existing?.packLessons ?? pack.lessonsTotal;
  const amount = existing?.amount ?? pack.price;
  const approved = new Map(saved?.included.map(l => [l.id, l]));
  const excluded = new Set(saved?.excluded.map(l => l.id));
  const selected = choices.filter(l => !saved || (correction && !approved.has(l.id) && !excluded.has(l.id)) ||
    (approved.get(l.id)?.at === l.at && approved.get(l.id)?.missed === l.missed)).map(l => l.id);
  const reviewChanges = !!saved && (selected.length !== saved.included.length ||
    choices.length !== saved.included.length + saved.excluded.length ||
    choices.some(l => !approved.has(l.id) && !excluded.has(l.id)));
  const revision = createHash("sha256").update(JSON.stringify([
    correction, packId, existing?.id, existing?.period, existing?.proofAt, student.invoices.map(i => [i.id, i.status]), student.userId, student.teacher.user.timezone, student.payerContact, student.payerChatId, previousPack, previous, history.complete, choices, language, timezone, lessons, amount, options,
  ])).digest("hex");
  return { hasAccount: !!student.userId, today: isoDay(new Date(), student.teacher.user.timezone), lessons, amount, options, choices, selected, reviewChanges, previousPack, previous, completed: history.complete, revision, timezone, language,
    teacherTimezone: student.teacher.user.timezone, otherPayer: !!student.payerChatId || payerEmail(student.payerContact),
    message: saved?.message ?? (language === "ru"
      ? "Если вы оплатили этот абонемент, нажмите «Я оплатил(а)». Я проверю оплату и обновлю ваш абонемент."
      : "If you paid for this pack, tap “I’ve paid”. I’ll check it and update your lesson pack.") };
}
