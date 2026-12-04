import type { Prisma } from "@prisma/client";

export const validLessonPrice = (price: number) => Number.isInteger(price) && price >= 0 && price < 1_000_000;
export const validInvoiceAmount = (amount: number) => Number.isInteger(amount) && amount > 0 && amount < 10_000_000;

export function nextPricedLessons(lesson: { studentId: string; teacherId: string; startsAt: Date }): Prisma.LessonInstanceWhereInput {
  return {
    studentId: lesson.studentId, teacherId: lesson.teacherId,
    startsAt: { gt: lesson.startsAt }, isTrial: false, status: { not: "CANCELLED" },
    OR: [{ groupId: null }, { group: { price: null } }],
  };
}

/** Calculate all affected open bills before writing any prices. Paid bills record actual transfers. */
export async function writeLessonPrices(
  tx: Prisma.TransactionClient, studentId: string, fallback: number, prices: ReadonlyMap<string, number>,
) {
  const invoices = await tx.invoice.findMany({
    where: { studentId, status: { in: ["SENT", "PROOF_SENT"] }, lessonIds: { hasSome: [...prices.keys()] } },
    select: { id: true, lessonIds: true },
  });
  const related = await tx.lessonInstance.findMany({
    where: { studentId, id: { in: invoices.flatMap((invoice) => invoice.lessonIds) } },
    select: { id: true, price: true },
  });
  const known = new Map(related.map((lesson) => [lesson.id, lesson.price ?? fallback]));
  const totals = invoices.map((invoice) => ({
    ...invoice,
    amount: invoice.lessonIds.reduce((sum, id) => sum + (prices.get(id) ?? known.get(id) ?? 0), 0),
  }));
  if (totals.some((invoice) => invoice.amount !== 0 && !validInvoiceAmount(invoice.amount))) return false;

  const batches = new Map<number, string[]>();
  for (const [id, price] of prices) {
    const ids = batches.get(price) ?? [];
    ids.push(id);
    batches.set(price, ids);
  }
  for (const [price, ids] of batches) {
    await tx.lessonInstance.updateMany({ where: { studentId, id: { in: ids } }, data: { price } });
  }
  for (const { id, amount, lessonIds } of totals) {
    if (amount > 0) {
      await tx.invoice.update({ where: { id }, data: { amount } });
    } else {
      await tx.invoice.update({ where: { id }, data: { status: "CANCELLED" } });
      await tx.lessonInstance.updateMany({ where: { studentId, id: { in: lessonIds } }, data: { billedAt: null } });
      await tx.notification.updateMany({ where: { dedupe: `payment-report:${id}`, doneAt: null }, data: { doneAt: new Date(), readAt: new Date() } });
    }
  }
  return true;
}
