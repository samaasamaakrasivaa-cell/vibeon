import type { Prisma } from "@prisma/client";
import { packHistory } from "./pack-history";
import { earnedOf } from "../teacher/data";

/** Read all debits for the relevant students, even across a month boundary.
 * Only use balanced histories. Never change the lesson's original tariff. */
export async function packageRates(tx: Prisma.TransactionClient, teacherId: string, rows: {studentId: string | null; deductedAt: Date | null}[]) {
  const ids = [...new Set(rows.flatMap(l => l.deductedAt && l.studentId ? [l.studentId] : []))];
  const rates = new Map<string, number>();
  if (!ids.length) return rates;
  const students = await tx.student.findMany({
    where: { teacherId, id: { in: ids } },
    select: {
      packs: { orderBy: [{ startsAt: "desc" }, { id: "desc" }] },
      lessons: { where: { teacherId, deductedAt: { not: null } }, orderBy: { id: "asc" },
        select: { id: true, status: true, startsAt: true, deductedAt: true } },
      invoices: { where: { kind: "pack", status: "PAID" },
        select: { id: true, status: true, kind: true, paidAt: true, period: true, amount: true, packLessons: true } },
    },
  });
  for (const s of students) {
    const history = packHistory(s.packs, s.lessons, s.invoices);
    for (const { pack, used, complete } of history) {
      if (!complete || pack.lessonsTotal <= 0 || pack.lessonsLeft < 0 || pack.price < 0) continue;
      if (pack.invoiceId && !s.invoices.some(i => i.id === pack.invoiceId && i.amount === pack.price && i.packLessons === pack.lessonsTotal)) continue;
      if (s.packs.some(p => p.id !== pack.id && p.startsAt.getTime() === pack.startsAt.getTime())) continue;
      // Rounded remaining values telescope to the exact pack price, including the last rouble.
      const balance = (n: number) => Math.round(pack.price * n / pack.lessonsTotal);
      used.forEach((l, index) => {
        const before = pack.lessonsTotal - index;
        rates.set(l.id, balance(before) - balance(before - 1));
      });
    }
  }
  return rates;
}

export function earnings(rates: Map<string, number>) {
  return (l: Parameters<typeof earnedOf>[0] & { id: string; student?: {price: number | null} | null; deductedAt: Date | null; payLaterAt: Date | null }) =>
    earnedOf({ ...l, price: rates.get(l.id) ?? l.price ?? (l.isTrial || l.deductedAt || l.payLaterAt ? null : l.student?.price ?? null) });
}
