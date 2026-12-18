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
  hasAccount: boolean;
  options: RenewalTerms["options"]; lessons: number; amount: number; choices: RenewalChoice[]; selected: string[];
  previous: RenewalTerms["previous"]; completed: boolean;
  message: string; language: "ru" | "en"; timezone: string;
  revision: string; reviewChanges: boolean; teacherTimezone: string; otherPayer: boolean;
};
export type RenewalSelection = { revision: string; selected: string[]; message: string; replace?: string; paymentDay?: string };

// A pack's period describes the approved coverage. Keep Invoice.lessonIds
// exclusively for postpaid bills, which are repriced when the schedule changes.
export const renewalPrefix = "pack-period-v1:";
export function renewalPeriod(data: RenewalTerms) {
  return renewalPrefix + JSON.stringify(terms.parse(data));
}

export function isRenewal(invoice: Pick<Invoice, "kind" | "period">) {
  return invoice.kind === "pack" && !!invoice.period?.startsWith(renewalPrefix);
}

export function renewalTerms(invoice: Pick<Invoice, "kind" | "period">): RenewalTerms | null {
  if (!isRenewal(invoice)) return null;
  try {
    return terms.parse(JSON.parse(invoice.period!.slice(renewalPrefix.length)));
  } catch {
    return null;
  }
}

export function coverageEntry(l: { startsAt: Date; status: string }) {
  return { at: l.startsAt.toISOString(), missed: l.status === "MISSED" };
}

// A pasted transfer must never be rounded, truncated or stripped of its sign.
export function renewalAmount(value: string) {
  const match = /^(\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3}){1,2})(?:[,.]00)?(?:[ \u00a0\u202f]*₽)?$/.exec(value.trim());
  const amount = match ? Number(match[1].replace(/\s/g, "")) : 0;
  return amount > 0 && amount < 10_000_000 ? amount : 0;
}

export function renewalCount(value: string) {
  return /^\d{1,3}$/.test(value.trim()) && Number(value) <= 100 ? Number(value) : 0;
}

export function payerEmail(contact: string | null): contact is string {
  return !!contact && /@.+\./.test(contact) && !contact.startsWith("@");
}
