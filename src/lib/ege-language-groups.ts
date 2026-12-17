import { z } from "zod";

export type LanguageKind = "grammar" | "vocabulary" | "spelling" | "punctuation";
export type Position = {
  kind: LanguageKind;
  start: number;
  quote: string;
  correction?: string;
  gross?: boolean;
  rule?: string;
};
export const languageChoices = z.array(z.object({
  group: z.number().int().min(-1), gross: z.boolean(),
}).strict()).max(600);
export type LanguageChoices = z.infer<typeof languageChoices>;
export type LanguageReview = {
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

const norm = (s?: string) => s?.trim().toLowerCase().replace(/\s+/gu, " ");
function narrowRule(p: Position) {
  const before = norm(p.quote), after = norm(p.correction);
  // Only recognise visible, unambiguous forms locally. Other cases need context.
  if (p.kind === "grammar" && before && after) {
    if (/^(?:he|she|it) [a-z]+$/u.test(before) && after === before + "s")
      return "G05 · Present Simple, окончание третьего лица единственного числа";
    if (/^a [a-z]+$/u.test(before) && after === "an" + before.slice(1))
      return "G04 · an перед гласным звуком";
  }
  if (p.kind === "punctuation" && before && after) {
    const intro = /^(however|in conclusion|moreover|in addition|firstly|secondly|finally)\s/u.exec(before)?.[1];
    if (intro && after === intro + "," + before.slice(intro.length)) return "Запятая после " + intro;
  }
  return p.rule;
}

export function languageReview(positions: Position[], ranges?: LanguageReview["ranges"]): LanguageReview {
  const entries = positions.map(p => ({ ...p, rule: narrowRule(p) }));
  const first = new Map<string, number>();
  const occupied = new Set<string>();
  const suggested = entries.map(({ kind, quote, correction, start, rule, gross }, i) => {
    const exact = [norm(quote), norm(correction)];
    // A broad category never establishes equivalence. In particular do not merge
    // different linkers, quoted options, auxiliaries, or words with similar typos.
    const label = norm(rule) ?? "";
    const specific = label.length >= 8 && !/^(?:ошибк[аи] (?:в )?)?(?:grammar|spelling|articles?|tense|артикл[ьяеи]|артиклях|времена|грамматика|лексика|орфография|пунктуация)$/u.test(label);
    let identity: (string | number | undefined)[] = correction != null ? exact : [i];
    if (kind === "grammar" && specific) {
      // A locally recognised example and a contextual one can have different
      // wording but the same documented, narrow condition.
      identity = [label.match(/^g0[1-9]\b/u)?.[0] ?? label];
    } else if (kind === "vocabulary" && specific && exact[1]) {
      // Keep the lexical anchor even if the model gave two collocations
      // the same broad label. "make a mistake" and "make decisions" differ.
      const anchor = (text?: string) => text?.replace(/\b(?:a|an|the|several|some|many)\s+/gu, "").replace(/([a-z]{3,})s$/u, "$1");
      identity = [label, ...exact.map(anchor)];
    } else if (kind === "spelling" && specific && /^o0[23]\b/u.test(label)) {
      identity = [label];
    } else if (kind === "punctuation" && rule?.startsWith("Запятая после ") && exact[0]?.startsWith(label.slice("запятая после ".length) + " ")) {
      identity = [label];
    }
    const key = JSON.stringify([kind, ...identity]);
    if (!first.has(key)) first.set(key, i);
    const root = first.get(key)!;
    const slot = root + ":" + start;
    const group = occupied.has(slot) ? i : root;
    occupied.add(slot);
    return { group, gross: !!gross };
  });
  return { entries, suggested, ranges };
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
    if (!members.size) counts[kind]++;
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
  return updated;
}
