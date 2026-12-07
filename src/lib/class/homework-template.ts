import { readHomeworkBatches } from "./homework-batches";

export type HwFields = {
  taskIds: string[];
  extraTaskIds: string[];
  removedTaskIds: string[];
  taskOrder: string[];
  wordTraining: string[];
  teacherComment: string | null;
};

const empty: HwFields = {
  taskIds: [], extraTaskIds: [], removedTaskIds: [], taskOrder: [], wordTraining: [], teacherComment: null,
};

const record = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];

const unique = (ids: string[]) => [...new Set(ids)];

export function homeworkHistoryRestored(live: unknown) {
  return record(live).hwHistoryRestored === true;
}

/** Older releases moved assignments out of the row while a different template was open. */
export function homeworkWithHistory<T extends HwFields>(row: T, live: unknown, templateId: string | null): T {
  if (homeworkHistoryRestored(live)) return row;
  const saved = Object.entries(record(record(live).hwByTemplate))
    // The row is authoritative for the active template, including assignments just removed there.
    .filter(([id]) => id !== templateId)
    .map(([, value]) => record(value));
  if (!saved.length) return row;
  return {
    ...row,
    taskIds: unique([...row.taskIds, ...saved.flatMap((entry) => strings(entry.taskIds))]),
    extraTaskIds: unique([...row.extraTaskIds, ...saved.flatMap((entry) => strings(entry.extraTaskIds))]),
    removedTaskIds: unique([...row.removedTaskIds, ...saved.flatMap((entry) => strings(entry.removedTaskIds))]),
    taskOrder: unique([...row.taskOrder, ...saved.flatMap((entry) => strings(entry.taskOrder))]),
    wordTraining: unique([...row.wordTraining, ...saved.flatMap((entry) => strings(entry.wordTraining))]),
  };
}

export function classroomHomework(row: HwFields & { manual: boolean } | null, live: unknown, templateId: string | null) {
  const { taskIds, extraTaskIds, removedTaskIds, taskOrder, wordTraining, teacherComment, manual } =
    homeworkWithHistory(row ?? { ...empty, manual: true }, live, templateId);
  return { taskIds, extraTaskIds, removedTaskIds, taskOrder, wordTraining, teacherComment, manual, batches: readHomeworkBatches(live) };
}

export function homeworkTaskIds(homework: Pick<HwFields, "taskIds" | "extraTaskIds" | "removedTaskIds">) {
  const removed = new Set(homework.removedTaskIds);
  return unique([...homework.extraTaskIds, ...homework.taskIds]).filter((id) => !removed.has(id));
}
