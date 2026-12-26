import type { DiscussionThread, HomeworkDiscussions } from "./homework-discussion";
import type { WritingWork } from "./homework-writing";
import { arrowCheck } from "./homework-self-check";
import { parse, same } from "./tasks/parse";

// null is an explicit undo. Missing rows retain the legacy whole-exercise fallback.
export type ArrowAcceptances = Record<string, string | null>;

export function arrowRowDecision(answer: string, accepted: string | null | undefined, exerciseAccepted: boolean, correction?: string) {
  const filled = !!answer.trim();
  const manual = filled && accepted === answer;
  const rejected = filled && !manual && (accepted === null || !!correction?.trim());
  const approved = manual || (filled && accepted === undefined && exerciseAccepted && !rejected);
  return { manual, rejected, approved };
}

export const isHomeworkArrow = (type: string): type is "translate" | "transform" => type === "translate" || type === "transform";

/** Corrections resolve review without turning an incorrect answer into a key match. */
export function currentCorrectionMessage(thread?: DiscussionThread) {
  return thread?.messages.findLast((message, index) => index >= (thread.attemptStart ?? 0) &&
    message.author === "teacher" && !!message.correction?.trim());
}

export function currentCorrection(thread?: DiscussionThread) {
  return currentCorrectionMessage(thread)?.correction;
}

export function reviewedArrowStatus(task: { id: string; type: string; content: string; options?: unknown }, payload: unknown, work: WritingWork) {
  return arrowHomeworkStatus(task, payload, work.acceptedRows?.[task.id], work.discussions?.[task.id]);
}

export function arrowHomeworkStatus(
  task: { type: string; content: string; options?: unknown }, payload: unknown, accepted: ArrowAcceptances = {}, threads?: HomeworkDiscussions[string],
) {
  if (!isHomeworkArrow(task.type)) return null;
  const parsed = parse(task.type, task.content);
  if (parsed.kind !== "pairsArrow" || !parsed.items.length) return null;
  const check = arrowCheck(task, payload, parsed.items);
  if (check === "skipped") return "AUTO_CHECKED";
  const values = (payload as { val?: Record<string, unknown> } | null)?.val;
  let manual = false;
  for (const [index, { answers }] of parsed.items.entries()) {
    const value = values?.[index];
    if (typeof value !== "string" || !value.trim()) return "NEEDS_REVIEW";
    if (answers.length && same(value, answers)) continue;
    if (accepted[index] !== value && !currentCorrection(threads?.[index])) return "NEEDS_REVIEW";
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

/** Joined key variants for a correction field. The teacher can edit this text. */
export function arrowKeyTexts(task: { type: string; content: string }) {
  if (!isHomeworkArrow(task.type)) return undefined;
  const parsed = parse(task.type, task.content);
  if (parsed.kind !== "pairsArrow") return undefined;
  return Object.fromEntries(parsed.items.map(({ answers }, index) => [String(index), answers.join(" / ")]));
}

/** Error review keeps a counted alternative. A clean key match with no wrong try stays hidden. */
export function arrowErrorRowVisible(row: {
  hasKey: boolean; filled: boolean; keyMatch: boolean; wasWrong: boolean; manuallyAccepted: boolean; exerciseAccepted: boolean;
}) {
  if (!row.hasKey) return false;
  if (row.manuallyAccepted) return true;
  if (row.exerciseAccepted && row.filled && !row.keyMatch) return true;
  return !row.keyMatch || row.wasWrong;
}
