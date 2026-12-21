import "server-only";
import { checkpointRevisionPhase } from "./review-queue";
import { db } from "../db";
import { checkpointKind, checkpointStatus, checkpointDefinition, checkpointResult, checkpointTeacherRejected, checkpointMistakes, checkpointQuestionTopics, type Definition, type Answers, type Marks } from "./definition";
import { maxCheckpointCardTime, type CheckpointTimes, type CheckpointVerdict } from "./report";
import type { MultipleChoiceScoringMode } from "./multiple-choice";
import { checkpointRecordingUrl } from "./recordings";
import { studentFeedback, type PublishedFeedback } from "./feedback";
import type { CheckpointLanguage } from "./language";
import { checkpointAssignmentSettings, type CheckpointAssignmentSettings } from "./settings";

export type Snapshot = import("./revisions").RevisionData & { publicationVersion?: string; publishedFeedback?: Record<string, PublishedFeedback>; definition: Definition; topic: string; scores?: ReturnType<typeof summary>; marks?: Marks;
  keyHistory?: {at:string;key:string;teacherId:string;previous:Definition;version?:string;scores?:ReturnType<typeof summary>}[];
  pastResults?: {version:string; supersededAt:string; teacherId:string; scores:ReturnType<typeof summary>;
    marks?:Marks;feedback?:Record<string,PublishedFeedback>;verdict?:CheckpointVerdict}[];
  language?: Record<string, CheckpointLanguage>; questionNotes?: Record<string, string>; assignment?: CheckpointAssignmentSettings; times?: CheckpointTimes; verdict?: CheckpointVerdict; multiMode?: MultipleChoiceScoringMode };
export type Progress = { cursor: number; answers: Answers };

export function snapshot(value: unknown): Snapshot | null {
  const x = value as Snapshot | null;
  if (!x || typeof x.topic !== "string" || !checkpointDefinition.safeParse(x.definition).success) return null;
  const times = x.times && Object.fromEntries(Object.entries(x.times).filter(([key, ms]) =>
    /^\d+:\d+$/.test(key) && Number.isSafeInteger(ms) && ms >= 0 && ms <= maxCheckpointCardTime));
  const verdict = x.verdict === "passed" || x.verdict === "retake" ? x.verdict : undefined;
  const multiMode = x.multiMode === "any-correct" || x.multiMode === "per-option" ? x.multiMode : undefined;
  if (x.assignment === undefined) return { ...x, times, verdict, multiMode };
  const assignment = checkpointAssignmentSettings.safeParse(x.assignment);
  return { ...x, times, verdict, multiMode, assignment: assignment.success ? assignment.data : { dueDate: null, passPercent: null } };
}

export function progress(value: unknown): Progress {
  const x = value as Partial<Progress> | null;
  return { cursor: Number.isSafeInteger(x?.cursor) ? x!.cursor! : 0, answers: x?.answers ?? {} };
}

export function checkpointStarted(value: unknown) {
  return Number.isSafeInteger((value as Partial<Progress> | null)?.cursor);
}

export function checkpointAssignmentState(status: string, started: boolean): "assigned" | "active" | "submitted" | "reviewed" {
  if (status === checkpointStatus.done) return "reviewed";
  if (status === checkpointStatus.review) return "submitted";
  return started ? "active" : "assigned";
}

function scoreRate(value: unknown) {
  const split = (value as {split?: import("./master").SplitResult} | null)?.split;
  if (split) return split.percent == null ? undefined : split.percent / 100;
  const { correct, total } = (value ?? {}) as { correct?: unknown; total?: unknown };
  if (typeof correct !== "number" || typeof total !== "number" || !Number.isFinite(correct) ||
      !Number.isFinite(total) || total <= 0 || correct < 0 || correct > total) return undefined;
  return correct / total;
}

export async function teacherCheckpointAssignments(teacherId: string) {
  const assigned = await db.$queryRaw<{
    id: string; assignedAt: Date; status: string; name: string; lastName: string | null;
    topic: string | null; scores: unknown; cursor: unknown; revision: "open" | "submitted" | null;
  }[]>`
    SELECT c.id, c."assignedAt", c.status, s.name, s."lastName", c.results->>'topic' AS topic,
           CASE WHEN c.status = ${checkpointStatus.done} THEN c.results->'scores' END AS scores,
           c.answers->'cursor' AS cursor, ${checkpointRevisionPhase} AS revision
      FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
     WHERE s."teacherId" = ${teacherId} AND c.kind = ${checkpointKind}
       AND c.status IN (${checkpointStatus.assigned}, ${checkpointStatus.review}, ${checkpointStatus.done})
     ORDER BY c."assignedAt" DESC, c.id DESC`;
  const withoutScores = assigned.filter(row => row.status === checkpointStatus.done && scoreRate(row.scores) === undefined);
  const older = withoutScores.length ? await db.checkpoint.findMany({
    where: { id: { in: withoutScores.map(row => row.id) }, student: { teacherId }, status: checkpointStatus.done, kind: checkpointKind },
    select: { id: true, results: true, answers: true },
  }) : [];
  const olderRates = new Map(older.map(row => {
    const data = snapshot(row.results);
    return [row.id, data ? scoreRate(checkpointResult(data.definition, progress(row.answers).answers, data.marks, data.multiMode)) : undefined];
  }));
  return assigned.map(row => ({
    id: row.id,
    student: [row.name, row.lastName].filter(Boolean).join(" "),
    topic: row.topic,
    assignedAt: row.assignedAt,
    state: checkpointAssignmentState(row.status, Number.isSafeInteger(row.cursor)),
    revision: row.revision,
    rate: row.status === checkpointStatus.done ? scoreRate(row.scores) ?? olderRates.get(row.id) : undefined,
  }));
}

export function summary(result: { split?: import("./master").SplitResult; correct: number; total: number; topics: { topic: string; correct: number; total: number }[] }) {
  return { correct: result.correct, total: result.total, topics: result.topics, ...(result.split && {split:result.split}) };
}

// Only material already visible in the published answer review belongs in Progress.
export function publishedCheckpointAnswer(id: string, source: ReturnType<typeof checkpointResult>["rows"][number], feedback?: PublishedFeedback) {
  const { key: _key, first: _first, automatic: _automatic, automaticScore:_automaticScore, multiScores: _multiScores, recording, ...row } = source;
  return { ...row, teacherRejected: checkpointTeacherRejected(source), explanation: row.right === false ? row.explanation : undefined, rule: row.right === false ? row.rule : undefined,
    feedback: studentFeedback(feedback), audio: recording ? checkpointRecordingUrl(id, row.id, recording) : undefined };
}

export async function confirmedCheckpointTopics(studentId: string) {
  const records = await db.checkpoint.findMany({
    where: { studentId, kind: checkpointKind, status: checkpointStatus.done },
    orderBy: [{ takenAt: "desc" }, { id: "desc" }],
    select: { id: true, takenAt: true, results: true, answers: true },
  });
  return records.flatMap(row => {
    const data = snapshot(row.results);
    if (!data?.scores) return [];
    const result = checkpointResult(data.definition, progress(row.answers).answers, data.marks, data.multiMode);
    return [{ id: row.id, at: row.takenAt, topic: data.topic, correct: data.scores.split?.percent ?? data.scores.correct, total: data.scores.split?.percent != null ? 100 : data.scores.total,
      topics: checkpointQuestionTopics(result.rows),
      mistakes: checkpointMistakes(result.rows).map(({ row: answer, number }) => ({
        number, row: publishedCheckpointAnswer(row.id, answer, data.publishedFeedback?.[answer.id]),
      })) }];
  });
}
