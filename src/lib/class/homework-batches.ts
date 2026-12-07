export const homeworkBatchKey = "homeworkBatchesV1";
export const legacyHomeworkBatch = "legacy";

export type HomeworkBatch = {
  id: string;
  taskIds: string[];
  issuedAt?: string;
  day?: string;
  closed?: boolean;
};

export function readHomeworkBatches(live: unknown): HomeworkBatch[] {
  const batches = (live as Record<string, unknown> | null)?.[homeworkBatchKey];
  return Array.isArray(batches) ? batches.filter((batch): batch is HomeworkBatch =>
    !!batch && typeof batch.id === "string" && Array.isArray(batch.taskIds)) : [];
}

/** The assignment is authoritative. Older data without issue times stays together. */
export function homeworkBatchesForTasks(batches: HomeworkBatch[], taskIds: string[]) {
  const ids = new Set(taskIds);
  const active = batches.flatMap((batch) => {
    const assigned = batch.taskIds.filter((id) => ids.delete(id));
    return assigned.length ? [{ ...batch, taskIds: assigned }] : [];
  });
  if (ids.size) {
    const earlier = active.find((batch) => batch.id === legacyHomeworkBatch);
    if (earlier) earlier.taskIds.push(...ids);
    else active.push({ id: legacyHomeworkBatch, taskIds: [...ids] });
  }
  return active;
}

export function recordHomeworkIssue(batches: HomeworkBatch[], existingIds: string[], addedIds: string[], at: Date, day: string, newBatch = false) {
  const known = new Set(batches.flatMap((batch) => batch.taskIds));
  const existing = new Set(existingIds);
  const earlier = [...existing].filter((id) => !known.has(id));
  const added = [...new Set(addedIds)].filter((id) => !existing.has(id) && !known.has(id));
  let next = batches;
  if (earlier.length) {
    next = batches.some((batch) => batch.id === legacyHomeworkBatch)
      ? batches.map((batch) => batch.id === legacyHomeworkBatch ? { ...batch, taskIds: [...batch.taskIds, ...earlier] } : batch)
      : [...batches, { id: legacyHomeworkBatch, taskIds: earlier }];
  }
  if (!added.length) return next;
  const [latest] = next;
  if (!newBatch && latest?.day === day && !latest.closed) return [{ ...latest, taskIds: [...latest.taskIds, ...added] }, ...next.slice(1)];
  const issuedAt = at.toISOString();
  return [{ id: issuedAt, issuedAt, day, taskIds: added }, ...next];
}

export function closeHomeworkBatch(batches: HomeworkBatch[], batch: HomeworkBatch) {
  return batches.some(({ id }) => id === batch.id)
    ? batches.map((item) => item.id === batch.id ? { ...item, closed: true } : item)
    : [...batches, { ...batch, closed: true }];
}
