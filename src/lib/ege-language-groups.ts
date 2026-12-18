import { classify, regulation, repeatKey, type Severity } from "./ege-error-regulation";
import { z } from "zod";

export type LanguageKind = "grammar" | "vocabulary" | "spelling" | "punctuation";
export type Position = {
  kind: LanguageKind | "pronunciation";
  start: number;
  quote: string;
  correction?: string;
  gross?: boolean;
  rule?: string;
  severity?: Severity;
  basis?: string;
};
const severity = z.enum(["E","C","EC","N","?"]);
export const languageChoices = z.array(z.object({
  group: z.number().int().min(-1), gross: z.boolean(),
  severity: severity.optional(),
  reason: z.string().max(300).optional(),
  excluded: z.enum(["teacher","valid","advice","asr","repair","duplicate"]).optional(),
  mixed: z.boolean().optional(),
}).strict()).max(600);
export type LanguageChoices = z.infer<typeof languageChoices>;
export type LanguageReview = {
  version?: string;
  sound?: boolean;
  entries: Position[];
  suggested: LanguageChoices;
  confirmed?: LanguageChoices;
  ranges?: { grammar: "adequate" | "limited"; vocabulary: "adequate" | "limited" };
};

// IDs are local to the already masked set of approved edits. Ignore malformed,
// overlapping or unknown suggestions, without discarding the assessment.
export function ruleHints(value: unknown, total: number) {
  const hints = new Map<number, string>();
  if (!Array.isArray(value)) return hints;
  const schema = z.object({ ids: z.array(z.number().int().min(1).max(total)).min(1).max(400),
    rule: z.string().trim().min(3).max(140) });
  for (const raw of value.slice(0, 400)) {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) continue;
    const { ids, rule } = parsed.data;
    if (new Set(ids).size !== ids.length || ids.some(id => hints.has(id))) continue;
    for (const id of ids) hints.set(id, rule);
  }
  return hints;
}

// Only proposals tied to one known occurrence may require a severity decision.
export function severityHints(value: unknown, total: number) {
  const result = new Map<number, { severity: Severity; basis: string }>();
  if (!Array.isArray(value)) return result;
  const schema = z.object({ id: z.number().int().min(1).max(total), severity, basis: z.string().trim().min(5).max(250) });
  for (const item of value.slice(0,400)) {
    const parsed = schema.safeParse(item);
    if (!parsed.success || result.has(parsed.data.id)) continue;
    const { id, severity, basis } = parsed.data;
    result.set(id,{ severity, basis });
  }
  return result;
}

export function languageReview(positions: Position[], ranges?: LanguageReview["ranges"], speaking = false): LanguageReview {
  const entries = positions.map(p => classify(p, speaking));
  const first = new Map<string, number>();
  const occupied = new Set<string>();
  const duplicates = new Set<string>();
  const suggested = entries.map((entry, i) => {
    const { kind, start, quote, correction, severity } = entry;
    const fingerprint = JSON.stringify([start, kind, quote, correction]);
    if (duplicates.has(fingerprint)) return { group: -1, gross: severity === "E", ...(speaking && { severity }), excluded: "duplicate" as const };
    duplicates.add(fingerprint);
    const key = repeatKey(entry,i);
    if (!first.has(key)) first.set(key,i);
    const root = first.get(key)!;
    const slot = root + ":" + start;
    const group = occupied.has(slot) ? i : root;
    occupied.add(slot);
    return { group, gross: severity === "E", ...(speaking && { severity }) };
  });
  return { version: regulation, entries, suggested, ranges };
}

export function mixedGroups(choices: LanguageChoices) {
  const mixed = new Set<number>();
  for (const c of choices) if (c.group >= 0 && c.gross !== choices[c.group]?.gross) mixed.add(c.group);
  return mixed;
}

// The same publication gate runs on both client and server. An uncertain
// proposal can be explored without turning it into an approved penalty.
export function decisionIssue(review: LanguageReview, choices: LanguageChoices, speaking: boolean) {
  if (!groupCounts(review,choices)) return "Проверьте состав групп.";
  const mixed = mixedGroups(choices);
  const active = new Set<string>();
  for (const [i, c] of choices.entries()) {
    if (!speaking && (c.gross || c.severity || c.reason || c.mixed)) return "В письменной работе грубость не применяется.";
    if (c.group < 0) continue;
    const p = review.entries[i];
    const key = JSON.stringify([p.start,p.kind,p.quote,p.correction,review.sound && p.rule]);
    if (active.has(key)) return "Исключите дублирующую пометку №" + (i+1) + ".";
    active.add(key);
    if (!speaking || (!review.version && !c.severity)) continue;
    if (c.severity === "?" || !c.severity || c.gross !== (c.severity !== "N"))
      return "Уточните тяжесть ошибки №" + (i+1) + " или исключите её из зачёта.";
    if (c.gross && !c.reason?.trim() && (c.severity !== "E" || p.severity !== "E"))
      return "Укажите нарушенное элементарное правило или утраченный смысл для №" + (i+1) + ".";
    if (mixed.has(c.group) && !choices[c.group].mixed)
      return "Сверьте разную тяжесть в группе №" + (c.group+1) + " или разделите повторы.";
  }
}

export function groupCounts(review: LanguageReview, choices = review.confirmed ?? review.suggested) {
  if (choices.length !== review.entries.length) return null;
  const counts = { grammar: 0, vocabulary: 0, spelling: 0, punctuation: 0, total: 0, gross: 0 };
  const groups = new Map<number, Set<number>>();
  const severe = new Set<number>();
  for (const [i, { group, gross }] of choices.entries()) {
    if (group === -1) continue;
    const { kind, start } = review.entries[i];
    if (!choices[group] || group > i || choices[group].group !== group || review.entries[group].kind !== kind) return null;
    const members = groups.get(group) ?? new Set<number>();
    if (members.has(start)) return null;
    if (review.sound && review.entries[i].quote.trim().toLowerCase() !== review.entries[group].quote.trim().toLowerCase()) return null;
    if (kind === "pronunciation" ? !review.sound : review.sound) return null;
    if (!members.size && kind !== "pronunciation") counts[kind]++;
    members.add(start);
    groups.set(group, members);
    if (gross) severe.add(group);
  }
  return { ...counts, total: groups.size, gross: severe.size };
}

export function movePosition(choices: LanguageChoices, index: number, next: number) {
  const updated = choices.map(item => ({ ...item }));
  if (updated[index].group === index) {
    const root = updated.findIndex((entry, i) => entry.group === index && i !== index);
    for (const entry of updated) if (entry.group === index) entry.group = root;
  }
  updated[index].group = next;
  if (next < 0) updated[index].excluded = "teacher";
  else delete updated[index].excluded;
  for (const item of updated) delete item.mixed;
  return updated;
}
