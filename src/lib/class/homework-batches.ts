export const homeworkBatchKey = "homeworkBatchesV1";
export const legacyHomeworkBatch = "legacy";

export type HomeworkBatch = {
  id: string;
  taskIds: string[];
  issuedAt?: string;
  day?: string;
  closed?: boolean;
  wordPractice?: { issuedAt: string; kinds: string[] };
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
  if (!newBatch && latest?.day === day && !latest.closed && latest.taskIds.length) return [{ ...latest, taskIds: [...latest.taskIds, ...added] }, ...next.slice(1)];
  const issuedAt = at.toISOString();
  return [{ id: issuedAt, issuedAt, day, taskIds: added }, ...next];
}

export function removeTaskFromBatches(batches: HomeworkBatch[], taskId: string) {
  return batches.map(batch => ({ ...batch, taskIds: batch.taskIds.filter(id => id !== taskId) }))
    .filter(batch => batch.taskIds.length > 0 || batch.wordPractice !== undefined);
}

export function closeHomeworkBatch(batches: HomeworkBatch[], batch: HomeworkBatch) {
  return batches.some(({ id }) => id === batch.id)
    ? batches.map((item) => item.id === batch.id ? { ...item, closed: true } : item)
    : [...batches, { ...batch, closed: true }];
}

/** Date the first word assignment in the same live series. A retry or a second
 * kind in that series never changes its date or creates a second assignment. */
export function recordWordPracticeIssue(batches: HomeworkBatch[], kind: string, at: Date, day: string, newBatch: boolean) {
  const [latest, ...older] = batches;
  const issuedAt = at.toISOString();
  if (latest?.day === day && !latest.closed && !newBatch) {
    const practice = latest.wordPractice ?? { issuedAt, kinds: [] };
    if (practice.kinds.includes(kind)) return batches;
    return [{ ...latest, wordPractice: { ...practice, kinds: [...practice.kinds, kind] } }, ...older];
  }
  return [{ id: issuedAt, issuedAt, day, taskIds: [], wordPractice: { issuedAt, kinds: [kind] } }, ...batches];
}

export function wordPracticeAssignments(batches: HomeworkBatch[], activeKinds: string[], from: number, to: number) {
  const dated = new Set<string>();
  const recordedKinds = new Set<string>();
  for (const batch of batches) {
    const practice = batch.wordPractice;
    if (!practice || !Array.isArray(practice.kinds) || !practice.kinds.length) continue;
    const at = Date.parse(practice.issuedAt);
    if (!Number.isFinite(at)) continue;
    practice.kinds.forEach(kind => recordedKinds.add(kind));
    if (at >= from && at < to) dated.add(batch.id);
  }
  return { dated: dated.size, undated: Number(activeKinds.some(kind => !recordedKinds.has(kind))) };
}
