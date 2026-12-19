import "server-only";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { progress, snapshot, type Snapshot } from "./data";
import { checkpointResult, checkpointStatus, type Answer } from "./definition";
import { activeRevision, practicalAnswer, type Revision } from "./revisions";

export function refreshRevision(id: string) {
  for (const path of ["/teacher/placement/checkpoints/" + id, "/student/checkpoints/" + id, "/student", "/teacher"]) revalidatePath(path);
}

export function submitAttempt(data: Snapshot, key: string, revision: Revision, answer: Answer) {
  revision.submission = answer;
  delete revision.recording;
  revision.phase = "submitted";
  revision.submittedAt = new Date().toISOString();
  revision.language = { version: randomUUID() };
  data.revisionVersion = randomUUID();
  if (data.revisionDraft) {
    const fields = data.revisionDraft.points[key];
    if (fields?.max) data.revisionDraft.points[key] = { max: fields.max, score: "" };
    else delete data.revisionDraft.points[key];
    delete data.revisionDraft.selections[key];
  }
}

// Callers scope by student and lock the checkpoint before using the returned snapshot for a write.
// Different items can be submitted together. A new publication invalidates all older forms.
export function improvementTarget(cp: { status: string; results: unknown; answers: unknown },
  key: string, published: string, voice: boolean) {
  if (cp.status !== checkpointStatus.done) return;
  const data = snapshot(cp.results);
  if (!data || (data.publicationVersion ?? "") !== published || activeRevision(data, key)) return;
  const answers = progress(cp.answers).answers;
  const row = checkpointResult(data.definition, answers, data.marks, data.multiMode).rows.find(r => r.id === key);
  if (!row || !practicalAnswer(row) || row.score === null || (row.type === "record") !== voice) return;
  return { data, key, answer: answers[key], feedback: data.publishedFeedback?.[key], mark: { score: row.score, max: row.max } };
}

export function submitImprovement(target: NonNullable<ReturnType<typeof improvementTarget>>, submission: Answer) {
  const { data, key, answer, feedback, mark } = target;
  const revision: Revision = { id: randomUUID(), initiator: "student", phase: "submitted",
    requestedAt: new Date().toISOString(), message: "", answer, feedback, mark };
  (data.revisions ??= {})[key] ??= [];
  data.revisions[key].push(revision);
  submitAttempt(data, key, revision, submission);
  return data;
}
