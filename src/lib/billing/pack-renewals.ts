import "server-only";
import type { Prisma } from "@prisma/client";
import { packOptions } from "./engine";
import { financeStudentScope } from "./students";

export async function packRenewalOffers(db: Prisma.TransactionClient, teacherId: string, studentId?: string) {
  const students = await db.student.findMany({
    where: {
      id: studentId, ...financeStudentScope(teacherId), payType: "PACK",
      packs: { some: {}, none: { lessonsLeft: { gt: 0 } } },
      invoices: { none: { kind: "pack", status: { in: ["SENT", "PROOF_SENT"] } } },
    },
    select: {
      id: true, name: true, lastName: true, avatar: true, price: true, packPrices: true,
      packs: { orderBy: [{ startsAt: "desc" }, { id: "desc" }], take: 1, select: { id: true, lessonsTotal: true, price: true } },
    },
    orderBy: { name: "asc" },
  });
  return students.flatMap(({ packs: [last], ...student }) => {
    if (!last) return [];
    const options = packOptions(student);
    const option = options.find((item) => item.main) ?? options.find((item) => item.n === last.lessonsTotal) ??
      { n: last.lessonsTotal, price: last.price };
    const valid = Number.isInteger(option.n) && option.n >= 1 && option.n <= 100 &&
      Number.isInteger(option.price) && option.price > 0 && option.price < 10_000_000;
    return [{ student, packId: last.id, lessons: option.n, amount: option.price, valid }];
  });
}
