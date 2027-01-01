import { egeSourceId, type SourceCard } from "./ege-source";
import { z } from "zod";
import { outlineVisualLines } from "./ai/course-outline-table";
import { writingPlanStart } from "./ege-prompt-structure";
import { ege38ChartReference, ege38Condition, ege38NamedVariants, ege38TableReference, type Ege38Condition } from "./ege-writing-38";

const id = z.string().min(1).max(100);
export const egeConditionRevision = z.string().regex(/^[a-f0-9]{64}$/u);
export const egeConditionConfirmation = z.object({
  sourceId: egeSourceId,
  sourceRevision: egeConditionRevision,
  binding: z.string().uuid(),
  condition: ege38Condition,
});
export type EgeConditionConfirmation = z.infer<typeof egeConditionConfirmation>;
export type EgeConditionSource = { id: string; title: string; section: "lesson" | "homework"; hasImages: boolean };
export type EgeConditionState = {
  cards?: SourceCard[];
  sources: EgeConditionSource[];
  linked?: string; recommended?: string;
  confirmed?: EgeConditionConfirmation;
  needsReview?: boolean;
  previousBinding?: string;
  previousSourceId?: string;
};
export type EgeConditionPreview = {
  sourceRevision: string;
  originalText: string;
  originalImages: string[];
  text: string;
  data: string;
  variant?: Ege38Condition["variant"];
};
export const egeConditionCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read"), profile: z.literal("37").optional(), taskId: id, slot: id.optional(), batchId: id.optional(), sourceId: egeSourceId }),
  z.object({ action: z.literal("confirm"), taskId: id, slot: id.optional(), batchId: id.optional(), sourceId: egeSourceId,
    sourceRevision: egeConditionRevision, expectedBinding: z.string().uuid().optional(), condition: ege38Condition }),
]);

/** Use a single visible option and value from each row. A detached pie-chart label is never guessed. */
export function extractEgeConditionData(text: string, allowPlainTableRows = true) {
  const values: string[] = [];
  let table = false;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (/\boptions\b.*(?:\brespondents\b|\bpercentage\b).*%/iu.test(line)) {
      table = true;
      continue;
    }
    if (planStart.test(line)) table = false;
    const match = line.match(/^([\p{L}][^?]{1,158}?)\s*(?:[—–:|]|\s-)\s*(\d{1,3}(?:[.,]\d+)?)\s*%$/u) ??
      (table && allowPlainTableRows ? line.match(/^([\p{L}][^?]{1,158}?)\s+(\d{1,3}(?:[.,]\d+)?)\s*%?$/u) : null);
    if (!match || Number(match[2].replace(",", ".")) > 100) continue;
    values.push(`${match[1].trim()} — ${match[2]}%`);
  }
  return values.length <= 5 && new Set(values.map((line) => line.split(" — ")[0].toLowerCase())).size === values.length
    ? values.join("\n") : "";
}

const planStart = new RegExp(`\\bwrite\\s+\\d|${writingPlanStart.source}`, "iu");
const numberCell = /^(\d{1,3}(?:[.,]\d+)?)%?$/u;

/** Match separate number cells by their visual row, never by the order of the OCR blocks. */
export function extractEgeImageTable(words: Parameters<typeof outlineVisualLines>[0]) {
  const segments = new Map<string, typeof words>();
  for (const word of words) {
    const part = segments.get(word.line) ?? [];
    part.push(word);
    segments.set(word.line, part);
  }
  const anchors = [...segments.values()].map((part) => {
    const tallest = part.reduce((a, b) => a.height >= b.height ? a : b);
    const middle = part.map((word) => word.top + word.height / 2).sort((a, b) => a - b)[Math.floor(part.length / 2)];
    return { ...tallest, top: middle - tallest.height / 2, left: Math.min(...part.map((word) => word.left)) };
  });
  const lines = outlineVisualLines(anchors).map(({ words: row }) => {
    const cells = row.flatMap(({ line }) => segments.get(line) ?? []).sort((a, b) => a.left - b.left);
    return { cells, text: cells.map(({ text }) => text).join(" ") };
  });
  const plan = lines.findIndex(({ text }) => planStart.test(text));
  const beforePlan = plan < 0 ? lines : lines.slice(0, plan);
  const introduction = beforePlan.map(({ text }) => text).join(" ");
  const choice = beforePlan.findIndex(({ text }) => /\bchoose\s+one\s+option\b/iu.test(text));
  const header = beforePlan.findIndex(({ text }, i) => /\boptions\b/iu.test(text) &&
    /\b(?:respondents|percentage)\b|%/iu.test(beforePlan.slice(i, i + 3).map((line) => line.text).join(" ")));
  if (ege38ChartReference.test(introduction) || (header < 0 && (choice < 0 || !ege38TableReference.test(introduction)))) return "";
  let competingColumns = false;
  const rows = beforePlan.slice(Math.max(choice, header) + 1).flatMap(({ cells }) => {
    const numberIndex = cells.length - (cells.at(-1)?.text === "%" ? 2 : 1);
    const value = cells[numberIndex], previous = cells[numberIndex - 1];
    if (!value || !previous) return [];
    const match = numberCell.exec(value.text);
    const labelCells = cells.slice(0, numberIndex);
    const otherNumberCell = labelCells.some((cell, index) => {
      const before = labelCells[index - 1];
      return /^\d+(?:[.,]\d+)?%?$/u.test(cell.text) && (!before || cell.left - before.left - before.width >= cell.height * 1.5);
    });
    if (match && otherNumberCell) competingColumns = true;
    if (!match || Number(match[1].replace(",", ".")) > 100 || value.confidence < 45 ||
        value.left - previous.left - previous.width < value.height * 1.5 || otherNumberCell) return [];
    const label = labelCells.map(({ text }) => text).join(" ").trim();
    return /^[\p{L}][^?]{1,159}$/u.test(label) ? [{ label, amount: match[1], value }] : [];
  });
  if (competingColumns) return null;
  if (rows.length < 2 || rows.length > 5 || new Set(rows.map(({ label }) => label.toLowerCase())).size !== rows.length) return "";
  const centers = rows.map(({ value }) => value.left + value.width / 2);
  if (Math.max(...centers) - Math.min(...centers) > Math.max(...rows.map(({ value }) => value.height)) * 1.5) return "";
  return rows.map(({ label, amount }) => `${label} — ${amount}%`).join("\n");
}

export function inferEgeConditionVariant(text: string, alignedTable: boolean): Ege38Condition["variant"] | undefined {
  const variants = ege38NamedVariants(text);
  if (variants.size) return variants.size === 1 ? [...variants][0] as Ege38Condition["variant"] : undefined;
  const introduction = text.split(planStart)[0];
  const table = alignedTable || ege38TableReference.test(introduction), chart = ege38ChartReference.test(introduction);
  return table === chart ? undefined : table ? "38.1" : "38.2";
}
