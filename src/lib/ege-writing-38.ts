import type { LanguageReview } from "./ege-language-groups";
import { z } from "zod";
import { parseWriting38Prompt } from "./ege-prompt-structure";

export const ege38Criteria = [
  { id: "k1", label: "Решение коммуникативной задачи", max: 3 },
  { id: "k2", label: "Организация текста", max: 3 },
  { id: "k3", label: "Лексика", max: 3 },
  { id: "k4", label: "Грамматика", max: 3 },
  { id: "k5", label: "Орфография и пунктуация", max: 2 },
] as const;
export type Ege38CriterionId = typeof ege38Criteria[number]["id"];
export const ege38Marks = z.object({
  k1: z.number().int().min(0).max(3), k2: z.number().int().min(0).max(3),
  k3: z.number().int().min(0).max(3), k4: z.number().int().min(0).max(3), k5: z.number().int().min(0).max(2),
});
const optionalComment = z.string().trim().max(2500);
const requiredComment = optionalComment.min(1);
export const ege38Comments = z.object({ k1: requiredComment, k2: requiredComment, k3: requiredComment, k4: requiredComment, k5: requiredComment });
export const ege38ManualComments = z.object({
  k1: optionalComment.default(""), k2: optionalComment.default(""), k3: optionalComment.default(""),
  k4: optionalComment.default(""), k5: optionalComment.default(""),
});
export const ege38Overview = z.string().trim().max(1200);
export type Ege38Mark = z.infer<typeof ege38Marks>;
export const ege38Condition = z.object({
  variant: z.enum(["38.1", "38.2"]),
  text: z.string().trim().min(40).max(6500),
  data: z.string().trim().max(2500),
});
export type Ege38Condition = z.infer<typeof ege38Condition>;
export type Ege38Report = {
  assessmentVersion?: "v1.3";
  marks: Ege38Mark;
  comments: z.infer<typeof ege38Comments>;
  total: number;
  words: number;
  evaluatedWords: number;
  volume: "whole" | "short" | "truncated";
  uncertainBoundary?: boolean;
  omitHeading?: boolean;
  ambiguity?: string;
  publishedAt?: string;
  manual?: boolean;
  overview?: string;
};
export type Ege38Draft = Ege38Report & { repeats?: number[]; evidence?: WritingEvidence; review?: LanguageReview; id: string; condition: Ege38Condition; conditionBinding?: string; method?: string };
export const ege38Rules = "fipi-2027-v1";
export const ege38AssessmentMethod = "fipi-2027-assessment-v5";
export const masterWritingMethod = "fipi-2027-assessment-v6";
export const ege38Materials = "https://doc.fipi.ru/ege/dlya-predmetnyh-komissiy-subektov-rf/2026/angl_yaz_pch_mr_ege_2026.pdf";

export function ege38NamedVariants(text: string, includeTaskLabel = true) {
  const marker = includeTaskLabel ? /^\s*(?:(?:task|задание)\s+)?(38\.[12])(?:\s|[.:)]|$)/gimu
    : /^\s*(38\.[12])(?:\s|[.:)]|$)/gmu;
  // The official spread can have the other variant's heading midway through the same extracted line.
  const adjoining = /[\t ]{5,}(38\.[12])\s+(?=(?:imagine|you\s+are\s+doing)\b)/giu;
  return new Set([...text.matchAll(marker), ...text.matchAll(adjoining)].map((match) => match[1]));
}

export const ege38TableReference = /\b(?:see\s+the\s+table|(?:the\s+)?table\s+below)\b/iu;
export const ege38ChartReference = /\b(?:see\s+the\s+(?:pie\s+)?(?:chart|diagram)|(?:pie\s+)?(?:chart|diagram)\s+below)\b/iu;

export function inspectEge38Condition({ text, data, variant }: { text: string; data: string; variant: string },
  { allowLegacyVariant = false }: { allowLegacyVariant?: boolean } = {}) {
  const { introduction, validQuestion, validPlan } = parseWriting38Prompt(text);
  const variants = ege38NamedVariants(text, !allowLegacyVariant);
  const lines = data.split(/\r?\n/u).filter((line) => line.trim());
  const rows = lines.map((line) => {
    const match = line.trim().match(/^(.{1,160}?)\s*(?:[—–:|]|\s-)\s*(\d{1,3}(?:[.,]\d+)?)\s*%$/u);
    return match ? { option: match[1].trim(), percent: Number(match[2].replace(",", ".")) } : null;
  });
  const validRow = (row: typeof rows[number]): row is NonNullable<typeof row> => !!row?.option && row.percent <= 100;
  const parsed = rows.filter(validRow);
  const invalidRow = rows.findIndex((row) => !validRow(row)) + 1;
  const mentionsTable = ege38TableReference.test(introduction), mentionsChart = ege38ChartReference.test(introduction);
  const referenceVariant = mentionsTable === mentionsChart ? undefined : mentionsTable ? "38.1" : "38.2";
  const conflictingVariant = variants.size ? variants.size !== 1 || !variants.has(variant)
    : !allowLegacyVariant && !!referenceVariant && referenceVariant !== variant;
  const variantIssue = !ege38Condition.shape.variant.safeParse(variant).success ? "missing"
    : conflictingVariant ? "conflict" : undefined;
  const textIssue = !ege38Condition.shape.text.safeParse(text).success ? "missing"
    : !/\bproject on\s+\S/iu.test(introduction) || !/\bsurvey\b[^.!?]{0,180}\b(?:among|of)\s+[^.!?]{3,110}/iu.test(introduction) ? "context"
    : !validQuestion ? "question" : !validPlan ? "plan" : undefined;
  const dataIssue = parsed.length !== lines.length ? "format"
    : new Set(parsed.map(({ option }) => option.toLowerCase())).size !== parsed.length ? "duplicate"
    : !ege38Condition.shape.data.safeParse(data).success ? "length" : parsed.length !== 5 ? "count" : undefined;
  return { variantIssue, textIssue, dataIssue, rowCount: parsed.length, invalidRow, rows: parsed };
}

export function ege38Rows(condition: Ege38Condition) {
  const { rows, variantIssue, textIssue, dataIssue } = inspectEge38Condition(condition, { allowLegacyVariant: true });
  return variantIssue || textIssue || dataIssue ? null : rows;
}

const independentZero: Ege38Mark = { k1: 0, k2: 0, k3: 0, k4: 0, k5: 0 };
export function ege38Result(marks: Ege38Mark) {
  const effective = marks.k1 === 0 ? independentZero : marks;
  return { marks: effective, total: ege38Criteria.reduce((sum, { id }) => sum + effective[id], 0) };
}

const words = /\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?(?:[ \u00a0\u202f]*%)?|\d+(?:[.,]\d+)?(?:[ \u00a0\u202f]*%)?|[\p{L}\p{M}][\p{L}\p{M}\d]*(?:(?:['’\-\u2010\u2011]|[ \u00a0]*\/[ \u00a0]*)[\p{L}\p{M}\d]+)*/gu;
const wordTokens = (text: string) => [...text.matchAll(words)];

const abbreviations = /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|St|No|vs)\.|\b(?:e\.g|i\.e|[A-Z])\.)$/iu;

// Give the teacher the original positions. Only explicitly selected adjacent
// repetitions can be excluded. Retain the first word and every source offset.
export function adjacentRepeats(text: string) {
  const tokens = wordTokens(text);
  return tokens.filter((token,i) => i > 0 && token[0].toLowerCase() === tokens[i-1][0].toLowerCase() &&
    /^\s+$/u.test(text.slice(tokens[i-1].index + tokens[i-1][0].length,token.index)));
}

// A short isolated first line can also be the first part of a sentence.
// Only a teacher may classify an unmarked line as a heading.
export function headingCandidate(original: string) {
  return original.match(/^[ \t]*[^\r\n]{1,160}\r?\n[\t ]*\r?\n/u)?.[0];
}

export function ege38Volume(original: string, repeats: number[] = [], omitHeading?: boolean) {
  const title = original.match(/^\s*(?:#{1,6}\s+[^\r\n]+|(?:Title|My project)\s*(?::[^\r\n]+)?)\r?\n[\t ]*\r?\n/iu);
  const begin = (omitHeading == null ? title?.[0] : omitHeading ? headingCandidate(original) ?? title?.[0] : undefined)?.length ?? 0;
  const text = original.slice(begin);
  const selected = new Set(repeats);
  const omit = new Set(repeats.length ? adjacentRepeats(text).map(t=>t.index).filter(i=>selected.has(begin+i)) : []);
  const tokens = wordTokens(text).filter(t=>!omit.has(t.index));
  const total = tokens.length;
  if (total < 180) return { words: total, evaluatedWords: 0, begin, end: begin, volume: "short" as const };
  if (total <= 275) return { words: total, evaluatedWords: total, begin, end: original.length, volume: "whole" as const };
  // FIPI's expert guide explains the 250-word boundary at the level of sentences.
  const breaks = new Set([0, text.length, ...[...new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)]
    .map(({ index, segment }) => index + segment.length)]);
  // ICU requires a capital after some periods. Learner capitalization must not move this boundary.
  for (const match of text.matchAll(/([!?]+|\.(?!\.))["'”’)]*\s+(?=[\p{L}\p{N}])/gu)) breaks.add(match.index + match[0].length);
  const word = tokens[249];
  const boundaries = [...breaks].filter((position) => position === 0 || position === text.length ||
    !abbreviations.test(text.slice(Math.max(0, position - 24), position).trimEnd()) &&
    !(/\betc\.\s*$/iu.test(text.slice(Math.max(0, position - 12), position)) && /^\p{Ll}/u.test(text.slice(position))))
    .sort((a, b) => a - b);
  const next = boundaries.findIndex((position) => position > word.index);
  const sentenceEnd = boundaries[next] ?? text.length;
  const proposed = tokens.filter(t => t.index >= word.index && t.index < sentenceEnd).length <= 3 ? sentenceEnd : boundaries[next - 1] ?? 0;
  // If no safe sentence boundary precedes the cut, use the direct demo rule and ask the teacher to verify it.
  const uncertainBoundary = proposed === 0;
  const end = uncertainBoundary ? tokens[250].index : proposed;
  return { words: total, evaluatedWords: tokens.filter(t=>t.index<end).length, begin, end: begin + end,
    volume: "truncated" as const, uncertainBoundary };
}

type Aspect = "full" | "partial" | "missing";
export function ege38Communication(aspects: Aspect[], styleTypes: number) {
  const bands = [[3, 3, 2, 2, 1, 1], [2, 2, 1, 1, 0], [1, 1, 0, 0]];
  return Math.min(bands[aspects.filter((x) => x === "missing").length]?.[aspects.filter((x) => x === "partial").length] ?? 0,
    styleTypes <= 1 ? 3 : styleTypes <= 3 ? 2 : 1);
}

export function ege38Organization(errors: number, structure: { intro: boolean; conclusion: boolean; plan: boolean; paragraphs: boolean }) {
  if (errors >= 6 || (!structure.intro && !structure.conclusion) || !structure.plan || !structure.paragraphs) return 0;
  if (errors >= 4 || !structure.intro || !structure.conclusion) return 1;
  return errors >= 1 ? 2 : 3;
}

export function ege38Language(grammar: number, vocabulary: number, spelling: number, punctuation: number,
  ranges: { grammar: "adequate" | "limited"; vocabulary: "adequate" | "limited" } = { grammar: "adequate", vocabulary: "adequate" }, master = true) {
  const k3 = vocabulary >= 5 ? 0 : vocabulary === 4 ? 1 : vocabulary >= 2 || ranges.vocabulary === "limited" ? 2 : 3;
  const k4 = grammar >= 8 ? 0 : grammar >= 5 ? 1 : grammar >= 3 || ranges.grammar === "limited" ? 2 : 3;
  const largest = Math.max(spelling, punctuation);
  const k5 = largest >= 5 ? 0 : largest >= 2 ? 1 : 2;
  const ambiguity = spelling + punctuation >= 5 && largest <= 4 && !(master && spelling === 4 && punctuation === 1)
    ? `К5. Учитываем отдельно ${spelling} орфографических и ${punctuation} пунктуационных замечаний. Предложен 1 балл по раздельным порогам. При суммарном подсчёте получилось бы 0. Основание — шкала ФИПИ 2027, с. 33, и разбор ФИПИ 2026, с. 164.`
    : undefined;
  return { k3, k4, k5, ambiguity };
}

// Private evidence for the teacher. Never spread a draft into Ege38Report.
export const writingAspects = ["Вступление", "Факты", "Сравнение", "Проблема и решение", "Мнение"] as const;
export const writingDecision = z.object({
  statuses: z.array(z.enum(["full", "partial", "missing"])).length(5),
  styleTypes: z.number().int().min(0).max(4),
  // Retain editable values behind a formal zero. Never project these to the learner.
  beforeZero: z.object({ marks:ege38Marks, comments:ege38Comments, overview:ege38Overview }).optional(),
  sourceIntervals:z.string().max(2000).optional(),
  publication:z.string().trim().max(500).optional(),
  matchDecision:z.enum(["count","zero"]).optional(),
  matchedWords: z.number().int().min(10).max(20000).optional(),
  checkedData: z.boolean(),
  checkedReadings: z.boolean(),
}).strict();
export type WritingDecision = z.infer<typeof writingDecision>;
export type WritingEvidence = {
  aspects: { status: Aspect; note: string; quote?: string; alternative?: { status: Aspect; reason: string } }[];
  styleTypes: number;
  dataWarning?: string;
  otherMarks: Omit<Ege38Mark,"k1">;
  diagnostics: Ege38Report["comments"];
  confirmed?: WritingDecision;
};

export function dataIntegrity(rows: { percent: number }[], task: string) {
  const sum = Number(rows.reduce((n, r) => n + r.percent, 0).toFixed(6));
  if (sum === 100 || !/\b(?:choose|select|pick|give|mark)\s+(?:only\s+)?one\b/iu.test(task)) return;
  return `При выборе одного ответа сумма долей равна ${sum}%. Сверьте строки и округление с оригиналом. Расхождение в условии нельзя засчитать ученику.`;
}
export function readyForWriting(evidence?: WritingEvidence, decision?: WritingDecision) {
  return !evidence || ((!evidence.dataWarning || !!decision?.checkedData) &&
    (!evidence.aspects.some(a => a.alternative) || !!decision?.checkedReadings));
}
export function proposedWriting(evidence: WritingEvidence): WritingDecision {
  return { statuses: evidence.aspects.map(a => a.status), styleTypes: evidence.styleTypes, checkedData:false, checkedReadings:false };
}


// The teacher supplies a verified union of literal spans of at least ten
// words each. A model judgement or an unverified cliche is never sufficient.
export const exceedsSourceLimit = (words: number, matched?: number) =>
  matched != null && matched >= 10 && matched <= words && matched * 10 > words * 3;

// Inclusive, one-based word numbers in the counted original. Clip BEFORE applying the ten-word rule.
export function legacyComparison(words: number, decision?: WritingDecision) {
  const n = decision?.matchedWords;
  const valid = n == null || (Number.isInteger(n) && n >= 10 && n <= words);
  return { valid, zero: valid && exceedsSourceLimit(words, n), conflict: false, whole: n, part: n };
}
export function sourceComparison(words:number, evaluated:number, decision?:Pick<WritingDecision,"sourceIntervals"|"publication"|"matchDecision"|"matchedWords">) {
  const ranges = decision?.sourceIntervals?.trim();
  if (!ranges) {
    const n = decision?.matchedWords;
    const valid = n == null || (Number.isInteger(n) && n>=10 && n<=words && words===evaluated);
    return { valid, zero:valid && exceedsSourceLimit(words,n), conflict:false, whole:n, part:n };
  }
  const spans = ranges.split(/[,;\n]/).map(fragment => {
    const m=fragment.match(/^\s*(\d+)\s*[-–—]\s*(\d+)\s*$/);
    return m ? [Number(m[1]), Number(m[2])] : [0,0];
  }).sort((a,b)=>a[0]-b[0]);
  const invalid=spans.some(([a,b])=>a<1 || b<a || b>words);
  const union=(end:number)=>{
    let last=0, sum=0;
    for(const [a,b] of spans){
      const hi=Math.min(b,end);
      if(hi-a+1<10) continue;
      sum+=Math.max(0,hi-Math.max(a-1,last));
      last=Math.max(last,hi);
    }
    return sum;
  };
  const whole=union(words), part=union(evaluated);
  const w=exceedsSourceLimit(words,whole), p=exceedsSourceLimit(evaluated,part);
  const conflict=w!==p;
  const valid=!invalid && !!decision?.publication?.trim() && decision.matchedWords==null &&
    (!conflict || !!decision.matchDecision);
  return {whole,part,conflict,valid,zero:valid && (conflict ? decision?.matchDecision==="zero" : w)};
}
