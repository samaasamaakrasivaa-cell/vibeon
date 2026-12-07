import { parse, same } from "./tasks/parse";

export type ArrowAcceptances = Record<string, string>;
export const isHomeworkArrow = (type: string): type is "translate" | "transform" => type === "translate" || type === "transform";

export function arrowHomeworkStatus(
  task: { type: string; content: string }, payload: unknown, accepted: ArrowAcceptances = {},
) {
  if (!isHomeworkArrow(task.type)) return null;
  const parsed = parse(task.type, task.content);
  if (parsed.kind !== "pairsArrow" || !parsed.items.length) return null;
  const values = (payload as { val?: Record<string, unknown> } | null)?.val;
  let manual = false;
  for (const [index, { answers }] of parsed.items.entries()) {
    const value = values?.[index];
    if (typeof value !== "string" || !value.trim()) return "NEEDS_REVIEW";
    if (answers.length && same(value, answers)) continue;
    if (accepted[index] !== value) return "NEEDS_REVIEW";
    manual = true;
  }
  return manual ? "REVIEWED" : "AUTO_CHECKED";
}

export function arrowKeyMatches(task: { type: string; content: string }, value: Record<string, string>) {
  if (!isHomeworkArrow(task.type)) return undefined;
  const parsed = parse(task.type, task.content);
  if (parsed.kind !== "pairsArrow") return undefined;
  return Object.fromEntries(parsed.items.map(({ answers }, index) => [index, !!value[index]?.trim() && !!answers.length && same(value[index], answers)]));
}
