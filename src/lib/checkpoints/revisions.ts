import type { Snapshot } from "./data";
import type { Answer, Answers, Marks, PointMark } from "./definition";
import type { FeedbackRequest, PublishedFeedback } from "./feedback";
import type { CheckpointLanguage } from "./language";
import type { CheckpointVerdict } from "./report";
import type { MultipleChoiceScoringMode } from "./multiple-choice";

export type Revision = {
  id: string; phase: "open" | "submitted" | "published";
  requestedAt: string; message: string; answer?: Answer; feedback?: PublishedFeedback; mark?: PointMark;
  recording?: string; submission?: Answer; submittedAt?: string; language?: CheckpointLanguage;
};
export type RevisionDraft = {
  points: Record<string, { max: string; score: string }>;
  decisions: Record<string, boolean | null>; selections: Record<string, FeedbackRequest>;
  verdict?: CheckpointVerdict; mode?: MultipleChoiceScoringMode;
};
export type RevisionData = {
  revisions?: Record<string, Revision[]>; revisionVersion?: string; revisionDraft?: RevisionDraft;
};

export function activeRevision(data: RevisionData, key: string) {
  const last = data.revisions?.[key]?.at(-1);
  return last?.phase === "published" ? undefined : last;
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
