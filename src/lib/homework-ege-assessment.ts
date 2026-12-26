import { languageReview, groupCounts, ruleHints, type LanguageReview, type Position } from "./ege-language-groups";
import "server-only";
import { newAssessmentVersion } from "./assessment-profiles";
import { z } from "zod";
import { scrubWithMap } from "./ai/check-core";
import { AiError, llmFor, scrub } from "./ai/gateway";
import { modelsFor } from "./ai/models";
import { prompt } from "./ai/prompts";
import { provider } from "./ai/providers";
import { answerPassages } from "./placement/ai-feedback";
import {
  dataIntegrity, type WritingEvidence, ege38Communication, ege38Language, ege38Organization, ege38Result, ege38Rows, ege38Volume,
  type Ege38Condition, type Ege38CriterionId, type Ege38Report,
} from "./ege-writing-38";
import type { WritingFeedback } from "./homework-writing";

const excerpt = z.string().trim().min(1).max(280);
const brief = z.string().trim().min(1).max(650);
const sourceId = z.string().trim().max(24);
const aspectStatus = z.enum(["full", "partial", "missing"]);
const aspect = z.object({
  alternative: z.object({ status: aspectStatus, reason: brief }).optional().catch(undefined),
  status: aspectStatus, source: sourceId.optional(), note: brief, example: z.string().trim().max(280).optional() });
const dataRows = z.array(z.number().int().min(1).max(5));
const occurrence = z.number().int().min(1).max(250);
const assessmentSchema = z.object({
  rules: z.unknown().optional(),
  aspects: z.object({ opening: aspect.extend({ population: aspectStatus }), facts: aspect,
    comparison: aspect.omit({ status: true }).extend({ accuracy: aspectStatus, explanation: aspectStatus }), problem: aspect, conclusion: aspect }),
  dataUse: z.object({ facts: dataRows, comparisons: dataRows }),
  style: z.array(z.object({ kind: z.enum(["rhetorical", "conversational", "informal", "contraction"]), source: sourceId, quote: excerpt, occurrence: occurrence.optional() })).max(12),
  structure: z.object({ intro: z.boolean(), conclusion: z.boolean(), plan: z.boolean(), paragraphs: z.boolean() }),
  organization: z.array(z.object({
    source: sourceId, quote: excerpt, occurrence: occurrence.optional(), note: brief,
    conflict: z.object({ source: sourceId, quote: excerpt, occurrence: occurrence.optional() }).optional(),
    kind: z.enum(["logic", "paragraph", "cohesion", "reference", "numeric_notation"]).optional(),
  })).max(20),
  additionalErrors: z.array(z.object({
    kind: z.enum(["grammar", "vocabulary", "spelling", "punctuation"]), source: sourceId, quote: excerpt,
    occurrence, correction: z.string().max(280), note: z.string().trim().min(1).max(350),
    reclassifySpelling: z.boolean().optional(), rule: z.unknown().optional(),
  })).max(60),
  ranges: z.object({ grammar: z.enum(["adequate", "limited"]), vocabulary: z.enum(["adequate", "limited"]) }),
  rangeEvidence: z.object({ grammar: z.object({ source: sourceId, note: brief }).optional(),
    vocabulary: z.object({ source: sourceId, note: brief }).optional() }).optional(),
  overview: z.object({ summary: brief, priority: z.string().trim().min(1).max(470), learner: z.string().trim().max(450).optional() }),
});
const categoryList = ["grammar", "vocabulary", "spelling", "punctuation", "cohesion"] as const;
const aspectNames = ["Вступление", "2–3 факта из данных", "Сравнение и комментарий", "Проблема и решение", "Мнение в заключении"];
const aspectAdvice = ["Назовите тему проекта, уточните, где и кого опросили, и укажите источник данных.",
  "Назовите 2–3 разных варианта из данных и приведите точные показатели.",
  "Сопоставьте две доли и поясните, почему это сравнение важно для темы проекта.",
  "Покажите, кому и что мешает, кто может помочь и как конкретное действие уменьшит трудность.",
  "Выскажите мнение по вопросу из последнего пункта плана и обоснуйте его."];
const signs = { full: "+", partial: "±", missing: "−" } as const;
const styleNames = { rhetorical: "риторический вопрос", conversational: "разговорный оборот", informal: "неформальная лексика", contraction: "сокращение" } as const;
const maskedPlaceholder = /\[(?:имя|email|телефон)\]/iu;
const normalize = (s: string) => s.trim().replace(/\s+/gu, " ").toLowerCase();
const contraction = /(?:n['’]t|['’](?:m|re|ve|ll|d|s))\b/iu;

export class Ege38AssessmentError extends Error {
  constructor(public reason: "format" | "evidence" | "truncated" | "timeout" | "provider" | "off" | "limit" | "tariff",
    public criterion?: Ege38CriterionId) { super(reason); }
}

function editRange(original: string, corrected: string, offset: number) {
  let first = 0, last = original.length, replacementEnd = corrected.length;
  while (first < last && first < replacementEnd && original[first] === corrected[first]) first++;
  while (first < last && first < replacementEnd && original[last - 1] === corrected[replacementEnd - 1]) {
    last--;
    replacementEnd--;
  }
  return [offset + first, offset + last, corrected.slice(first, replacementEnd)] as const;
}
const editIdentity = (original: string, corrected: string, offset: number) => JSON.stringify(editRange(original, corrected, offset));

export function acceptedEge38Language(original: string, end: number, language: WritingFeedback, begin = 0) {
  const field = language.fields.text;
  const counts = { grammar: 0, vocabulary: 0, spelling: 0, punctuation: 0, cohesion: 0 };
  type Observation = { kind: typeof categoryList[number] | "register"; start: number; end: number; replacement?: string };
  const observations: Observation[] = [], excluded: Observation[] = [];
  if (field?.text !== original) return { counts, observations, excluded };
  const classified = field.spans.flatMap((span) => {
    const kind: Observation["kind"] | undefined = span.kind === "typo" ? "spelling" : span.kind === "collocation" ? "vocabulary"
      : span.kind === "register" && span.countsAsError === false ? "register" : categoryList.find((value) => value === span.kind);
    if (!kind || span.start < begin || span.end > end || (!span.note?.trim() && span.replacement === undefined)) return [];
    const source = original.slice(span.start, span.end);
    const action = span.replacement === undefined ? undefined : editIdentity(source, span.replacement, span.start);
    const observation = { kind, start: span.start, end: span.end, replacement: span.replacement };
    return [{ observation, source, action, countsAsError: span.countsAsError !== false }];
  });
  const exclusionPositions = new Set<string>(), exclusionActions = new Set<string>();
  for (const { observation, action, countsAsError } of classified) {
    if (countsAsError) continue;
    excluded.push(observation);
    exclusionPositions.add(JSON.stringify([observation.kind, observation.start, observation.end]));
    if (action) exclusionActions.add(action);
  }
  const seen = new Set<string>(), samePosition = new Set<string>();
  for (const { observation, source, action, countsAsError } of classified) {
    const { kind, replacement } = observation;
    if (!countsAsError || kind === "register" || (replacement !== undefined && replacement.trim() === source.trim()) ||
        exclusionPositions.has(JSON.stringify([kind, observation.start, observation.end])) ||
        (action && exclusionActions.has(action))) continue;
    const key = JSON.stringify([kind, normalize(source), normalize(replacement ?? "")]);
    const categoryAction = action && kind + action;
    if (categoryAction && samePosition.has(categoryAction)) continue;
    if (!seen.has(key)) counts[kind]++;
    if (categoryAction) samePosition.add(categoryAction);
    seen.add(key);
    observations.push(observation);
  }
  return { counts, observations, excluded };
}

export const ege38ZeroComments = {
  k2: "Организация текста отдельно не оценивалась из-за нулевого результата К1.",
  k3: "Лексика отдельно не оценивалась из-за нулевого результата К1.",
  k4: "Грамматика отдельно не оценивалась из-за нулевого результата К1.",
  k5: "Орфография и пунктуация отдельно не оценивались из-за нулевого результата К1.",
};

export function insufficientEge38(original: string, repeats?: number[], omitHeading?: boolean): Ege38Report | undefined {
  const { words, evaluatedWords, volume } = ege38Volume(original,repeats,omitHeading);
  if (volume !== "short") return;
  return { ...ege38Result({ k1: 0, k2: 0, k3: 0, k4: 0, k5: 0 }), words, evaluatedWords, volume,
    comments: {
      k1: `В тексте ${words} слов. Для оценки задания 38 требуется минимум 180 слов. Доработайте ответ по всем пяти пунктам плана.`,
      ...ege38ZeroComments,
    } };
}

// These are reference values for verification, never evidence of what the pupil wrote.
// Keep row IDs even when shares are equal. No relative factor exists for a zero base.
export function surveyContrasts(rows: { percent: number }[]) {
  return rows.flatMap(({ percent: a }, i) => rows.slice(i + 1).map(({ percent: b }, offset) => {
    const j = i + offset + 2;
    const low = Math.min(a, b), high = Math.max(a, b);
    return {
      rows: a >= b ? [i + 1, j] : [j, i + 1],
      gapPP: Number((high - low).toFixed(6)),
      ratio: low === 0 ? null : Number((high / low).toFixed(4)),
    };
  }));
}

// A relative change has a denominator. An explicitly shown subtraction in
// percent notation instead admits two readings (FIPI 2026, pp. 64 and 71).
export function verifyGap(text: string, shares: number[]) {
  const match = /\b(gap of|difference of|increase of|relative increase of)\s+(\d+(?:\.\d+)?)\s*%\s*\(\s*(\d+(?:\.\d+)?)\s*%\s+(?:versus|vs\.?|to)\s+(\d+(?:\.\d+)?)\s*%\s*\)/iu.exec(text);
  if (!match) return;
  const [,kind,raw,first,second] = match;
  const a = Number(first), b = Number(second);
  if (!shares.includes(a) || !shares.includes(b) || a === b) return;
  const low = Math.min(a,b), gap = Math.abs(a-b);
  if (/increase/iu.test(kind)) {
    if (low === 0 || !/^relative/iu.test(kind)) return;
    if (Math.abs(gap * 100 / low - Number(raw)) > 0.00001)
      return { status:"wrong", advice:`Относительный прирост от базы ${low}% составляет ${Number((gap*100/low).toFixed(2))}%. Сверьте единицу измерения.` } as const;
    return;
  }
  return Math.abs(gap - Number(raw)) < 0.00001
    ? {status:"ambiguous",advice:`The gap is ${raw} percentage points.`} as const
    : {status:"wrong",advice:`Разница между ${a}% и ${b}% составляет ${Number(gap.toFixed(6))} п. п.`} as const;
}

export function ege38AssessmentMessages(original: string, condition: Ege38Condition, language: WritingFeedback, names: (string | null)[], repeats?: number[], omitHeading?: boolean) {
  const { words, evaluatedWords, begin, end, volume, uncertainBoundary } = ege38Volume(original,repeats,omitHeading);
  const rows = ege38Rows(condition);
  if (!rows || volume === "short") return null;
  const raw = original.slice(begin, end);
  const accepted = acceptedEge38Language(original, end, language, begin);
  const answer = scrubWithMap(raw, names).text;
  const forMaskedAnswer = ({ kind, start, end, replacement }: typeof accepted.observations[number]) => {
    const quote = scrub(original.slice(start, end), names);
    const offset = scrub(original.slice(begin, start), names).length;
    return !maskedPlaceholder.test(quote) && answer.slice(offset, offset + quote.length) === quote
      ? [{ kind, quote, start: offset, end: offset + quote.length, replacement: replacement === undefined ? undefined : scrub(replacement, names),
        identity: replacement === undefined ? undefined : editIdentity(quote, replacement, offset),
        contractionOnly: kind === "register" && replacement !== undefined && contraction.test(quote) && !contraction.test(replacement) }] : [];
  };
  const approved = accepted.observations.flatMap(forMaskedAnswer);
  const hidden = accepted.observations.flatMap((entry, i) => entry.kind === "register" || entry.kind === "cohesion" ||
    forMaskedAnswer(entry).length ? [] : [{ kind: entry.kind, start: -1 - i, quote: "Скрытый фрагмент" }]);
  const excluded = accepted.excluded.flatMap(forMaskedAnswer);
  // Keep decimal values and common abbreviations in one passage. Restore the exact text at the same offsets.
  const segmentation = answer.replace(/(?<=\d)\.(?=\d)|\b(?:e\.g\.|i\.e\.)/giu, (match) => match.replace(/\./gu, "·"));
  const passages = new Map<string, { text: string; start: number }>();
  let indexed = "", cursor = 0;
  for (const { id, text: chunk } of answerPassages([segmentation])[0]) {
    const start = segmentation.indexOf(chunk, cursor);
    const text = answer.slice(start, start + chunk.length);
    passages.set(id, { text, start });
    indexed += answer.slice(cursor, start) + `⟦${id}⟧ ` + text;
    cursor = start + text.length;
  }
  // A dependent survey phrase immediately before a numeric fact can be split by a stray full stop.
  const match = /(?:^|\n)[\t ]*according to the ((?:table|(?:pie )?chart|diagram)(?:[ \t]+below)?(?:[,\t ]+when (?:asked|respondents were asked)\b[^.!?\n]{1,140}\p{L})?)\.(?=((?:[\t ]+|[\t ]*\r?\n[\t ]*)\d+(?:[.,]\d+)?[\t ]*%))/iu.exec(answer);
  const digitBoundary = match && match.index + match[0].length;
  const lead = digitBoundary ? [...passages].find(([, { text, start }]) => start + text.length === digitBoundary) : undefined;
  const lastWord = match?.[1].match(/\p{L}+$/u)?.[0];
  const boundary = match && lead && lastWord ? {
    source: lead[0], quote: lastWord + ".", occurrence: 1, correction: lastWord + ",", kind: "punctuation" as const,
    note: "Число продолжает вводную часть. Соедините части предложения запятой.",
    percentEnd: lead[1].start + lead[1].text.length + match[2].length,
  } : undefined;
  const population = condition.text.replace(/\s+/gu, " ").match(/\bsurvey\b[^.!?]{0,180}?\b(?:among|of)\s+([^.!?(]{3,110})/iu)?.[1].trim();
  return { answer, passages, accepted, approved, excluded, hidden, boundary, words, evaluatedWords, volume, uncertainBoundary,
    payload: { variant: condition.variant, assignment: scrub(condition.text, names),
      ...(population ? { population: scrub(population, names) } : {}),
      contrasts: surveyContrasts(rows),
      data: rows.map(({ option, percent }, index) => ({ row: index + 1, option: scrub(option, names), percent })),
      ...(boundary ? { factLeadIn: boundary.source } : {}),
      answer: indexed + answer.slice(cursor), counts: accepted.counts, approved: approved.map(({ kind, quote, start, end }, i) => ({ id: i + 1, kind, quote, start, end })),
      excluded: excluded.map(({ kind, quote, start, end }) => ({ kind, quote, start, end })),
    },
  };
}

function sourceRange(answer: string, quote: string, maxStart: number, occurrence?: number) {
  let start = -quote.length;
  for (let index = 0; index < (occurrence ?? 1); index++) {
    start = answer.indexOf(quote, start + quote.length);
    if (start < 0 || start >= maxStart) return;
  }
  const next = answer.indexOf(quote, start + quote.length);
  if (occurrence === undefined && next >= 0 && next < maxStart) return;
  return { start, end: start + quote.length };
}

const samePassage = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  (a.start <= b.start && a.end >= b.end) || (b.start <= a.start && b.end >= a.end);

export function parseEge38Assessment(value: unknown, input: NonNullable<ReturnType<typeof ege38AssessmentMessages>>): Ege38Report & { review?: LanguageReview; evidence: WritingEvidence } {
  const parsed = assessmentSchema.safeParse(value);
  if (!parsed.success) throw new Ege38AssessmentError("format");
  const draft = parsed.data;
  const { opening, facts, comparison, problem, conclusion } = draft.aspects;
  const hasEvidence = (source?: string) => {
    const text = source && input.passages.get(source)?.text.replace(new RegExp(maskedPlaceholder, "giu"), "");
    return !!text && /[\p{L}\p{N}]/u.test(text);
  };
  for (const { status, source } of [opening, facts, problem, conclusion]) {
    if (status !== "missing" && !hasEvidence(source)) throw new Ege38AssessmentError("evidence", "k1");
  }
  for (const [range, criterion] of [["vocabulary", "k3"], ["grammar", "k4"]] as const) {
    if (draft.ranges[range] === "limited" && !hasEvidence(draft.rangeEvidence?.[range]?.source)) throw new Ege38AssessmentError("evidence", criterion);
  }
  const zetland = /\bzetland(?:ers?|ic)?\b/iu;
  const missingZetland = zetland.test(input.payload.population ?? "") && !zetland.test(input.payload.answer);
  const incompletePopulation = opening.population !== "full" || missingZetland;
  const factRows = new Set(draft.dataUse.facts), comparisonRows = new Set(draft.dataUse.comparisons);
  const tooFewRows = new Set([...factRows, ...comparisonRows]).size < 3;
  const verified = comparison.source ? verifyGap(input.passages.get(comparison.source)?.text ?? "",
    input.payload.data.filter(row=>comparisonRows.has(row.row)).map(row=>row.percent)) : undefined;
  if (verified?.status === "wrong") {
    comparison.accuracy = "partial";
    comparison.note = verified.advice;
    comparison.alternative = undefined;
  } else if (verified?.status === "ambiguous" && comparison.accuracy === "full" && comparison.explanation === "full") {
    comparison.alternative = {status:"partial",reason:"Вычитание верно. Знак % вместо процентных пунктов можно прочитать как неточную единицу. " + verified.advice};
    comparison.example = verified.advice;
  }
  const completeComparison = comparison.accuracy === "full" && comparison.explanation === "full" && comparisonRows.size >= 2;
  const coverageGap = completeComparison && tooFewRows && facts.status === "full" && factRows.size >= 2;
  const comparisonStatus = completeComparison && !coverageGap ? "full" as const
    : comparison.accuracy === "missing" && comparison.explanation === "missing" ? "missing" as const : "partial" as const;
  if (comparisonStatus !== "missing" && !hasEvidence(comparison.source)) throw new Ege38AssessmentError("evidence", "k1");
  const aspects = [
    incompletePopulation && opening.status === "full" ? { ...opening, status: "partial" as const, note: missingZetland
      ? "Тема проекта обозначена. Во вступлении упущено, что опрос проводился в Зетланде."
      : "Тема проекта обозначена. Участники опроса указаны неполно." } : opening,
    facts.status === "full" && factRows.size < 2 ? { ...facts, status: "partial" as const, note: "Указано меньше двух разных фактов из таблицы или диаграммы." } : facts,
    { ...comparison, status: comparisonStatus,
      example: coverageGap ? "Сохраните сравнение и добавьте третий вариант в описание фактов." : comparison.example,
      note: coverageGap
      ? "Сравнение верное. Факты и сравнение вместе охватывают меньше трёх разных вариантов из данных."
      : comparison.note },
    problem, conclusion,
  ];
  function anchor(criterion: Ege38CriterionId, { source, quote, occurrence }: { source: string; quote: string; occurrence?: number }) {
    const passage = input.passages.get(source);
    // The quote can continue into the next part of the original, but it must start within its stated anchor.
    const fragment = passage && input.answer.slice(passage.start, passage.start + passage.text.length + quote.length - 1);
    const range = passage && fragment && !maskedPlaceholder.test(quote) && sourceRange(fragment, quote, passage.text.length, occurrence);
    if (!passage || !range) throw new Ege38AssessmentError("evidence", criterion);
    return { start: range.start + passage.start, end: range.end + passage.start };
  }
  const rules = ruleHints(draft.rules, input.approved.length);
  const positions: Position[] = input.approved.flatMap(({ kind, quote, replacement, start }, i) =>
    kind === "cohesion" || kind === "register" ? [] : [{ kind, quote, start, correction: replacement, rule: rules.get(i + 1) }]);
  const supplemental = new Map<string, typeof draft.additionalErrors[number]>();
  const ranges = input.approved.filter(({ kind }) => kind !== "cohesion")
    .map(({ kind, quote, start, end, identity }) => ({ kind, quote, start, end, identity }));
  const boundaryRange = input.boundary && anchor("k5", input.boundary);
  const reviewedBoundary = boundaryRange && [...input.approved, ...input.excluded].some(({ kind, quote, start, end, replacement }) => {
    const position = boundaryRange.end - 1;
    if (kind !== "punctuation" || start > position || end <= position) return false;
    if (replacement === undefined) return true;
    const [changedStart, changedEnd, inserted] = editRange(quote, replacement, start);
    return changedStart <= position && changedEnd > position && (changedEnd - changedStart === 1 || !inserted.includes("."));
  });
  const additional = input.boundary ? [input.boundary, ...draft.additionalErrors] : draft.additionalErrors;
  for (const candidate of additional) {
    const { kind, quote, correction } = candidate;
    if (quote === correction) continue;
    const criterion = kind === "vocabulary" ? "k3" : kind === "grammar" ? "k4" : "k5";
    if (maskedPlaceholder.test(correction)) throw new Ege38AssessmentError("evidence", criterion);
    const { start, end } = anchor(criterion, candidate);
    const edit = editRange(quote, correction, start);
    if (boundaryRange && edit[0] === boundaryRange.end - 1 && edit[1] === boundaryRange.end && !/[\p{L}\p{N}]/u.test(edit[2]) &&
        (candidate !== input.boundary || reviewedBoundary)) continue;
    const identity = JSON.stringify(edit);
    if (input.excluded.some((range) => range.identity === identity ||
        (range.kind === kind && range.start === start && range.end === end))) continue;
    if (ranges.some((range) => range.kind === kind &&
        (range.identity === identity || (range.start === start && range.end === end)))) continue;
    const spelling = "reclassifySpelling" in candidate && candidate.reclassifySpelling && kind === "vocabulary"
      ? ranges.find((range) => range.kind === "spelling" && range.start === start && range.end <= end)
      : undefined;
    const key = JSON.stringify([kind, normalize(quote), normalize(correction)]);
    if (spelling) {
      const index = positions.findIndex(p => p.kind === "spelling" && p.start === spelling.start);
      if (index >= 0) positions.splice(index, 1);
      ranges.splice(ranges.indexOf(spelling), 1);
    }
    const rule = "rule" in candidate && typeof candidate.rule === "string" ? candidate.rule.trim().slice(0, 140) : undefined;
    positions.push({ kind, quote, start, correction, rule });
    ranges.push({ kind, quote, start, end, identity });
    if (!supplemental.has(key)) supplemental.set(key, candidate);
  }
  const review = languageReview([...positions, ...input.hidden], draft.ranges);
  const counts = { ...groupCounts(review)!, cohesion: input.accepted.counts.cohesion };
  const language = ege38Language(counts.grammar, counts.vocabulary, counts.spelling, counts.punctuation, draft.ranges, !!newAssessmentVersion("writing38"));
  const reviewedCohesion = [...input.approved, ...input.excluded].filter(({ kind }) => kind === "cohesion");
  const organization = new Map(draft.organization.flatMap((entry) => {
    const { kind } = entry;
    const range = anchor("k2", entry);
    if (entry.conflict) {
      const other = anchor("k2", entry.conflict);
      if (range.start === other.start || entry.kind !== "logic") throw new Ege38AssessmentError("evidence", "k2");
    }
    if (boundaryRange && input.boundary && entry.source === input.boundary.source && (kind === "logic" || kind === "cohesion" || !kind) &&
        range.start < boundaryRange.end && range.end >= boundaryRange.end && range.end <= input.boundary.percentEnd) return [];
    return (!kind || kind === "cohesion") && reviewedCohesion.some((known) => samePassage(range, known))
      ? [] : [[JSON.stringify([range, kind]), entry] as const];
  }));
  const organizationCount = organization.size + counts.cohesion;
  const style = draft.style.filter((entry) => {
    const { kind } = entry;
    const range = anchor("k1", entry);
    if (kind === "contraction" && /^needn['’]t$/iu.test(entry.quote.trim())) return false;
    return !input.excluded.some((span) => span.kind === "register" && samePassage(span, range) &&
      (span.contractionOnly ? kind === "contraction" : span.start === range.start));
  });
  // A defensible alternative is a second interpretation of the same words,
  // never a way to undo a confirmed arithmetic or coverage defect.
  const rank = {full:2,partial:1,missing:0};
  for (const [i,a] of aspects.entries()) {
    if (!a.alternative) continue;
    if (!hasEvidence(a.source) || (i === 0 && incompletePopulation) || (i === 1 && factRows.size < 2) ||
        (i === 2 && (coverageGap || comparisonRows.size < 2 || verified?.status === "wrong")) || a.status === a.alternative.status) {
      a.alternative = undefined;
    } else if (rank[a.alternative.status] > rank[a.status]) {
      const previous = {status:a.status,reason:a.note};
      a.status = a.alternative.status;
      a.note = a.alternative.reason;
      a.example = undefined;
      a.alternative = previous;
    }
  }
  const independent = {
    k1: ege38Communication(aspects.map(({ status }) => status), new Set(style.map(({ kind }) => kind)).size),
    k2: ege38Organization(organizationCount, draft.structure), k3: language.k3, k4: language.k4, k5: language.k5,
  };
  const marks = ege38Result(independent);
  const compact = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
  const statusText = { full: "раскрыт", partial: "раскрыт частично", missing: "отсутствует" } as const;
  const aspectComments = aspects.map(({ status, note, example }, index) => {
    const revision = index === 0 && missingZetland ? "Укажите место опроса, например «among schoolchildren in Zetland»." : example || aspectAdvice[index];
    return `Аспект ${index + 1} · ${aspectNames[index]} · ${signs[status]} ${statusText[status]}\n${compact(note, 210)}${status !== "full" ? `\nКак доработать · ${compact(revision, 128)}` : example ? `\nМожно усилить · на балл не влияет\n${compact(example, 115)}` : ""}`;
  });
  const styleTypes = [...new Set(style.map(({ kind }) => styleNames[kind]))];
  const structure = draft.structure;
  const notes = [...supplemental.values()];
  function languageExamples(kinds: (typeof notes[number]["kind"])[]) {
    const proposals = review.entries.flatMap(({ kind, quote, correction, start }) => {
      if (kind === "pronunciation" || !kinds.includes(kind) || start < 0 || correction === undefined || maskedPlaceholder.test(correction)) return [];
      const note = notes.find(n => n.quote === quote && n.correction === correction)?.note ?? "";
      return [{ quote, correction, note }];
    });
    const unique = [...new Map(proposals.map((entry) => [JSON.stringify([entry.quote, entry.correction]), entry])).values()];
    return unique.length ? "\nЧто доработать\n" + unique.slice(0, 2).map(({ quote, correction, note }) =>
      `«${compact(quote, 160)}» → ${correction ? `«${compact(correction, 160)}»` : "удалить фрагмент"}${note ? `. ${note}` : ""}`).join("\n") : "";
  }
  const comments: Ege38Report["comments"] = {
    k1: compact([...aspectComments, `Аспект 6 · Нейтральный стиль · ${styleTypes.length ? "±" : "+"}\n${styleTypes.length
      ? `Отмечены ${styleTypes.join(", ")}, например «${compact(style[0].quote, 90)}». Переформулируйте этот фрагмент нейтрально.` : "Нарушений нейтрального стиля не выявлено."}`].join("\n\n"), 2500),
    k2: compact([
      "Что проверялось · логика, план, абзацы и средства связи.",
      `Вступление ${structure.intro ? "есть" : "отсутствует"}, заключение ${structure.conclusion ? "есть" : "отсутствует"}.`,
      `План ${structure.plan ? "прослеживается" : "не соблюдён"}. Деление на абзацы ${structure.paragraphs ? "есть" : "отсутствует"}.`,
      organizationCount ? `Учтено замечаний по организации · ${organizationCount}.` : "Дополнительных замечаний по логике, делению на абзацы и связкам не выявлено.",
      ...[...organization.values()].slice(0, 4).map(({ quote, note, conflict }) => `«${quote}»${conflict ? " и «" + conflict.quote + "»" : ""} · ${note}`),
      ...(counts.cohesion ? [`Учтены замечания по связности из языковой проверки · ${counts.cohesion}.`] : []),
    ].join("\n"), 2500),
    k3: `Что проверялось · точность словоупотребления и словарный запас.\nСловарный запас ${draft.ranges.vocabulary === "adequate" ? "соответствует уровню задания" : "ограничен"}. Учтено лексических ошибок · ${counts.vocabulary}.` +
      (draft.ranges.vocabulary === "limited" ? `\n${draft.rangeEvidence?.vocabulary?.note}` : "") + languageExamples(["vocabulary"]),
    k4: `Что проверялось · точность и разнообразие грамматических конструкций.\nДиапазон конструкций ${draft.ranges.grammar === "adequate" ? "соответствует уровню задания" : "ограничен"}. Учтено грамматических ошибок · ${counts.grammar}.` +
      (draft.ranges.grammar === "limited" ? `\n${draft.rangeEvidence?.grammar?.note}` : "") + languageExamples(["grammar"]),
    k5: `Что проверялось · написание слов и знаки препинания.\nУчтено орфографических замечаний: ${counts.spelling}. Пунктуационных: ${counts.punctuation}.` + languageExamples(["spelling", "punctuation"]),
  };
  const evidence: WritingEvidence = {
    aspects: aspects.map(({status, source, note, alternative}) => ({
      status, note,
      quote: source && hasEvidence(source) && !maskedPlaceholder.test(input.passages.get(source)!.text) ? input.passages.get(source)?.text : undefined,
      alternative,
    })),
    styleTypes: styleTypes.length,
    dataWarning: dataIntegrity(input.payload.data, input.payload.assignment),
    otherMarks: {k2: independent.k2, k3: independent.k3, k4: independent.k4, k5: independent.k5},
    diagnostics: comments,
  };
  return { ...marks, evidence, ...(review.entries.length ? { review } : {}), comments: marks.marks.k1 === 0 ? { ...comments, ...ege38ZeroComments } : comments,
    words: input.words, evaluatedWords: input.evaluatedWords, volume: input.volume, uncertainBoundary: input.uncertainBoundary,
    overview: marks.marks.k1 === 0 ? "Начните с коммуникативной задачи. Доработайте пункты плана, отмеченные в К1." : [
      compact(draft.overview.summary, 340), `Рекомендация\n${compact(draft.overview.priority, 320)}`,
      draft.overview.learner && `Individual feedback\n${draft.overview.learner}`,
    ].filter(Boolean).join("\n\n"),
    ...(language.ambiguity && marks.marks.k1 > 0 ? { ambiguity: language.ambiguity } : {}),
  };
}

export async function assessHomeworkEge38(original: string, condition: Ege38Condition, language: WritingFeedback,
  teacherId: string, names: (string | null)[], repeats?: number[], omitHeading?: boolean): Promise<Ege38Report> {
  const short = insufficientEge38(original,repeats,omitHeading);
  if (short) return short;
  const input = ege38AssessmentMessages(original, condition, language, names,repeats,omitHeading);
  if (!input) throw new Error("incomplete condition");
  if (provider() === "mock") {
    if (process.env.NODE_ENV === "production") throw new Ege38AssessmentError("off");
    const sample = [...input.passages].find(([, { text }]) => /[\p{L}\p{N}]/u.test(text))?.[0] ?? "";
    const row = { status: "full", source: sample, note: "Синтетический разбор аспекта." };
    return parseEge38Assessment({
      aspects: { opening: { ...row, population: "full" }, facts: row, comparison: { ...row, accuracy: "full", explanation: "full" }, problem: row, conclusion: row },
      dataUse: { facts: [1, 2, 3], comparisons: [4, 5] },
      style: [], structure: { intro: true, conclusion: true, plan: true, paragraphs: true }, organization: [],
      additionalErrors: [], ranges: { grammar: "adequate", vocabulary: "adequate" },
      overview: { summary: "Синтетическое резюме.", priority: "Сверьте с требованиями задания." },
    }, input);
  }
  const model = modelsFor("check")[0];
  const jsonMode = /(?:^|\/)deepseek-v4\.1-flash\/latest(?:#|$)/iu.test(model);
  const result = await llmFor("check", { userId: teacherId, teacherId })(model, [
    { role: "system", content: prompt("homework-ege-38") },
    { role: "user", content: JSON.stringify(input.payload) },
  ], { json: true, jsonMode, maxTokens: 3000, timeoutMs: 35_000, temperature: 0, reasoning: "none", dataLogging: false }).catch((error: unknown) => {
    if (error instanceof AiError && error.code !== "fail") throw new Ege38AssessmentError(error.code);
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) throw new Ege38AssessmentError("timeout");
    throw new Ege38AssessmentError("provider");
  });
  if (result.incomplete) throw new Ege38AssessmentError(result.incomplete === "truncated" ? "truncated" : "provider");
  let value: unknown;
  try {
    // Providers can add Markdown around a single object even in JSON mode.
    const start = result.text.indexOf("{"), end = result.text.lastIndexOf("}");
    value = JSON.parse(start >= 0 ? result.text.slice(start, end + 1) : "");
  } catch {
    throw new Ege38AssessmentError("format");
  }
  return parseEge38Assessment(value, input);
}
