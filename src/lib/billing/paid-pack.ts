import "server-only";
import { createHash } from "node:crypto";
import type { Invoice, Prisma } from "@prisma/client";
import { z } from "zod";
import { isoDay } from "../time";
import { isFinanceStudent } from "./students";
import { isRenewal, renewalTerms, renewalPrefix } from "./renewal-details";

const editsPrefix = "pack-edits-v1:";
const balance = z.object({
  total: z.number().int().positive(), left: z.number().int().nonnegative(), paidAt: z.string().datetime(),
  amount: z.number().int().positive().optional(),
});
const log = z.array(z.object({ at: z.string().datetime(), before: balance, after: balance }));

// Keep the original JSON, including any fields unknown to this version.
// An ordinary pack must never acquire renewal semantics in the scheduler.
function readPeriod(invoice: Pick<Invoice, "period" | "kind">) {
  const renewal = isRenewal(invoice);
  const prefix = renewal ? renewalPrefix : editsPrefix;
  const raw = invoice.period;
  if (raw && (!raw.startsWith(prefix) || (renewal && !renewalTerms(invoice)))) return null;
  try {
    const data = raw ? JSON.parse(raw.slice(prefix.length)) : {};
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const edits = log.parse(data.edits === undefined ? [] : data.edits);
    if (raw && !renewal && !edits.length) return null;
    return {
      edits,
      append: (entry: typeof edits[number]) =>
        prefix + JSON.stringify({ ...data, edits: [...(data.edits ?? []), entry] }),
    };
  } catch {
    return null;
  }
}

export function confirmedPack(i: Pick<Invoice, "status" | "kind" | "paidAt" | "closedAt" | "packLessons" | "lessonIds">) {
  return i.kind === "pack" && i.status === "PAID" && !!i.paidAt && !!i.closedAt && !!i.packLessons && !i.lessonIds.length;
}

export async function paidPackState(tx: Prisma.TransactionClient, teacherId: string, id: string) {
  const invoice = await tx.invoice.findFirst({
    where: { id, kind: "pack", status: "PAID", student: { teacherId } },
    select: {
      id: true, studentId: true, status: true, kind: true, amount: true, packLessons: true, lessonIds: true,
      title: true, paidAt: true, closedAt: true, period: true,
      student: { select: {
        name: true, lastName: true, payType: true, status: true,
        invites: { where: { teacherId }, select: { id: true }, orderBy: { id: "asc" }, take: 1 },
        teacher: { select: { user: { select: { timezone: true } } } },
        packs: { orderBy: [{ startsAt: "desc" }, { id: "desc" }] },
        invoices: { where: { kind: "pack", status: { in: ["SENT", "PROOF_SENT"] } }, orderBy: { id: "asc" },
          select: { id: true, status: true, period: true } },
      } },
    },
  });
  if (!invoice?.paidAt || !confirmedPack(invoice)) return null;
  const { student, paidAt, amount } = invoice;
  const pack = student.packs.find(p => p.invoiceId === id);
  const period = readPeriod(invoice);
  if (!period || !pack || pack.price !== amount || amount <= 0 ||
      pack.lessonsTotal !== invoice.packLessons || pack.lessonsTotal < 1 || pack.lessonsTotal > 100 ||
      pack.lessonsLeft < 0 || pack.lessonsLeft > pack.lessonsTotal) return null;

  const timezone = student.teacher.user.timezone;
  const total = pack.lessonsTotal;
  const left = pack.lessonsLeft;
  const lockReason = student.status === "ARCHIVED" ? "archived"
    : !isFinanceStudent(student.status, !!student.invites.length) || student.payType !== "PACK" ? "plan"
    : student.invoices.length ? "invoice"
    : student.packs.some(p => p.id !== pack.id && (p.startsAt >= pack.startsAt || p.lessonsLeft > 0)) ? "pack"
    : null;
  const revision = createHash("sha256").update(JSON.stringify([teacherId, invoice])).digest("hex");
  const draft = {
    name: [student.name, student.lastName].filter(Boolean).join(" "),
    total, left, amount, locked: !!lockReason, lockReason, revision, timezone,
    day: isoDay(paidAt, timezone), today: isoDay(new Date(), timezone), edits: period.edits,
  };
  return { draft, paidAt, pack, period };
}

export type PaidPackDraft = NonNullable<Awaited<ReturnType<typeof paidPackState>>>["draft"];
