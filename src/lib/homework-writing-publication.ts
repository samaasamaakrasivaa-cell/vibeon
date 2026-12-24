import "server-only";
import { createHash } from "node:crypto";
import { ege38Rules } from "./ege-writing-38";
import { criteriaSlot, criteriaSlots, criteriaWriting, writingField, writingValues, type WritingFeedback, type WritingWork } from "./homework-writing";

type WritingTask = { id: string; type: string; content: string; options?: unknown };
export type WritingAnswer = { id: string; attempts: number; payload: unknown; status?: string };

export function criteriaStoreKey(task: { id: string; type: string }, slot: string) {
  return task.type === "essay" ? task.id : `${task.id}:${slot}`;
}

export function criteriaTaskId(storeKey: string) {
  return storeKey.split(":", 1)[0];
}

export function criteriaKeysForTask(keys: Iterable<string>, taskId: string) {
  return [...keys].filter((key) => key === taskId || key.startsWith(`${taskId}:`));
}

export function ege38Source(work: WritingWork, task: WritingTask, answer: WritingAnswer | undefined, slot?: string) {
  const field = criteriaSlot(task, slot);
  const text = field && answer ? writingValues(task, answer.payload)[field] : undefined;
  // Status is not part of the attempt. A filled essay can be checked before submit.
  if (!criteriaWriting(task) || !field || !answer || !text?.trim()) return null;
  const rounds = (answer.payload as { rounds?: unknown } | null)?.rounds;
  const lastRound = Array.isArray(rounds) ? rounds.at(-1)?.at : undefined;
  const parts = task.type === "essay"
    ? [ege38Rules, task.id, task.content, answer.id, answer.attempts, lastRound, work.exercises[task.id]?.attempts?.length ?? 0, text]
    : [ege38Rules, task.id, field, task.content, answer.id, answer.attempts, lastRound, work.exercises[task.id]?.attempts?.length ?? 0, text];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function currentEge38Publication(work: WritingWork, task: WritingTask, answer: WritingAnswer | undefined, slot?: string) {
  const field = criteriaSlot(task, slot);
  if (!field) return;
  const review = work.ege38ByTask?.[criteriaStoreKey(task, field)];
  if (!review || review.source !== ege38Source(work, task, answer, field)) return;
  return { language: review.language, report: review.published };
}

export function currentEge38Publications(work: WritingWork, task: WritingTask, answer: WritingAnswer | undefined) {
  return Object.fromEntries(criteriaSlots(task).flatMap((slot) => {
    const publication = currentEge38Publication(work, task, answer, slot);
    return publication ? [[slot, publication] as const] : [];
  }));
}

export function mergedCriteriaLanguage(work: WritingWork, task: WritingTask, answer: WritingAnswer | undefined): WritingFeedback | undefined {
  if (task.type === "essay") return currentEge38Publication(work, task, answer)?.language;
  const fields: WritingFeedback["fields"] = {};
  for (const slot of criteriaSlots(task)) {
    const language = currentEge38Publication(work, task, answer, slot)?.language;
    const published = language?.fields[slot] ?? language?.fields.text;
    if (published) fields[slot] = published;
  }
  return Object.keys(fields).length ? { correct: false, fields } : undefined;
}

export function languageForCriteria(language: WritingFeedback, slot: string) {
  const field = language.fields[slot] ?? (slot === "text" ? language.fields.text : undefined);
  return field ? { ...language, fields: { text: field } } : undefined;
}

export function slotLanguageField(language: WritingFeedback | undefined, slot: string) {
  return language?.fields[slot] ?? (slot === "text" ? language?.fields.text : undefined);
}

export function clearCriteriaForTask(work: WritingWork, taskId: string) {
  for (const key of criteriaKeysForTask(Object.keys(work.ege38ByTask ?? {}), taskId)) delete work.ege38ByTask?.[key];
  for (const key of criteriaKeysForTask(Object.keys(work.speaking4ByTask ?? {}), taskId)) delete work.speaking4ByTask?.[key];
}

export function criteriaExamSnapshot(work: WritingWork, taskId: string) {
  const exams = Object.fromEntries(criteriaKeysForTask(Object.keys(work.ege38ByTask ?? {}), taskId)
    .map((key) => [key, work.ege38ByTask![key]]));
  const speech = Object.fromEntries(criteriaKeysForTask(Object.keys(work.speaking4ByTask ?? {}), taskId)
    .map((key) => [key, work.speaking4ByTask![key]]));
  return {
    exam: exams[taskId] ?? (Object.keys(exams).length ? exams : undefined),
    speech: speech[taskId] ?? (Object.keys(speech).length ? speech : undefined),
  };
}

export function taskHasCriteriaWork(work: WritingWork, taskId: string) {
  return criteriaKeysForTask(Object.keys(work.ege38ByTask ?? {}), taskId).length > 0
    || criteriaKeysForTask(Object.keys(work.speaking4ByTask ?? {}), taskId).length > 0
    || Object.keys(work.ege38Approvals ?? {}).some((key) => criteriaTaskId(key) === taskId);
}

// Derived from the exact published field and the current submission key.
export function writingLanguageRevision(attemptKey: string | null, publishedField: unknown) {
  const field = writingField.safeParse(publishedField);
  if (!attemptKey || !field.success) return undefined;
  return createHash("sha256").update(JSON.stringify([attemptKey, field.data])).digest("hex");
}
