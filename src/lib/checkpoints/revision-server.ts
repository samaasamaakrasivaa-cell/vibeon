import "server-only";
import { frozenCheckpoint } from "../assessment-profiles";
import { randomUUID } from "node:crypto";
import { publish } from "../live/bus";
import { revalidatePath } from "next/cache";
import { progress, snapshot, type Snapshot } from "./data";
import { checkpointResult, checkpointStatus, type Answer } from "./definition";
import { activeRevision, studentRevision, practicalAnswer, interimAnswers, type Revision } from "./revisions";

export function refreshRevision(id: string, teacherId?: string) {
  for (const path of ["/teacher/placement/checkpoints/" + id, "/student/checkpoints/" + id, "/student", "/teacher",
    "/student/tests", "/teacher/placement/templates", "/teacher/homework"]) revalidatePath(path);
  if (teacherId) publish(`homework-review:${teacherId}`, "change", {});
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
    delete data.revisionDraft.accepted?.[key];
  }
}

// Callers scope by student and lock the checkpoint before using the returned snapshot for a write.
// Different items can be submitted together. A new publication invalidates all older forms.
export function improvementTarget(cp: { status: string; results: unknown; answers: unknown },
  key: string, published: string, voice: boolean) {
  const data = snapshot(cp.results);
  if (!data || frozenCheckpoint(data) || studentRevision(data, key)) return;
  const interim = cp.status === checkpointStatus.review ? data.interim : undefined;
  if (!interim && cp.status !== checkpointStatus.done) return;
  if ((interim ? "interim-" + interim.version : data.publicationVersion ?? "") !== published) return;
  const original = progress(cp.answers).answers;
  const answers = interim ? interimAnswers(data, original) : original;
  const source = interim ?? data;
  const row = checkpointResult(data.definition, answers, source.marks, source.multiMode).rows.find(r => r.id === key);
  if (!row || !practicalAnswer(row) || row.score === null || (row.type === "record") !== voice) return;
  return { data, key, answer: answers[key], feedback: interim ? interim.feedback[key] : data.publishedFeedback?.[key], mark: { score: row.score, max: row.max, exact:row.exact } };
}

export function submitImprovement(target: NonNullable<ReturnType<typeof improvementTarget>>, submission: Answer, mode: "best" | "latest" = "best") {
  const { data, key, answer, feedback, mark } = target;
  const previous = activeRevision(data, key);
  const previousLanguage = previous?.retained ? previous.previousLanguage : previous?.language ?? data.language?.[key];
  if (previous?.phase === "submitted") {
    previous.phase = "published";
    delete previous.language;
  }
  const revision: Revision = { id: randomUUID(), initiator: "student", ...(data.definition.assessmentVersion && {mode, previousLanguage}), phase: "submitted",
    requestedAt: new Date().toISOString(), message: "", answer, feedback, mark };
  (data.revisions ??= {})[key] ??= [];
  data.revisions[key].push(revision);
  submitAttempt(data, key, revision, submission);
  return data;
}
