import { z } from "zod";
import { ege38Condition, type Ege38Condition } from "./ege-writing-38";

const id = z.string().min(1).max(100);
export const egeConditionRevision = z.string().regex(/^[a-f0-9]{64}$/u);
export const egeConditionConfirmation = z.object({
  sourceId: id,
  sourceRevision: egeConditionRevision,
  binding: z.string().uuid(),
  condition: ege38Condition,
});
export type EgeConditionConfirmation = z.infer<typeof egeConditionConfirmation>;
export type EgeConditionSource = { id: string; title: string; section: "lesson" | "homework"; hasImages: boolean };
export type EgeConditionState = {
  sources: EgeConditionSource[];
  recommended?: string;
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
  z.object({ action: z.literal("read"), taskId: id, batchId: id.optional(), sourceId: id }),
  z.object({ action: z.literal("confirm"), taskId: id, batchId: id.optional(), sourceId: id,
    sourceRevision: egeConditionRevision, expectedBinding: z.string().uuid().optional(), condition: ege38Condition }),
]);

/** Use a single visible option and value from each row. A detached pie-chart label is never guessed. */
export function extractEgeConditionData(text: string) {
  const values: string[] = [];
  let table = false;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (/\boptions\b.*(?:\brespondents\b|\bpercentage\b).*%/iu.test(line)) {
      table = true;
      continue;
    }
    if (/\b(?:write\s+\d|use the following plan)\b/iu.test(line)) table = false;
    const match = line.match(/^([\p{L}][^?]{1,158}?)\s*(?:[—–:|]|\s-)\s*(\d{1,3}(?:[.,]\d+)?)\s*%$/u) ??
      (table ? line.match(/^([\p{L}][^?]{1,158}?)\s+(\d{1,3}(?:[.,]\d+)?)\s*%?$/u) : null);
    if (!match || Number(match[2].replace(",", ".")) > 100) continue;
    values.push(`${match[1].trim()} — ${match[2]}%`);
  }
  return values.length <= 5 && new Set(values.map((line) => line.split(" — ")[0].toLowerCase())).size === values.length
    ? values.join("\n") : "";
}
