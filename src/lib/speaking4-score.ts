import { z } from "zod";

export const speaking4RubricVersion = "fipi-2027-speaking-4-v2";

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const range = z.object({ min: count, max: count }).strict().refine(({ min, max }) => min <= max);
const countEvidence = z.union([count, range]).nullable();
const aspect = z.enum(["+", "±", "−", "unknown"]);
const penaltyGroup = z.object({ total: count, gross: count }).strict().refine(({ total, gross }) => gross <= total).nullable();
const quality = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).nullable();

const evidence = z.object({
  aspects: z.tuple([aspect, aspect, aspect, aspect]),
  phrases: countEvidence,
  organization: z.object({
    opening: z.boolean().nullable(),
    closing: z.boolean().nullable(),
    logicErrors: countEvidence,
  }).strict(),
  language: z.object({
    lg: penaltyGroup,
    phonetics: penaltyGroup,
    phoneticsCap: quality.optional(),
    qualityCap: quality,
    wordSalad: z.boolean().optional(),
  }).strict(),
});

const spokenSource = z.enum(["live", "estimate"]);
export function oralReviewed(input: { mode: "typed" | "audio"; audioReviewed?: boolean; spokenSource?: z.infer<typeof spokenSource> }) {
  return input.mode === "audio" ? !!input.audioReviewed : input.spokenSource === "live";
}

export const scoringInput = evidence.extend({
  mode: z.enum(["typed", "audio"]),
  audioReviewed: z.boolean().optional(),
  spokenSource: spokenSource.optional(),
  response: z.enum(["present", "none", "unavailable", "fragment"]).optional(),
  needsReview: z.boolean().optional(),
  alternatives: z.array(z.object({ reason: z.string().trim().min(1).max(600), evidence: evidence.strict() }).strict()).max(12).optional(),
}).strict().superRefine((input, ctx) => {
  if (input.spokenSource && (input.mode !== "typed" || (input.response && input.response !== "present"))) {
    ctx.addIssue({ code: "custom", path: ["spokenSource"], message: "Источник устной оценки доступен только для текста." });
  }
  if (input.audioReviewed && (input.mode === "typed" || input.response === "unavailable")) {
    ctx.addIssue({ code: "custom", path: ["audioReviewed"], message: "Для подтверждения прослушивания нужна доступная запись." });
  }
  if (input.response === "none" && input.mode === "typed") {
    ctx.addIssue({ code: "custom", path: ["response"], message: "Отсутствие устного ответа по скрипту не определяется." });
  }
  for (const { language } of [input, ...(input.alternatives ?? []).map((item) => item.evidence)]) {
    if ((language.phonetics || language.phoneticsCap != null) &&
        ((!oralReviewed(input) && !(input.spokenSource === "estimate" && !language.phonetics)) ||
          (language.phoneticsCap != null && input.response && input.response !== "present"))) {
      ctx.addIssue({ code: "custom", path: ["language", "phonetics"], message: "Подтвердите прослушивание доступной записи." });
    }
    if (language.phonetics && language.phoneticsCap != null) {
      ctx.addIssue({ code: "custom", path: ["language", "phoneticsCap"], message: "Выберите один способ оценки произношения." });
    }
  }
});

export type ScoringInput = z.infer<typeof scoringInput>;
type Evidence = z.infer<typeof evidence>;
type Range = { min: number; max: number };
type Marks<T> = { k1: T; k2: T; k3: T; total: T };
type Status = "proposed_complete" | "provisional" | "needs_review" | "no_response" | "unavailable";
type Alternative = { reason: string; range: Marks<Range> };

type Score = Marks<number | null> & {
  rubricVersion: typeof speaking4RubricVersion;
  status: Status;
  k1Text: number | null;
  k2Text: number | null;
  k3LgCeiling: number | null;
  range: Marks<Range> | null;
  conditionalTarget: number | null;
  limitsForTextOnly: boolean;
  ambiguity: boolean;
  alternatives: Alternative[];
  limitations: string[];
};

const exact = (value: number): Range => ({ min: value, max: value });
const invariant = ({ min, max }: Range) => min === max ? min : null;
const minOf = (...values: Range[]): Range => ({
  min: Math.min(...values.map(({ min }) => min)), max: Math.min(...values.map(({ max }) => max)),
});
const totals = ({ k1, k2, k3 }: Omit<Marks<Range>, "total">): Marks<Range> => ({
  k1,
  k2: { min: k1.min === 0 ? 0 : k2.min, max: k1.max === 0 ? 0 : k2.max },
  k3: { min: k1.min === 0 ? 0 : k3.min, max: k1.max === 0 ? 0 : k3.max },
  total: {
    min: k1.min === 0 ? 0 : k1.min + k2.min + k3.min,
    max: k1.max === 0 ? 0 : k1.max + k2.max + k3.max,
  },
});

// Rows are indexed by missing aspects, columns by partial aspects.
const contentBands = [[4, 3, 3, 2, 1], [3, 2, 1, 0], [1, 0, 0], [0, 0], [0]];
function contentScore(aspects: Evidence["aspects"], optimistic: boolean) {
  const missing = aspects.filter((value) => value === "−" || (value === "unknown" && !optimistic)).length;
  const partial = aspects.filter((value) => value === "±").length;
  return contentBands[missing][partial];
}

const volumeCap = (phrases: number) => phrases >= 12 ? 4 : phrases >= 10 ? 2 : phrases >= 8 ? 1 : 0;
const logicCap = (errors: number) => errors < 2 ? 3 : errors < 4 ? 2 : errors < 6 ? 1 : 0;
const compositionCap = (opening: boolean, closing: boolean) => opening && closing ? 3 : opening || closing ? 1 : 0;
export const penaltyCap = ({ total, gross }: NonNullable<Evidence["language"]["lg"]>) =>
  total <= 3 && gross === 0 ? 3 : total <= 5 && gross <= 2 ? 2 : total <= 7 && gross <= 3 ? 1 : 0;

export function organizationLimits(organization: Evidence["organization"]) {
  const { opening, closing, logicErrors } = organization;
  const composition = { min: compositionCap(opening === true, closing === true), max: compositionCap(opening !== false, closing !== false) };
  const logic = typeof logicErrors === "number" ? exact(logicCap(logicErrors))
    : logicErrors ? { min: logicCap(logicErrors.max), max: logicCap(logicErrors.min) } : { min: 0, max: 3 };
  return { composition, logic, k2: minOf(composition, logic) };
}

function scoreEvidence({ aspects, phrases, organization, language }: Evidence, textOnly: boolean) {
  const content = { min: contentScore(aspects, false), max: contentScore(aspects, true) };
  const volume = typeof phrases === "number" ? exact(volumeCap(phrases))
    : phrases ? { min: volumeCap(phrases.min), max: volumeCap(phrases.max) } : { min: 0, max: 4 };
  const k1 = minOf(content, volume);
  const { k2 } = organizationLimits(organization);
  const lg = language.lg ? exact(penaltyCap(language.lg)) : { min: 0, max: 3 };
  const sound = language.phoneticsCap != null ? { min: textOnly ? 0 : language.phoneticsCap, max: language.phoneticsCap } : language.phonetics ? exact(penaltyCap(language.phonetics)) : { min: 0, max: 3 };
  const cap = language.wordSalad ? exact(0) : language.qualityCap !== null ? exact(language.qualityCap) : { min: 0, max: 3 };
  const lgCeiling = minOf(lg, cap);
  const marks = totals({ k1, k2: textOnly ? { min: 0, max: k2.max } : k2, k3: minOf(lgCeiling, sound) });
  return { marks, diagnostic: { k1, k2, lgCeiling } };
}

function combinedRange(values: Marks<Range>[]): Marks<Range> {
  const extent = (key: keyof Marks<Range>) => ({
    min: Math.min(...values.map((entry) => entry[key].min)), max: Math.max(...values.map((entry) => entry[key].max)),
  });
  return { k1: extent("k1"), k2: extent("k2"), k3: extent("k3"), total: extent("total") };
}

const nullMarks = { k1: null, k2: null, k3: null, total: null };
const certainMarks = ({ k1, k2, k3, total }: Marks<Range>): Marks<number | null> =>
  ({ k1: invariant(k1), k2: invariant(k2), k3: invariant(k3), total: invariant(total) });

/** Count only teacher-confirmed evidence for the evaluated interval. This proposes a score and never approves it. */
export function scoreSpeaking4(input: ScoringInput): Score {
  const checked = scoringInput.parse(input);
  const textOnly = !oralReviewed(checked);
  const primary = scoreEvidence(checked, textOnly);
  const alternatives = (checked.alternatives ?? []).map(({ reason, evidence }) => ({ reason, range: scoreEvidence(evidence, textOnly).marks }));
  const scenarios = [primary.marks, ...alternatives.map(({ range }) => range)];
  const range = combinedRange(scenarios);
  const complete = scenarios.every((entry) => Object.values(entry).every((field) => invariant(field) !== null));
  const best = complete ? combinedRange(scenarios.filter(({ total }) => total.max === range.total.max)) : range;
  const missingEvidence = [checked, ...(checked.alternatives ?? []).map(({ evidence }) => evidence)].some((entry) =>
    entry.aspects.includes("unknown") || entry.phrases === null || entry.organization.opening === null ||
    entry.organization.closing === null || entry.organization.logicErrors === null || entry.language.lg === null ||
    (entry.language.phonetics === null && entry.language.phoneticsCap == null) || entry.language.qualityCap === null);
  const diagnostic = {
    k1Text: invariant(primary.diagnostic.k1), k2Text: invariant(primary.diagnostic.k2), k3LgCeiling: invariant(primary.diagnostic.lgCeiling),
  };
  const common = { rubricVersion: speaking4RubricVersion, ...diagnostic, limitsForTextOnly: textOnly, ambiguity: alternatives.length > 0, alternatives } as const;
  const limitations = [
    "Границы фраз подтверждает преподаватель. Объём ограничивает содержательный балл по принятой интерпретации шкалы ФИПИ.",
    "Грубость ошибок, повторы, самоисправления и качественный предел определяет преподаватель по конкретным фрагментам.",
    ...(checked.spokenSource === "estimate" ? ["Ориентир преподавателя по опыту общения. Само выступление не проверено."] :
      textOnly ? ["Диапазон условный. Он предполагает, что текст произнесён полностью в пределах 180 секунд. Связность исполнения и фонетику проверяют по записи."] : []),
    ...(!textOnly && missingEvidence ? ["Часть исходных признаков не подтверждена. Точный результат показан только там, где он не зависит от них."] : []),
    ...(range.total.max - range.total.min >= 3 ? ["Разброс в три балла и более требует ручной сверки."] : []),
    ...(alternatives.length ? ["Альтернативы рассчитаны целиком. При равной сумме и разных баллах критериев выбор остаётся за преподавателем."] : []),
  ];
  if (checked.response === "none") {
    const zero = totals({ k1: exact(0), k2: exact(0), k3: exact(0) });
    return { ...common, ...certainMarks(zero), status: "no_response", range: zero, conditionalTarget: null,
      k1Text: null, k2Text: null, k3LgCeiling: null, limitsForTextOnly: false, ambiguity: false, alternatives: [], limitations: [] };
  }
  if (checked.response === "fragment") {
    return { ...common, ...nullMarks, status: "unavailable", range: null, conditionalTarget: null,
      k1Text: null, k2Text: null, k3LgCeiling: null, limitations: ["Сверьте полный ответ. Доступны только наблюдения по фрагменту."] };
  }
  if (checked.response === "unavailable") {
    const hasTextEvidence = Object.values(diagnostic).some((value) => value !== null) || range.total.min > 0 || range.total.max < 10;
    return { ...common, ...nullMarks, status: "unavailable", range: hasTextEvidence ? range : null,
      conditionalTarget: hasTextEvidence ? range.total.max : null, limitations };
  }
  // A verified K1 zero makes the spoken result invariant even when phonetics has not been reviewed.
  const globalZero = checked.mode === "audio" && range.k1.max === 0;
  if (textOnly && !globalZero) {
    return { ...common, ...nullMarks, status: checked.mode === "typed" ? "provisional" : "needs_review",
      k3: checked.mode === "audio" && range.k3.max === 0 ? 0 : null,
      range, conditionalTarget: range.total.max, limitations };
  }
  return { ...common, ...certainMarks(best), status: checked.needsReview || !complete || missingEvidence || alternatives.length ? "needs_review" : "proposed_complete",
    range, conditionalTarget: complete ? null : range.total.max, limitations };
}
