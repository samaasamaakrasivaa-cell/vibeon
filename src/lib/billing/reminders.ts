import { db } from "../db";
import { invoiceReminderPrefix } from "./payment-state";

/** Delayed email and Telegram deliveries must recheck the lesson bill after quiet hours. */
export async function currentLessonReminder(key?: string | null, userId?: string) {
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
