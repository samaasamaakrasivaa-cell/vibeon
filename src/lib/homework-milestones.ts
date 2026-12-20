import { readHomeworkBatches } from "./class/homework-batches";
import { readWritingWork } from "./homework-writing";

// Sparse server timestamps, scoped to one lesson and one generation. No answer text.
// Called only under the lesson lock; first completion survives later revision cycles.
export const milestonesKey = "homeworkMilestonesV1";
type Milestone = { issued?: number; started?: number; filled?: number; completed?: number;
  lastAction?: number; opened?: number; seen?: number; help?: number; withdrawn?: number;
  returned?: number; resubmitted?: number; saveError?: number; due?: number | null; planVersion?: number };
type Marks = Record<string, Milestone>;
export function milestoneId(id: string, generation: number) { return id + ":" + generation; }
export function milestones(live: unknown): Marks {
  return (live as Record<string, Marks> | null)?.[milestonesKey] ?? {};
}
export function activity(live: unknown, taskId: string, generation: number) {
  return milestones(live)[milestoneId(taskId,generation)] ?? {};
}
export function homeworkPlanVersion(live: unknown, taskId: string, generation: number) {
  return activity(live, taskId, generation).planVersion ?? 0;
}
export function markActivity(live: unknown, ids: string[], events: (Exclude<keyof Milestone, "due" | "planVersion">)[], due?: Date | null, now = Date.now()) {
  const work = readWritingWork(live);
  const next = { ...milestones(live) };
  for (const id of ids) {
    const key = milestoneId(id,work.history?.[id]?.length ?? 0);
    const mark = { ...next[key] };
    // Removal/restoration and teacher revisions reuse the answer generation and sometimes the batch.
    // Invalidate a planned return even if the learner never saw the intervening state.
    if (events.includes("withdrawn") || events.includes("returned")) mark.planVersion = (mark.planVersion ?? 0) + 1;
    for (const event of events) {
      if (event === "lastAction" || event === "returned" || event === "resubmitted") mark[event] = now;
      else mark[event] ??= now;
    }
    if (due !== undefined && mark.due === undefined) mark.due = due?.getTime() ?? null;
    next[key] = mark;
  }
  return next;
}
export function batchAlreadyFinished(live: unknown) {
  const batch = readHomeworkBatches(live)[0];
  const work = readWritingWork(live);
  return !!batch?.taskIds.length && batch.taskIds.every(id =>
    activity(live, id, work.history?.[id]?.length ?? 0).completed);
}
