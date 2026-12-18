import type { Invoice, LessonInstance, Pack, Prisma } from "@prisma/client";

import { renewalTerms } from "./renewal-details";

// Complimentary renewals have no invoice. Only this version creates their
// pack and selected deductions in one transaction at the exact same instant.
export const giftRenewalPrefix = "gift-v1-";
export function isGiftRenewal(pack: Pick<Pack, "id" | "price" | "invoiceId">) {
  return pack.price === 0 && !pack.invoiceId && pack.id.startsWith(giftRenewalPrefix);
}

type Entry = Pick<LessonInstance, "id" | "startsAt" | "deductedAt" | "status">;
type Bill = Pick<Invoice, "id" | "period" | "kind" | "status" | "paidAt">;

/** Packs sorted newest first. Historical deductions have no foreign key.
 * Show inferred dates only when the interval agrees with the recorded balance. */
export function packHistory(packs: Pack[], lessons: Entry[], invoices: Bill[]) {
  const payments = new Map(invoices.filter(i => i.kind === "pack" && i.status === "PAID").map(i => [i.id, i]));
  const known = new Map<string, string>();
  const times = new Map(lessons.map(l => [l.id, l.deductedAt?.getTime()]));
  for (const pack of packs) {
    const invoice = pack.invoiceId && payments.get(pack.invoiceId);
    if (!invoice) continue;
    for (const entry of renewalTerms(invoice)?.included ?? []) {
      if (times.get(entry.id) === pack.startsAt.getTime()) known.set(entry.id, invoice.id);
    }
  }
  const ordered = lessons.filter(l => l.deductedAt).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  return packs.map((pack, index) => {
    const next = packs[index - 1];
    const payment = pack.invoiceId ? payments.get(pack.invoiceId) : undefined;
    const matches = ordered.filter(l => {
      if (known.has(l.id)) return known.get(l.id) === pack.invoiceId;
      return l.deductedAt! >= pack.startsAt && (!next || l.deductedAt! < next.startsAt);
    });
    const complete = matches.length === pack.lessonsTotal - pack.lessonsLeft;
    const used = complete ? matches : matches.filter(l => known.has(l.id));
    return {
      pack, used, complete, paidAt: payment?.paidAt,
      finished: !pack.lessonsLeft && complete ? used.at(-1)?.startsAt : undefined,
    };
  });
}

export const pendingPackLesson = {
  deductedAt: null, billedAt: null, payLaterAt: null, noBill: false,
  charged: true, isTrial: false, status: { in: ["DONE", "MISSED"] },
} satisfies Prisma.LessonInstanceWhereInput;

/** Read the same eligibility under the teacher's lock when submitting the dialog. */
export async function renewalCandidates(tx: Prisma.TransactionClient, studentId: string, teacherId: string, pack: Pick<Pack, "startsAt">) {
  const last = await tx.lessonInstance.findFirst({
    where: { teacherId, studentId, deductedAt: { gte: pack.startsAt } },
    orderBy: { startsAt: "desc" }, select: { startsAt: true },
  });
  const lessons = await tx.lessonInstance.findMany({
    where: {
      studentId, teacherId, ...pendingPackLesson,
      startsAt: { gt: last?.startsAt ?? pack.startsAt, lte: new Date() },
    },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    select: { id: true, startsAt: true, status: true },
  });
  if (!lessons.length) return [];
  const bills = await tx.invoice.findMany({
    where: { studentId, status: { not: "CANCELLED" }, lessonIds: { hasSome: lessons.map(l => l.id) } },
    select: { lessonIds: true },
  });
  const reserved = new Set(bills.flatMap(b => b.lessonIds));
  return lessons.filter(l => !reserved.has(l.id));
}
