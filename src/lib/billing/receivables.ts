import type { Invoice, Prisma, Student } from "@prisma/client";
import { payable } from "./lesson-pay";
import { financeStudentScope } from "./students";

export const outstanding = (teacherId: string, now: Date) => ({
  teacherId, billedAt: null, deductedAt: null, startsAt: { lte: now }, studentId: { not: null },
  OR: [{ status: "DONE" }, { status: "MISSED", charged: true }],
  AND: { OR: [
    { student: { ...financeStudentScope(teacherId), payType: "POSTPAID" } },
    // A recorded deferral survives an archive or a subsequent pack subscription.
    { payLaterAt: { not: null }, student: { teacherId } },
    { student: { teacherId, status: "ARCHIVED", payType: "POSTPAID", archivedAt: { not: null } } },
  ] },
} satisfies Prisma.LessonInstanceWhereInput);

export const paymentStudent = { select: {
  id: true, name: true, lastName: true, price: true, avatar: true, status: true, payType: true,
} } as const;

export const paymentLesson = {
  id: true, startsAt: true, status: true, charged: true, price: true, isTrial: true, payLaterAt: true,
  student: paymentStudent, group: { select: { title: true } },
} as const;

type Unbilled = Prisma.LessonInstanceGetPayload<{ select: typeof paymentLesson }>;
export function receivables(invoices: Pick<Invoice, "studentId" | "lessonIds" | "status" | "amount" | "kind">[], lessons: Unbilled[]) {
  const reserved = new Set(invoices.filter(i => i.status !== "CANCELLED").flatMap(i => i.lessonIds.map(id => i.studentId + ":" + id)));
  const owed = lessons.flatMap(l => {
    if (!l.student || !payable(l) || reserved.has(l.student.id + ":" + l.id)) return [];
    const amount = l.price ?? (l.payLaterAt ? null : l.student.price);
    if (amount !== null && amount <= 0) return [];
    return [{ id: l.id, startsAt: l.startsAt, student: l.student, group: l.group, amount: amount ?? 0,
      missingPrice: amount == null, later: l.payLaterAt }];
  });
  const unbilledSum = owed.reduce((sum, l) => sum + l.amount, 0);
  const waiting = invoices.reduce((sum, i) => sum + (i.status === "SENT" || i.status === "PROOF_SENT" ? i.amount : 0), unbilledSum);
  return { owed, waiting, unbilledSum };
}

/** Run under the schedule lock before changing the tariff or archiving a student. */
export async function retainPostpaid(tx: Prisma.TransactionClient, student: Pick<Student, "id" | "teacherId" | "payType" | "price">, defer: boolean) {
  if (student.payType !== "POSTPAID") return;
  const now = new Date();
  const where = { ...outstanding(student.teacherId, now), studentId: student.id };
  const rows = await tx.lessonInstance.findMany({ where, select: paymentLesson });

  const bills = await tx.invoice.findMany({ where: { studentId: student.id, status: { not: "CANCELLED" } },
    select: { lessonIds: true, status: true, studentId: true, amount: true, kind: true } });
  if (student.price) {
    const billed = bills.filter(b => b.kind === "lessons" && (b.status === "SENT" || b.status === "PROOF_SENT"));
    if (billed.length) await tx.lessonInstance.updateMany({
      where: { teacherId: student.teacherId, studentId: student.id, id: { in: billed.flatMap(b => b.lessonIds) },
        deductedAt: null, payLaterAt: null, price: null, isTrial: false },
      data: { price: student.price },
    });
  }
  const { owed } = receivables(bills, rows);
  const ids = owed.map(l => l.id);
  if (student.price) await tx.lessonInstance.updateMany({
    where: { ...where, id: { in: ids }, price: null, payLaterAt: null }, data: { price: student.price },
  });
  const deferredIds = defer ? ids : owed.filter(l => l.missingPrice).map(l => l.id);
  if (deferredIds.length) await tx.lessonInstance.updateMany({
    where: { ...where, id: { in: deferredIds }, payLaterAt: null }, data: { payLaterAt: now },
  });
}
