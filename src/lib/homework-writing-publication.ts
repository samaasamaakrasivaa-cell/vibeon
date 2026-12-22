import "server-only";
import { createHash } from "node:crypto";
import { ege38Rules } from "./ege-writing-38";
import { writingField, writingValues, type WritingWork } from "./homework-writing";

type WritingTask = { id: string; type: string; content: string };
export type WritingAnswer = { id: string; attempts: number; payload: unknown; status?: string };

export function ege38Source(work: WritingWork, task: WritingTask, answer: WritingAnswer | undefined) {
  const text = answer && writingValues(task, answer.payload).text;
  // Status is not part of the attempt. A filled essay can be checked before submit.
  if (task.type !== "essay" || !answer || !text?.trim()) return null;
  const rounds = (answer.payload as { rounds?: unknown } | null)?.rounds;
  const lastRound = Array.isArray(rounds) ? rounds.at(-1)?.at : undefined;
  return createHash("sha256").update(JSON.stringify([
    ege38Rules, task.id, task.content, answer.id, answer.attempts, lastRound, work.exercises[task.id]?.attempts?.length ?? 0, text,
  ])).digest("hex");
}

export function currentEge38Publication(work: WritingWork, task: WritingTask, answer: WritingAnswer | undefined) {
  const review = work.ege38ByTask?.[task.id];
  if (!review || review.source !== ege38Source(work, task, answer)) return;
  return { language: review.language, report: review.published };
}


// Derived from the exact published field and the current submission key.
export function writingLanguageRevision(attemptKey: string | null, publishedField: unknown) {
  const field = writingField.safeParse(publishedField);
  if (!attemptKey || !field.success) return undefined;
  return createHash("sha256").update(JSON.stringify([attemptKey, field.data])).digest("hex");
}
