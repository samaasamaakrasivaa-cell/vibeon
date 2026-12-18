import type { Invoice, Prisma } from "@prisma/client";

export const paymentReportKey = (id: string) => `payment-report:${id}`;
export const invoiceReminderPrefix = "lesson-invoice:";
export const packRenewalInvoicePrefix = "pack-renewal-invoice:";

export async function resolvePaymentReport(tx: Prisma.TransactionClient, id: string) {
  const now = new Date();
  await tx.notification.updateMany({ where: { dedupe: paymentReportKey(id), doneAt: null }, data: { doneAt: now, readAt: now } });
}

/** Release affected lessons from an open bill; a paid invoice stays a record of money received. */
export async function detachOpenLessons(
  tx: Prisma.TransactionClient, invoice: Invoice, ids: string[], fallback: number,
) {
  const left = invoice.lessonIds.filter((id) => !ids.includes(id));
  const lessons = await tx.lessonInstance.findMany({ where: { studentId: invoice.studentId, id: { in: left } }, select: { price: true } });
  const amount = lessons.reduce((sum, lesson) => sum + (lesson.price ?? fallback), 0);
  await tx.invoice.update({
    where: { id: invoice.id },
    data: amount > 0
      ? { lessonIds: left, amount, status: invoice.proofKind === "declared" ? "SENT" : invoice.status }
      : { status: "CANCELLED" },
  });
  await tx.lessonInstance.updateMany({
    where: { studentId: invoice.studentId, id: { in: amount > 0 ? ids : invoice.lessonIds } }, data: { billedAt: null },
  });
  if (amount === 0 || invoice.proofKind === "declared") await resolvePaymentReport(tx, invoice.id);
}

export async function closeRenewalNotice(tx: Prisma.TransactionClient, id: string) {
  const now = new Date();
  await tx.notification.updateMany({
    where: { dedupe: { startsWith: `${packRenewalInvoicePrefix}${id}:` }, doneAt: null },
    data: { doneAt: now, readAt: now },
  });
}
