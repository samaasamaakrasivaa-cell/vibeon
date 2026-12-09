import "server-only";
import { z } from "zod";
import { scrubWithMap } from "./ai/check-core";
import { AiError, llmFor, scrub } from "./ai/gateway";
import { modelsFor } from "./ai/models";
import { prompt } from "./ai/prompts";
import { provider } from "./ai/providers";
import { answerPassages } from "./placement/ai-feedback";
import {
  ege38Communication, ege38Criteria, ege38Language, ege38Organization, ege38Result, ege38Rows, ege38Volume,
  type Ege38Condition, type Ege38CriterionId, type Ege38Report,
} from "./ege-writing-38";
import type { WritingFeedback } from "./homework-writing";

const excerpt = z.string().trim().min(1).max(280);
const brief = z.string().trim().min(1).max(650);
const sourceId = z.string().trim().max(24);
const comment = z.object({ text: brief, sources: z.array(sourceId) });
const occurrence = z.number().int().min(1).max(250);
const assessmentSchema = z.object({
  aspects: z.array(z.object({ status: z.enum(["full", "partial", "missing"]), source: sourceId, note: brief })).length(5),
  style: z.array(z.object({ kind: z.enum(["rhetorical", "conversational", "informal", "contraction"]), source: sourceId, quote: excerpt, occurrence: occurrence.optional() })).max(12),
  structure: z.object({ intro: z.boolean(), conclusion: z.boolean(), plan: z.boolean(), paragraphs: z.boolean() }),
  organization: z.array(z.object({
    source: sourceId, quote: excerpt, occurrence: occurrence.optional(), note: brief,
    kind: z.enum(["logic", "paragraph", "cohesion", "reference", "numeric_notation"]).optional(),
  })).max(20),
  additionalErrors: z.array(z.object({
    kind: z.enum(["grammar", "vocabulary", "spelling", "punctuation"]), source: sourceId, quote: excerpt,
    occurrence, correction: z.string().max(280), note: z.string().trim().min(1).max(350),
    reclassifySpelling: z.boolean().optional(),
  })).max(60),
  ranges: z.object({ grammar: z.enum(["adequate", "limited"]), vocabulary: z.enum(["adequate", "limited"]) }),
  comments: z.object({ k1: comment, k2: comment, k3: comment, k4: comment, k5: comment }),
});
const categoryList = ["grammar", "vocabulary", "spelling", "punctuation", "cohesion"] as const;
const maskedPlaceholder = /\[(?:имя|email|телефон)\]/iu;
const normalize = (s: string) => s.trim().replace(/\s+/gu, " ").toLowerCase();
const contraction = /(?:n['’]t|['’](?:m|re|ve|ll|d|s))\b/iu;
function displayQuote(text?: string) {
  const quote = text?.replace(new RegExp(maskedPlaceholder, "giu"), "[…]").trim();
  if (!quote || !/[\p{L}\p{N}]/u.test(quote)) return;
  return quote.length <= 280 ? quote : `${quote.slice(0, 279).trimEnd()}…`;
}

export class Ege38AssessmentError extends Error {
  constructor(public reason: "format" | "evidence" | "truncated" | "timeout" | "provider" | "off" | "limit" | "tariff",
    public criterion?: Ege38CriterionId) { super(reason); }
}

function editIdentity(original: string, corrected: string, offset: number) {
  let first = 0, last = original.length, replacementEnd = corrected.length;
  while (first < last && first < replacementEnd && original[first] === corrected[first]) first++;
  while (first < last && first < replacementEnd && original[last - 1] === corrected[replacementEnd - 1]) {
    last--;
    replacementEnd--;
  }
  return JSON.stringify([offset + first, offset + last, corrected.slice(first, replacementEnd)]);
}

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
    if (!seen.has(key) && (!categoryAction || !samePosition.has(categoryAction))) counts[kind]++;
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

export function insufficientEge38(original: string): Ege38Report | undefined {
  const { words, evaluatedWords, volume } = ege38Volume(original);
  if (volume !== "short") return;
  return { ...ege38Result({ k1: 0, k2: 0, k3: 0, k4: 0, k5: 0 }), words, evaluatedWords, volume,
    comments: {
      k1: `В тексте ${words} слов. Для оценки задания 38 требуется минимум 180 слов. Доработайте ответ по всем пяти пунктам плана.`,
      ...ege38ZeroComments,
    } };
}

export function ege38AssessmentMessages(original: string, condition: Ege38Condition, language: WritingFeedback, names: (string | null)[]) {
  const { words, evaluatedWords, begin, end, volume, uncertainBoundary } = ege38Volume(original);
  const rows = ege38Rows(condition);
  if (!rows || volume === "short") return null;
  const raw = original.slice(begin, end);
  const accepted = acceptedEge38Language(original, end, language, begin);
  const answer = scrubWithMap(raw, names).text;
  const forMaskedAnswer = ({ kind, start, end, replacement }: typeof accepted.observations[number]) => {
    const quote = scrub(original.slice(start, end), names);
    const offset = scrub(original.slice(begin, start), names).length;
    return !maskedPlaceholder.test(quote) && answer.slice(offset, offset + quote.length) === quote
      ? [{ kind, quote, start: offset, end: offset + quote.length,
        identity: replacement === undefined ? undefined : editIdentity(quote, replacement, offset),
        contractionOnly: kind === "register" && replacement !== undefined && contraction.test(quote) && !contraction.test(replacement) }] : [];
  };
  const approved = accepted.observations.flatMap(forMaskedAnswer);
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
  return { passages, accepted, approved, excluded, words, evaluatedWords, volume, uncertainBoundary,
    payload: { variant: condition.variant, assignment: scrub(condition.text, names),
      data: rows.map(({ option, percent }) => ({ option: scrub(option, names), percent })),
      answer: indexed + answer.slice(cursor), counts: accepted.counts, approved: approved.map(({ kind, quote, start, end }) => ({ kind, quote, start, end })),
      excluded: excluded.map(({ kind, quote, start, end }) => ({ kind, quote, start, end })),
    },
  };
}

function sourceRange(answer: string, quote: string, occurrence?: number) {
  let start = -quote.length;
  for (let index = 0; index < (occurrence ?? 1); index++) {
    start = answer.indexOf(quote, start + quote.length);
    if (start < 0) return;
  }
  if (occurrence === undefined && answer.indexOf(quote, start + quote.length) !== -1)
    return;
  return { start, end: start + quote.length };
}

const samePassage = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  (a.start <= b.start && a.end >= b.end) || (b.start <= a.start && b.end >= a.end);

export function parseEge38Assessment(value: unknown, input: NonNullable<ReturnType<typeof ege38AssessmentMessages>>): Ege38Report {
  const parsed = assessmentSchema.safeParse(value);
  if (!parsed.success) throw new Ege38AssessmentError("format");
  const draft = parsed.data;
  const quoteFor = (id: string) => displayQuote(input.passages.get(id)?.text);
  const aspectQuotes = draft.aspects.map(({ status, source }) => {
    if (status === "missing") return undefined;
    const quote = quoteFor(source);
    if (!quote) throw new Ege38AssessmentError("evidence", "k1");
    return quote;
  });
  const quotesFor = (criterion: Ege38CriterionId) => Array.from(new Set(draft.comments[criterion].sources.flatMap((id) => quoteFor(id) ?? []))).slice(0, 3);
  for (const criterion of ["k3", "k4"] as const) {
    if (!quotesFor(criterion).length) throw new Ege38AssessmentError("evidence", criterion);
  }
  function anchor(criterion: Ege38CriterionId, { source, quote, occurrence }: { source: string; quote: string; occurrence?: number }) {
    const passage = input.passages.get(source);
    const range = passage && !maskedPlaceholder.test(quote) && sourceRange(passage.text, quote, occurrence);
    if (!passage || !range) throw new Ege38AssessmentError("evidence", criterion);
    return { start: range.start + passage.start, end: range.end + passage.start };
  }
  const counts = { ...input.accepted.counts };
  const supplemental = new Map<string, typeof draft.additionalErrors[number]>();
  const ranges = input.approved.filter(({ kind }) => kind !== "cohesion")
    .map(({ kind, quote, start, end, identity }) => ({ kind, quote, start, end, identity }));
  for (const candidate of draft.additionalErrors) {
    const { kind, quote, correction } = candidate;
    if (quote === correction) continue;
    const criterion = kind === "vocabulary" ? "k3" : kind === "grammar" ? "k4" : "k5";
    if (maskedPlaceholder.test(correction)) throw new Ege38AssessmentError("evidence", criterion);
    const { start, end } = anchor(criterion, candidate);
    const identity = editIdentity(quote, correction, start);
    if (input.excluded.some((range) => range.identity === identity ||
        (range.kind === kind && range.start === start && range.end === end))) continue;
    if (ranges.some((range) => range.kind === kind &&
        (range.identity === identity || (range.start === start && range.end === end)))) continue;
    const spelling = candidate.reclassifySpelling && kind === "vocabulary"
      ? ranges.find((range) => range.kind === "spelling" && range.start === start && range.end <= end)
      : undefined;
    const key = JSON.stringify([kind, normalize(quote), normalize(correction)]);
    if (!supplemental.has(key)) {
      counts[kind]++;
      if (spelling) {
        counts.spelling = Math.max(0, counts.spelling - 1);
        for (let i = ranges.length - 1; i >= 0; i--)
          if (ranges[i].kind === "spelling" && normalize(ranges[i].quote) === normalize(spelling.quote)) ranges.splice(i, 1);
      }
      supplemental.set(key, candidate);
      ranges.push({ kind, quote, start, end, identity });
    }
  }
  const language = ege38Language(counts.grammar, counts.vocabulary, counts.spelling, counts.punctuation, draft.ranges);
  const reviewedCohesion = [...input.approved, ...input.excluded].filter(({ kind }) => kind === "cohesion");
  const organization = new Set(draft.organization.flatMap((entry) => {
    const { kind } = entry;
    const range = anchor("k2", entry);
    return (!kind || kind === "cohesion") && reviewedCohesion.some((known) => samePassage(range, known))
      ? [] : [JSON.stringify([range, kind])];
  })).size + counts.cohesion;
  const style = draft.style.filter((entry) => {
    const { kind } = entry;
    const range = anchor("k1", entry);
    return !input.excluded.some((span) => span.kind === "register" && samePassage(span, range) &&
      (span.contractionOnly ? kind === "contraction" : span.start === range.start));
  });
  const marks = ege38Result({
    k1: ege38Communication(draft.aspects.map(({ status }) => status), new Set(style.map(({ kind }) => kind)).size),
    k2: ege38Organization(organization, draft.structure), k3: language.k3, k4: language.k4, k5: language.k5,
  });
  const comments = Object.fromEntries(ege38Criteria.map(({ id }) => {
    const { text } = draft.comments[id];
    const quotes = quotesFor(id);
    return [id, text + (quotes.length ? "\nПримеры из ответа: " + quotes.map((quote) => `«${quote}»`).join(", ") + "." : "")];
  })) as Ege38Report["comments"];
  const aspects = draft.aspects.map(({ note }, index) => {
    const quote = aspectQuotes[index];
    return `${index + 1}. ${note}${quote ? ` «${quote}»` : ""}`;
  }).join("\n");
  comments.k1 = `${draft.comments.k1.text}\n${aspects}`.slice(0, 2500);
  comments.k5 += `\nУчтено орфографических замечаний: ${counts.spelling}. Пунктуационных: ${counts.punctuation}.`;
  for (const [criterion, kinds] of [["k3", ["vocabulary"]], ["k4", ["grammar"]], ["k5", ["spelling", "punctuation"]]] as const) {
    const notes = [...supplemental.values()].filter(({ kind }) => (kinds as readonly string[]).includes(kind));
    if (notes.length) comments[criterion] = [comments[criterion], "Дополнительно при оценивании:",
      ...notes.slice(0, 3).map(({ quote, correction, note }) => `«${quote}» → «${correction}». ${note}`)].join("\n").slice(0, 2500);
  }
  return { ...marks, comments: marks.marks.k1 === 0 ? { ...comments, ...ege38ZeroComments } : comments,
    words: input.words, evaluatedWords: input.evaluatedWords, volume: input.volume, uncertainBoundary: input.uncertainBoundary,
    ...(language.ambiguity && marks.marks.k1 > 0 ? { ambiguity: language.ambiguity } : {}),
  };
}

export async function assessHomeworkEge38(original: string, condition: Ege38Condition, language: WritingFeedback,
  teacherId: string, names: (string | null)[]): Promise<Ege38Report> {
  const short = insufficientEge38(original);
  if (short) return short;
  const input = ege38AssessmentMessages(original, condition, language, names);
  if (!input) throw new Error("incomplete condition");
  if (provider() === "mock") {
    if (process.env.NODE_ENV === "production") throw new Ege38AssessmentError("off");
    const sample = [...input.passages].find(([, { text }]) => displayQuote(text))?.[0] ?? "";
    const row = { text: "Синтетический разбор. Сверьте пример с требованиями задания.", sources: [sample] };
    return parseEge38Assessment({
      aspects: Array.from({ length: 5 }, () => ({ status: "full", source: sample, note: "Синтетический аспект." })),
      style: [], structure: { intro: true, conclusion: true, plan: true, paragraphs: true }, organization: [],
      additionalErrors: [], ranges: { grammar: "adequate", vocabulary: "adequate" }, comments: { k1: row, k2: row, k3: row, k4: row, k5: row },
    }, input);
  }
  const result = await llmFor("check", { userId: teacherId, teacherId })(modelsFor("check")[0], [
    { role: "system", content: prompt("homework-ege-38") },
    { role: "user", content: JSON.stringify(input.payload) },
  ], { json: true, maxTokens: 3000, timeoutMs: 35_000, temperature: 0, reasoning: "none", dataLogging: false }).catch((error: unknown) => {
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
