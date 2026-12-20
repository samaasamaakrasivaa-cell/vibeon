import "server-only";
import { studyHistoryAllowed } from "./study/history-scope";
import type { Prisma } from "@prisma/client";
import { confirmedShortSession, readHomeworkStudyHistory } from "./study/homework-analytics";

type Scope = { lessonId: string; studentId: string };
type Exercise = { id: string; generation: number; planVersion: number };
type Match = { seriesId: string; version: number; issuedAt: number; exercises: Exercise[] };
type Fact = { id: string; shortSessionId?: string; seriesId: string; version: number; exerciseId: string; generation: number; action: string; at: number };
export type OpenedShort = { userId: string; exposure: unknown };

const targetVersion = (e: Exercise) => JSON.stringify([[e.id, e.generation, e.planVersion]]);

// Match planning and reminders: lock the account before the first lesson lock,
// including for legacy written answers. Only an opened, uncredited target
// needs this lock. Ownership, generation and time are rechecked at save.
export async function lockShortAccount(tx: Prisma.TransactionClient, opened: OpenedShort, lessonId: string, taskId: string) {
  if (typeof opened.exposure !== "string" ||
      !/^[a-f0-9-]{36}$/.test(opened.exposure) || !await studyHistoryAllowed(tx, { lessonId, userId: opened.userId })) return;
  const id = "short:" + opened.exposure;
  await tx.$queryRaw`
    SELECT id FROM "User" WHERE id = ${opened.userId} AND role = 'STUDENT'
      AND notify->'homeworkPlanMetricsV1'->'history'->${id}->'target'->>'lessonId' = ${lessonId}
      AND notify->'homeworkPlanMetricsV1'->'history'->${id}->'target'->>'taskId' = ${taskId}
      AND notify->'homeworkPlanMetricsV1'->'history'->${id}->>'openedAt' IS NOT NULL
      AND notify->'homeworkPlanMetricsV1'->'history'->${id}->'homeworkFact' IS NULL
    FOR NO KEY UPDATE`;
}

// Store the reference on the expiring exposure, never a permanent session identifier on a lesson.
export async function linkShortSave(tx: Prisma.TransactionClient, opened: OpenedShort, scope: Scope, edition: Match,
  exercise: Exercise, at: number, factId: string) {
  if (!opened.exposure || !await studyHistoryAllowed(tx, { ...scope, userId: opened.userId })) return false;
  const target = { lessonId: scope.lessonId, taskId: exercise.id, version: targetVersion(exercise), batch: edition.seriesId };
  const id = await confirmedShortSession(tx, opened.userId, scope.studentId, target, opened.exposure, at);
  if (!id) return false;
  // Planning/reminders may hold the user and be waiting for this lesson.
  // Never wait in the opposite order: commit the answer and its ordinary
  // evidence even when this optional short-session credit has to be skipped.
  const [available] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "User" WHERE id = ${opened.userId} AND role = 'STUDENT'
    FOR NO KEY UPDATE SKIP LOCKED`;
  if (!available) return false;
  // Only the first successful action in this exact edition can be credited. Concurrent requests
  // serialize on the same lesson. A retired or previously credited exposure is a no-op.
  const changed = await tx.$executeRaw`
    UPDATE "User" SET notify = jsonb_set(notify, ARRAY['homeworkPlanMetricsV1','history',${id},'homeworkFact'], to_jsonb(${factId}::text))
    WHERE id = ${opened.userId} AND role = 'STUDENT'
      AND notify->'homeworkPlanMetricsV1'->'history'->${id}->>'studentId' = ${scope.studentId}
      AND notify->'homeworkPlanMetricsV1'->'history'->${id}->'target' = ${JSON.stringify(target)}::jsonb
      AND notify->'homeworkPlanMetricsV1'->'history'->${id}->'homeworkFact' IS NULL
      AND (notify->'homeworkPlanMetricsV1'->'history'->${id}->>'at')::bigint >= ${edition.issuedAt}`;
  return changed === 1;
}

export function confirmedShortFacts(notify: unknown, h: Scope & { editions: Match[]; facts: Fact[] }, now: number) {
  const links = new Map<string, string>();
  for (const entry of readHomeworkStudyHistory(notify, h.studentId, -Infinity, now + 1)) {
    if (entry.kind !== "short" || !entry.target || entry.lessonId !== h.lessonId || !entry.openedAt ||
        entry.openedAt < entry.at || entry.target.lessonId !== h.lessonId) continue;
    const fact = "homeworkFact" in entry ? h.facts.find(f => f.id === entry.homeworkFact) :
      h.facts.find(f => f.shortSessionId === entry.id);
    if (!fact || !["saved","checked"].includes(fact.action) || fact.at < entry.openedAt ||
        fact.at > entry.at + entry.minutes * 60_000 || fact.exerciseId !== entry.target.taskId ||
        fact.seriesId !== entry.target.batch) continue;
    const edition = h.editions.find(i => i.seriesId === fact.seriesId && i.version === fact.version);
    const task = edition?.exercises.find(e => e.id === fact.exerciseId && e.generation === fact.generation);
    if (edition && edition.issuedAt <= entry.at && task && targetVersion(task) === entry.target.version) links.set(fact.id, entry.id);
  }
  return links;
}
