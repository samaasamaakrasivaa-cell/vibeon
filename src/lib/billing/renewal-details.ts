import type { Invoice } from "@prisma/client";
import { z } from "zod";

const entry = z.object({ at: z.string().datetime(), missed: z.boolean() });
const choice = entry.extend({ id: z.string().min(1) });
const alternative = z.object({ n: z.number().int().min(1).max(100), price: z.number().int().positive().lt(10000000) });
const terms = z.object({
  options: z.array(alternative),
  previousId: z.string().min(1),
  correctedFrom: z.string().min(1).optional(),
  previous: z.array(entry),
  completed: z.boolean(),
  included: z.array(choice).max(100),
  excluded: z.array(choice),
  message: z.string().max(600),
});
export type RenewalTerms = z.infer<typeof terms>;
export type RenewalChoice = z.infer<typeof choice>;
export type PreviousPack = { total: number; since: string; purchased: boolean };
export type RenewalDraft = {
  previousPack: PreviousPack;
  today: string;
  options: RenewalTerms["options"]; lessons: number; amount: number; choices: RenewalChoice[]; selected: string[];
  previous: RenewalTerms["previous"]; completed: boolean;
  message: string; language: "ru" | "en"; timezone: string;
  revision: string; reviewChanges: boolean; teacherTimezone: string; otherPayer: boolean;
};
export type RenewalSelection = { revision: string; selected: string[]; message: string; replace?: string; paymentDay?: string };

// A pack's period describes the approved coverage. Keep Invoice.lessonIds
// exclusively for postpaid bills, which are repriced when the schedule changes.
const prefix = "pack-period-v1:";
export function renewalPeriod(data: RenewalTerms) {
  return prefix + JSON.stringify(terms.parse(data));
}

export function isRenewal(invoice: Pick<Invoice, "kind" | "period">) {
  return invoice.kind === "pack" && !!invoice.period?.startsWith(prefix);
}

export function renewalTerms(invoice: Pick<Invoice, "kind" | "period">): RenewalTerms | null {
  if (!isRenewal(invoice)) return null;
  try {
    return terms.parse(JSON.parse(invoice.period!.slice(prefix.length)));
  } catch {
    return null;
  }
}

export function coverageEntry(l: { startsAt: Date; status: string }) {
  return { at: l.startsAt.toISOString(), missed: l.status === "MISSED" };
}

export function payerEmail(contact: string | null): contact is string {
  return !!contact && /@.+\./.test(contact) && !contact.startsWith("@");
}
