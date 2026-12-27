import type { masterQuality } from "./master";
import { noteExplanation } from "./notes";
import { z } from "zod";
import type { ResponseEdit } from "../placement/ai-feedback";
import type { PointMark } from "./definition";
import { languageLabels, checkpointRecommendationBreakdown, visibleCheckpointEdit, type CheckpointLanguage, type CheckpointTaskReview } from "./language";

// 16 tips, a practice task and the language exercises. Keep the same limit in the editor.
export const maxAdvice = 16000;
export const feedbackRequest = z.object({
  useReview: z.boolean(), comment: z.string().trim().max(2000), advice: z.string().trim().max(maxAdvice),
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
  quality?: ReturnType<typeof masterQuality>["assessment"];
  task?: CheckpointTaskReview; recommended?: number; deduction?: number; capped?: boolean;
};

// Keep draft suggestions on the teacher side, including in past attempts.
// Older publications can store the only visible recommendation in nextStep.
export function studentFeedback(feedback?: PublishedFeedback): PublishedFeedback | undefined {
  if (!feedback?.task) return feedback;
  const { overview: _overview, nextStep, ...task } = feedback.task;
  return { ...feedback, task: !feedback.omitAdvice && !feedback.advice && nextStep ? { ...task, nextStep } : task };
}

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
    if (kind === "error" && result?.entries.some(e => e.index !== index && e.edit.start === start &&
      e.edit.end === end && e.edit.corrected === corrected)) return;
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
      rate: !task?.profile && entry && reason === "count" && repeated === undefined ? entry.rate : undefined,
    });
  });
  return { comment, advice, omitAdvice, text, speech, notes,
    quality: result?.assessment,
    task: task && { ...(task.profile && {profile:task.profile}), overview: task.overview, nextStep: task.nextStep, max: task.max, score: task.score, requirements: task.requirements.map(
      ({ instruction, evidence, status, explanation, tip, example, max, deduction }) => ({ instruction, evidence, status, explanation, tip, example, max, deduction })) },
    recommended: result?.score, deduction: result?.deduction, capped: result?.capped };
}

// Summarise the same learner-safe projection used for the preview. Neither a private note
// nor a waived, repeated or covered language error can become a reason for losing points.
function summary(review: PublishedFeedback, ru: boolean, legacy: boolean) {
  const { task } = review;
  if (!task) return;
  const gaps = task.requirements.filter(r => r.deduction > 0)
    .sort((a, b) => b.deduction - a.deduction || Number(b.status === "missing") - Number(a.status === "missing"));
  const language = review.notes.filter(n => n.deduction > 0)
    .sort((a, b) => b.deduction - a.deduction || Number(!!b.gross) - Number(!!a.gross));
  const format = new Intl.NumberFormat(ru ? "ru-RU" : "en-GB", { maximumFractionDigits: 2 }).format;
  // Recognise historical generated explanations when checking a manual override.
  const reasons: string[] = [];
  if (legacy) {
    for (const row of gaps.slice(0, 2)) {
      const reason = row.explanation.trim();
      const detail = reason.length <= 230 ? reason : (ru ? "Доработай пункт «" : "Review “") + row.instruction.slice(0, 160) + (ru ? "»." : "”.");
      reasons.push("−" + format(row.deduction) + " · " + detail);
    }
    if (!gaps.length) reasons.push(ru ? "Все требования задания выполнены." : "All task requirements are met.");
  } else if (task.overview) reasons.push(task.overview);
  else {
    const met = task.requirements.filter(r => r.status === "met").sort((a, b) => b.max - a.max);
    if (met.length) reasons.push((ru ? "Получилось — " : "What worked — ") + met[0].explanation);
    if (gaps.length) {
      const missing = gaps.filter(r => r.status === "missing").length;
      reasons.push((ru ? "Упущено " : "Missing ") + missing + (ru ? ", частично выполнено " : ", partial ") + (gaps.length - missing) + ".");
      reasons.push((ru ? "Главное для доработки — " : "Main priority — ") + gaps[0].explanation);
    }
  }
  const steps: string[] = [];
  for (const gap of gaps) {
    if (gap.tip?.trim()) steps.push(gap.tip.trim());
    else if (gap.example?.trim()) steps.push((ru ? "Попробуй так — " : "Try this — ") + gap.example.trim());
    else steps.push((ru ? "Перепиши фрагмент с учётом требования «" : "Rewrite the passage to address “") + gap.instruction + (ru ? "»." : "”."));
  }
  if (language.length && review.deduction) {
    const groups = new Map<string, string>();
    for (const { edit: { category, original, corrected } } of language) {
      const label = languageLabels[category as keyof typeof languageLabels];
      const name = label?.[ru ? 0 : 1] ?? category;
      if (!groups.has(name)) groups.set(name, (corrected ? original + " → " + corrected : (ru ? "убери «" + original + "»" : "omit “" + original + "”")).slice(0, 230));
    }
    const first = [...groups.values()][0];
    const label = legacy ? (ru ? " · Языковое оформление. Пример — " : " · Language. Example — ") :
      " · " + [...groups.keys()].join(", ") + ". ";
    reasons.push("−" + format(review.deduction) + label + first);
    for (const [name, example] of groups) {
      steps.push(name + (ru ? " — составь два своих предложения и проверь их по образцу " : " — write two sentences and check against ") + example);
    }
  }
  if (task.nextStep?.trim()) steps.push(task.nextStep.trim());
  for (const row of task.requirements) if (row.status === "met" && row.tip?.trim()) steps.push(row.tip.trim());
  if (!steps.length) {
    steps.push(ru ? "Попробуй передать ту же мысль другими словами, сохранив все пункты задания." :
      "Try expressing the same idea in different words while covering all the requirements.");
  }
  const unique = [...new Set(steps)];
  return { comment: reasons.join("\n"), advice: unique.length > 1 ? unique.map((s, i) => (i + 1) + ". " + s).join("\n") : unique[0] };
}

export function feedbackPriorities(review: PublishedFeedback, ru: boolean) {
  return summary(review, ru, false);
}

export function needsManualReason(mark: PointMark, review: PublishedFeedback) {
  return adjusted(mark, review) && (!review.comment.trim() ||
    [true, false].some(ru => [false, true].some(legacy => review.comment.trim() === summary(review, ru, legacy)?.comment.trim())));
}
