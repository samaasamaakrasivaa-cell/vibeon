import { z } from "zod";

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
const comment = z.string().trim().min(1).max(2500);
export const ege38Comments = z.object({ k1: comment, k2: comment, k3: comment, k4: comment, k5: comment });
export type Ege38Mark = z.infer<typeof ege38Marks>;
export const ege38Condition = z.object({
  variant: z.enum(["38.1", "38.2"]),
  text: z.string().trim().min(40).max(6500),
  data: z.string().trim().max(2500),
});
export type Ege38Condition = z.infer<typeof ege38Condition>;
export type Ege38Report = {
  marks: Ege38Mark;
  comments: z.infer<typeof ege38Comments>;
  total: number;
  words: number;
  evaluatedWords: number;
  volume: "whole" | "short" | "truncated";
  ambiguity?: string;
  publishedAt?: string;
};
export type Ege38Draft = Ege38Report & { id: string; condition: Ege38Condition };
export const ege38Rules = "fipi-2027-v1";
export const ege38Materials = "https://doc.fipi.ru/ege/dlya-predmetnyh-komissiy-subektov-rf/2026/angl_yaz_pch_mr_ege_2026.pdf";

export function ege38Rows(condition: Ege38Condition) {
  const { text, data } = condition;
  const lines = text.split(/\r?\n/u);
  // A №38 task contains five instructions, including both scopes at the end.
  const plan = lines.filter((line) => /^\s*(?:[-–—•*]|[1-5][.)])\s+/u.test(line));
  if (plan.length !== 5 || !/\bcompar\w*/iu.test(plan[2]) || !/\bproblem\w*/iu.test(plan[3]) ||
      !/\b(?:conclud\w*|opinion)\b/iu.test(plan[4])) return null;
  const rows = data.split(/\r?\n/u).filter((line) => line.trim()).map((line) => {
    const match = line.trim().match(/^(.{1,160}?)\s*(?:[—–:|]|\s-)\s*(\d{1,3}(?:[.,]\d+)?)\s*%$/u);
    return match ? { option: match[1].trim(), percent: Number(match[2].replace(",", ".")) } : null;
  });
  if (rows.length < 3 || rows.length > 10 || rows.some((row) => !row || !row.option || row.percent > 100)) return null;
  const parsed = rows.filter((row): row is NonNullable<typeof row> => row !== null);
  if (new Set(parsed.map(({ option }) => option.toLowerCase())).size !== parsed.length) return null;
  return parsed;
}

const independentZero: Ege38Mark = { k1: 0, k2: 0, k3: 0, k4: 0, k5: 0 };
export function ege38Result(marks: Ege38Mark) {
  const effective = marks.k1 === 0 ? independentZero : marks;
  return { marks: effective, total: ege38Criteria.reduce((sum, { id }) => sum + effective[id], 0) };
}

const words = /\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?(?:[ \u00a0\u202f]*%)?|\d+(?:[.,]\d+)?(?:[ \u00a0\u202f]*%)?|[\p{L}\p{M}][\p{L}\p{M}\d]*(?:(?:['’\-\u2010\u2011]|[ \u00a0]*\/[ \u00a0]*)[\p{L}\p{M}\d]+)*/gu;
const wordTokens = (text: string) => [...text.matchAll(words)];

export function ege38Volume(original: string) {
  const tokens = wordTokens(original);
  const total = tokens.length;
  if (total < 180) return { words: total, evaluatedWords: 0, end: 0, volume: "short" as const };
  if (total <= 275) return { words: total, evaluatedWords: total, end: original.length, volume: "whole" as const };
  // Demo 2027, Appendix 3: when exceeding 275 words, only the first 250 are assessed.
  const end = tokens[250].index;
  return { words: total, evaluatedWords: 250, end, volume: "truncated" as const };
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
  ranges: { grammar: "adequate" | "limited"; vocabulary: "adequate" | "limited" }) {
  const k3 = vocabulary >= 5 ? 0 : vocabulary === 4 ? 1 : vocabulary >= 2 || ranges.vocabulary === "limited" ? 2 : 3;
  const k4 = grammar >= 8 ? 0 : grammar >= 5 ? 1 : grammar >= 3 || ranges.grammar === "limited" ? 2 : 3;
  const largest = Math.max(spelling, punctuation);
  const k5 = largest >= 5 ? 0 : largest >= 2 ? 1 : 2;
  const ambiguity = spelling + punctuation >= 5 && largest <= 4
    ? `К5. Учитываем отдельно ${spelling} орфографических и ${punctuation} пунктуационных замечаний. Предложен 1 балл по раздельным порогам. При суммарном подсчёте получилось бы 0. Основание — шкала ФИПИ 2027, с. 33, и разбор ФИПИ 2026, с. 164.`
    : undefined;
  return { k3, k4, k5, ambiguity };
}
