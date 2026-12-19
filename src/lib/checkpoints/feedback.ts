import { noteExplanation } from "./notes";
import { z } from "zod";
import type { ResponseEdit } from "../placement/ai-feedback";
import type { PointMark } from "./definition";
import { checkpointRecommendationBreakdown, visibleCheckpointEdit, type CheckpointLanguage, type CheckpointTaskReview } from "./language";

export const feedbackRequests = z.record(z.string().regex(/^\d+:\d+:\d+$/), z.object({
  useReview: z.boolean(), comment: z.string().trim().max(2000), advice: z.string().trim().max(2000),
}).strict());
export type FeedbackRequest = z.infer<typeof feedbackRequests>[string];
export type PublishedFeedback = {
  comment: string; advice: string; text?: string; speech?: boolean;
  notes: {
    edit: ResponseEdit; deduction: number; gross?: boolean; rate?: number; repeatOf?: number;
    reason?: "covered" | "repeat" | "ignore" | "typo" | "count";
  }[];
  task?: CheckpointTaskReview; recommended?: number; deduction?: number; capped?: boolean;
};

export function adjusted(mark: PointMark, feedback: PublishedFeedback) {
  return feedback.task && (mark.score !== feedback.recommended || mark.max !== feedback.task.max);
}

// Both the teacher preview and publication use this projection. No raw transcript,
// model response, private notes, grouping keys or draft decisions go to the student.
export function checkpointFeedback(request: FeedbackRequest, language: CheckpointLanguage | undefined,
  answer: string, speech: boolean, previous?: PublishedFeedback): PublishedFeedback | null {
  const { comment, advice } = request;
  if (!request.useReview) return previous ? { ...previous, comment, advice } : { comment, advice, notes: [] };
  if (!language?.confirmed || !language.draft) return null;
  const text = speech ? language.transcript : answer;
  if (!text?.trim()) return null;
  const task = language.taskReview;
  const result = task && checkpointRecommendationBreakdown(task, language.draft, text, language.grammar, speech);
  if (result?.unresolved) return null;
  const notes: PublishedFeedback["notes"] = [];
  const numbers = new Map<number, number>();
  const seen = new Set<string>();
  language.draft.forEach((edit, index) => {
    if (!visibleCheckpointEdit(edit, text, speech)) return;
    const { part, start, end, original, corrected, category, criterion, kind } = edit;
    const explanation = noteExplanation(edit);
    const key = JSON.stringify([start, end, corrected, kind]);
    if (seen.has(key)) return;
    seen.add(key);
    const entry = result?.entries.find(e => e.index === index);
    numbers.set(index, notes.length + 1);
    const reason = entry?.decision ?? (edit.typo ? "typo" : undefined);
    const repeated = entry?.repeatOf;
    notes.push({
      edit: { part, start, end, original, corrected, category, criterion, kind: reason === "typo" ? "context" : kind, explanation },
      reason, deduction: entry?.deduction ?? 0,
      gross: entry?.variable && reason === "count" ? entry.gross : undefined,
      repeatOf: repeated === undefined ? undefined : numbers.get(repeated),
      rate: entry && reason === "count" && repeated === undefined ? entry.rate : undefined,
    });
  });
  return { comment, advice, text, speech, notes,
    task: task && { nextStep: task.nextStep, max: task.max, score: task.score, requirements: task.requirements.map(
      ({ instruction, evidence, status, explanation, tip, example, max, deduction }) => ({ instruction, evidence, status, explanation, tip, example, max, deduction })) },
    recommended: result?.score, deduction: result?.deduction, capped: result?.capped };
}
