import type { Invoice } from "@prisma/client";
import { renewalTerms } from "@/lib/billing/renewal-details";
import { previousPackSummary } from "@/lib/billing/pack-renewals";
import { db } from "@/lib/db";
import type { LangCode } from "@/lib/i18n/dict";
import { RenewalSummary } from "../finance/RenewalSummary";

type Viewer = { language: LangCode; timezone: string };

export async function PackRequest({ invoice, ...viewer }: Viewer & {
  paymentDetails?: string;
  invoice: Pick<Invoice, "studentId" | "id" | "period" | "amount" | "packLessons" | "kind" | "status">;
}) {
  const terms = renewalTerms(invoice);
  if (!terms || !invoice.packLessons) return null;
  const previousPack = await previousPackSummary(db, invoice.studentId, terms.previousId);
  return <RenewalSummary {...viewer} previousPack={previousPack} invoiceId={invoice.id} amount={invoice.amount} lessons={invoice.packLessons}
    completed={terms.completed} previous={terms.previous} options={terms.options} message={terms.message}
    included={terms.included} reported={invoice.status === "PROOF_SENT"} />;
}

export async function StudentPackRenewal({ userId, ...viewer }: Viewer & { userId: string }) {
  const invoice = await db.invoice.findFirst({
    where: { student: { userId, payType: "PACK" }, kind: "pack", status: { in: ["SENT", "PROOF_SENT"] } },
    orderBy: { createdAt: "desc" },
    select: { id: true, studentId: true, amount: true, packLessons: true, status: true, period: true, kind: true },
  });
  return invoice && <PackRequest invoice={invoice} {...viewer} />;
}
