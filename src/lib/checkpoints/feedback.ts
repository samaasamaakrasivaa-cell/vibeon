import { noteExplanation } from "./notes";
import { z } from "zod";
import type { ResponseEdit } from "../placement/ai-feedback";
import type { PointMark } from "./definition";
import { checkpointRecommendationBreakdown, visibleCheckpointEdit, type CheckpointLanguage, type CheckpointTaskReview } from "./language";

export const feedbackRequest = z.object({
  useReview: z.boolean(), comment: z.string().trim().max(2000), advice: z.string().trim().max(2000),
  edited: z.object({ comment: z.boolean().optional(), advice: z.boolean().optional() }).optional(),
}).strict();
export const feedbackRequests = z.record(z.string().regex(/^\d+:\d+:\d+$/), feedbackRequest);
export type FeedbackRequest = z.infer<typeof feedbackRequests>[string];
export type PublishedFeedback = {
  comment: string; advice: string; omitAdvice?: true; text?: string; speech?: boolean;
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
  const omitAdvice = !advice.trim() && (request.edited?.advice || previous?.omitAdvice) ? true as const : undefined;
  if (!request.useReview) return previous ? { ...previous, comment, advice, omitAdvice } : { comment, advice, omitAdvice, notes: [] };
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
  return { comment, advice, omitAdvice, text, speech, notes,
    task: task && { nextStep: task.nextStep, max: task.max, score: task.score, requirements: task.requirements.map(
      ({ instruction, evidence, status, explanation, tip, example, max, deduction }) => ({ instruction, evidence, status, explanation, tip, example, max, deduction })) },
    recommended: result?.score, deduction: result?.deduction, capped: result?.capped };
}

// Summarise the same learner-safe projection used for the preview. Neither a private note
// nor a waived, repeated or covered language error can become a reason for losing points.
export function feedbackPriorities(review: PublishedFeedback, ru: boolean) {
  const { task } = review;
  if (!task) return;
  const gaps = task.requirements.filter(r => r.deduction > 0)
    .sort((a, b) => b.deduction - a.deduction || Number(b.status === "missing") - Number(a.status === "missing"));
  const language = review.notes.filter(n => n.deduction > 0)
    .sort((a, b) => b.deduction - a.deduction || Number(!!b.gross) - Number(!!a.gross))[0];
  const format = new Intl.NumberFormat(ru ? "ru-RU" : "en-GB", { maximumFractionDigits: 2 }).format;
  const reasons = gaps.slice(0, 2).map(row => {
    const reason = row.explanation.trim();
    const detail = reason.length <= 230 ? reason : (ru ? "Доработай пункт «" : "Review “") + row.instruction.slice(0, 160) + (ru ? "»." : "”.");
    return "−" + format(row.deduction) + " · " + detail;
  });
  if (!gaps.length) reasons.push(ru ? "Все требования задания выполнены." : "All task requirements are met.");
  const steps: string[] = [];
  if (gaps.length) {
    for (const gap of gaps.slice(0, 2)) {
      if (gap.tip?.trim()) steps.push(gap.tip.trim());
      else if (gap.example?.trim()) steps.push((ru ? "Попробуй так — " : "Try this — ") + gap.example.trim());
      else steps.push((ru ? "Проверь, как в ответе выполнен пункт «" : "Check how your response addresses “") +
        gap.instruction.slice(0, 190) + (ru ? "»." : "”."));
    }
  }
  if (language && review.deduction) {
    const { original, corrected } = language.edit;
    const example = corrected ? original + " → " + corrected : (ru ? "убери «" + original + "»" : "omit “" + original + "”");
    reasons.push("−" + format(review.deduction) + (ru ? " · Языковое оформление. Пример — " : " · Language. Example — ") + example.slice(0, 230));
    if (steps.length < 2) steps.push((ru ? "Закрепи исправление в двух своих предложениях — " : "Practise this change in two sentences — ") + example.slice(0, 180));
  }
  if (task.nextStep?.trim() && steps.length < 2) steps.push(task.nextStep.trim());
  if (!steps.length) {
    const extension = task.requirements.find(r => r.tip?.trim());
    steps.push(extension?.tip?.trim() || (ru ? "Попробуй передать ту же мысль другими словами, сохранив все пункты задания." :
      "Try expressing the same idea in different words while covering all the requirements."));
  }
  const unique = [...new Set(steps)];
  return { comment: reasons.join("\n"), advice: unique.length > 1 ? unique.map((s, i) => (i + 1) + ". " + s).join("\n") : unique[0] };
}

export function needsManualReason(mark: PointMark, review: PublishedFeedback) {
  return adjusted(mark, review) && (!review.comment.trim() ||
    [true, false].some(ru => review.comment.trim() === feedbackPriorities(review, ru)?.comment));
}
