import "server-only";
import { db } from "../db";
import { checkpointKind, checkpointStatus, checkpointDefinition, type Definition, type Answers, type Marks } from "./definition";
import type { CheckpointLanguage } from "./language";

export type Snapshot = { definition: Definition; topic: string; scores?: ReturnType<typeof summary>; marks?: Marks;
  language?: Record<string, CheckpointLanguage> };
export type Progress = { cursor: number; answers: Answers };

export function snapshot(value: unknown): Snapshot | null {
  const x = value as Snapshot | null;
  return x && typeof x.topic === "string" && checkpointDefinition.safeParse(x.definition).success ? x : null;
}

export function progress(value: unknown): Progress {
  const x = value as Partial<Progress> | null;
  return { cursor: Number.isSafeInteger(x?.cursor) ? x!.cursor! : 0, answers: x?.answers ?? {} };
}

export function summary(result: { correct: number; total: number; topics: { topic: string; correct: number; total: number }[] }) {
  return { correct: result.correct, total: result.total, topics: result.topics };
}

export async function confirmedCheckpointTopics(studentId: string) {
  const records = await db.checkpoint.findMany({
    where: { studentId, kind: checkpointKind, status: checkpointStatus.done },
    orderBy: [{ takenAt: "desc" }, { id: "desc" }],
    select: { id: true, takenAt: true, results: true },
  });
  return records.flatMap(row => {
    const data = snapshot(row.results);
    return data?.scores ? [{ id: row.id, at: row.takenAt, topic: data.topic, ...data.scores }] : [];
  });
}
