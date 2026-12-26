import { z } from "zod";
import type { Snapshot } from "./data";
import type { checkpointResult, Answer, Answers, Marks, PointMark } from "./definition";
import type { FeedbackRequest, PublishedFeedback } from "./feedback";
import { checkpointRecommendationBreakdown, type CheckpointLanguage } from "./language";
import type { CheckpointVerdict } from "./report";
import { multipleChoiceScoringModes, type MultipleChoiceScoringMode } from "./multiple-choice";

export const theoryDraftSchema = z.object({
  decisions: z.record(z.string().regex(/^\d+:\d+:\d+$/), z.boolean().nullable()),
  mode: z.enum(multipleChoiceScoringModes).optional(),
});

export type Revision = {
  mode?: "best" | "latest";
  previousLanguage?: CheckpointLanguage;
  retained?: { mark: PointMark; feedback?: PublishedFeedback };
  id: string; initiator?: "student"; phase: "open" | "submitted" | "published";
  requestedAt: string; message: string; answer?: Answer; feedback?: PublishedFeedback; mark?: PointMark;
  recording?: string; submission?: Answer; submittedAt?: string; language?: CheckpointLanguage;
};
export type RevisionDraft = {
  theoryVersion?: string;
  accepted?: Record<string, PointMark & { attempt: string; languageVersion: string }>;
  points: Record<string, { max: string; score: string; suggested?: boolean }>;
  decisions: Record<string, boolean | null>; selections: Record<string, FeedbackRequest>;
  verdict?: CheckpointVerdict; mode?: MultipleChoiceScoringMode;
};
export type InterimResult = {
  version: string; marks: Marks; multiMode?: MultipleChoiceScoringMode;
  acceptedAttempts?: Record<string, string>;
  feedback: Record<string, PublishedFeedback>; attempts: Record<string, string>;
};

export type RevisionData = {
  interim?: InterimResult;
  revisions?: Record<string, Revision[]>; revisionVersion?: string; revisionDraft?: RevisionDraft;
};

export function exactRecommendation(mark:PointMark, review:CheckpointLanguage|undefined, row:Pick<Answer,"value"|"recording">) {
  if (!review?.confirmed || !review.draft || !review.taskReview?.profile || mark.max!==20) return;
  const r=checkpointRecommendationBreakdown(review.taskReview,review.draft,row.recording?review.transcript??"":row.value,review.grammar,!!row.recording);
  if (!r.unresolved && r.score===mark.score && "exact" in r) return r.exact;
}

export function verifiedPoints(mark: RevisionDraft["points"][string], review: CheckpointLanguage | undefined, row: Pick<Answer, "value" | "recording">) {
  if (!mark?.suggested) return mark;
  if (review?.confirmed && review.taskReview && review.draft && Number(mark.max) === review.taskReview.max) {
    const result = checkpointRecommendationBreakdown(review.taskReview, review.draft,
      row.recording ? review.transcript ?? "" : row.value, review.grammar, !!row.recording);
    if (!result.unresolved && Number(mark.score) === result.score) return mark;
  }
  return { max: mark.max, score: "" };
}

export function practicalAnswer(row: ReturnType<typeof checkpointResult>["rows"][number]) {
  return row.graded && row.manual && row.answered && row.score !== null && ["open", "essay", "record"].includes(row.type);
}

export function activeRevision(data: RevisionData, key: string) {
  const last = data.revisions?.[key]?.at(-1);
  return last?.phase === "published" ? undefined : last;
}

// A shared, accepted resubmission can be improved while the full test is still open.
// The teacher continues to work on that submission until final publication.
export function studentRevision(data: RevisionData, key: string) {
  const active = activeRevision(data, key);
  if (active?.phase === "submitted" && data.interim?.attempts[key] === active.id &&
      data.interim.acceptedAttempts?.[key] === active.id) return;
  return active;
}

// Only the teacher's working copy changes before publication. In particular,
// a new attempt must never inherit an old approval, transcript or grade.
export function reviewState(data: Snapshot, original: Answers) {
  const answers = { ...original }, marks: Marks = { ...data.marks };
  const language = { ...data.language }, publishedFeedback = { ...data.publishedFeedback };
  const submitted: string[] = [];
  let waiting = false;
  for (const key of Object.keys(data.revisions ?? {})) {
    const current = activeRevision(data, key);
    if (!current) continue;
    if (!current.submission || current.phase === "open") { waiting = true; continue; }
    submitted.push(key);
    answers[key] = current.submission;
    language[key] = current.language ?? {};
    delete publishedFeedback[key];
    delete marks[key];
  }
  return { answers, marks, language, publishedFeedback, waiting, submitted };
}

// A later submission must never appear next to a mark for the original answer.
export function interimAnswers(data: RevisionData, original: Answers): Answers {
  const answers = { ...original };
  for (const [key, id] of Object.entries(data.interim?.attempts ?? {})) {
    const revision = data.revisions?.[key]?.find(r => r.id === id);
    if (!revision?.submission) throw new Error("Missing checkpoint attempt");
    answers[key] = revision.retained && revision.answer ? revision.answer : revision.submission;
  }
  return answers;
}

// History shows the attempt which is not the counted one. Never project private fields.
export function historyAttempt(r: Revision): Revision {
  return r.retained ? { ...r, answer:r.submission, mark:r.retained.mark, feedback:r.retained.feedback } : r;
}

export function keepCurrent(revision: Pick<Revision,"initiator"|"mode"|"mark">, mark: PointMark) {
  if (revision.initiator !== "student" || revision.mode !== "best" || !revision.mark) return false;
  if (revision.mark.max !== mark.max) return null;
  const before=revision.mark.exact ?? {numerator:Math.round(revision.mark.score*100),denominator:100};
  const after=mark.exact ?? {numerator:Math.round(mark.score*100),denominator:100};
  return BigInt(before.numerator)*BigInt(after.denominator)>=BigInt(after.numerator)*BigInt(before.denominator);
}
