import { db } from "../db";
import { invoiceReminderPrefix, packRenewalInvoicePrefix } from "./payment-state";

/** Delayed payment messages recheck the recipient, bill and amount after quiet hours. */
export async function currentPaymentReminder(key?: string | null, userId?: string) {
  if (key?.startsWith(packRenewalInvoicePrefix)) {
    const [id, amount] = key.slice(packRenewalInvoicePrefix.length).split(":");
    if (!userId || !id || !Number.isInteger(Number(amount))) return false;
    return Boolean(await db.invoice.findFirst({
      where: { id, status: "SENT", kind: "pack", amount: Number(amount), student: { userId, status: "ACTIVE" } },
      select: { id: true },
    }));
  }
  if (!key?.startsWith(invoiceReminderPrefix)) return true;
  const [id, , amount] = key.slice(invoiceReminderPrefix.length).split(":");
  const invoice = await db.invoice.findFirst({
    where: { id, status: "SENT", amount: Number(amount), kind: "lessons",
      student: { userId, status: "ACTIVE", payType: "POSTPAID" } },
    select: { studentId: true, lessonIds: true },
  });
  if (!invoice?.lessonIds.length) return false;
  const count = await db.lessonInstance.count({
    where: { id: { in: invoice.lessonIds }, studentId: invoice.studentId, deductedAt: null, payLaterAt: null,
      OR: [{ status: "DONE" }, { status: "MISSED", charged: true }] },
  });
  return count === invoice.lessonIds.length;
}
