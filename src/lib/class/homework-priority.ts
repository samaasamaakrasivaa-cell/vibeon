import type { Prisma } from "@prisma/client";
import { appendPriority, changes, lockedFormat, priorityKey, priorityState, type Priority } from "../homework-priority";
import { homeworkTaskDone } from "../homework-review";
import { readWritingWork, writingLiveKey, type WritingWork } from "../homework-writing";
import type { TaskOptions } from "../tasks/catalog";
import { classroomHomework, homeworkTaskIds } from "./homework-template";
import { readHomeworkBatches } from "./homework-batches";

export { priorities, type Priority } from "../homework-priority";
export type PrioritySnapshot = {
  version: string;
  values: Record<string, Priority>;
  versions: Record<string, number>;
  personal: string[];
  locked: string[];
  overrides: Record<string, boolean>;
};

// The department-wide priority log is authoritative. Store only audience and
// withdrawal exceptions here, never a second category or separate due date.
type Scope = { generation: number; version: number; personal: boolean };
type Settings = {
  revision: number;
  tasks: Record<string, Scope>;
  // null distinguishes an explicit whole-group decision from a legacy withdrawal.
  assignments: Record<string, boolean | null>;
};
type PriorityWork = WritingWork & { priorityV1?: Settings };
export type PriorityHomework = Parameters<typeof classroomHomework>[0];

export function priorityAllowed(task: { id: string; type: string; content: string; options: unknown; hidden?: boolean; section?: string }) {
  const options = task.options as TaskOptions | null;
  return !task.hidden && !options?.teacherOnly && !lockedFormat(options) && task.section !== "words" &&
    homeworkTaskDone(task, undefined) !== null;
}

function settings(work: PriorityWork): Settings {
  return work.priorityV1 ?? { revision: 0, tasks: {}, assignments: {} };
}

export function priorityScope(live: unknown) {
  const work = readWritingWork(live);
  const scope = settings(work);
  const ids = new Set([...Object.keys(scope.tasks), ...Object.keys(changes(live)).map(key => key.slice(0,key.lastIndexOf(":")))]);
  const values: Record<string, Priority> = {}, versions: Record<string, number> = {};
  const personal: string[] = [];
  for (const id of ids) {
    const generation = work.history?.[id]?.length ?? 0;
    const state = priorityState(live, id, generation);
    values[id] = state.priority;
    versions[id] = state.version;
    const saved = scope.tasks[id];
    // Changes made from the individual editor (including a new generation)
    // have no matching group decision and must be preserved unless opted in.
    if (saved?.generation === generation && saved.version === state.version ? saved.personal : state.version > 0) personal.push(id);
  }
  return { revision:scope.revision, values, versions, personal };
}

export function priorityOf(live: unknown, taskId: string): Priority {
  return priorityState(live,taskId,readWritingWork(live).history?.[taskId]?.length ?? 0).priority;
}

export function assignmentOverrides(live: unknown, homework: PriorityHomework, templateId: string | null) {
  const selection = classroomHomework(homework, live, templateId);
  const assigned = new Set(homeworkTaskIds(selection));
  const result: Record<string, boolean> = {};
  // Legacy manual withdrawals removed the id from the assignment, but not from its batch.
  const withdrawn = [...selection.removedTaskIds, ...(selection.manual ? selection.batches.flatMap(b => b.taskIds) : [])];
  for (const id of withdrawn) if (!assigned.has(id)) result[id] = false;
  for (const [id, value] of Object.entries(settings(readWritingWork(live)).assignments)) {
    if (value === null) delete result[id];
    else result[id] = value;
  }
  return result;
}

function update(live: unknown, fn: (draft: Settings, work: WritingWork, next: Record<string, unknown>) => void): Prisma.InputJsonValue {
  const work = readWritingWork(live);
  const before = settings(work);
  const draft = { revision: before.revision + 1, tasks: { ...before.tasks }, assignments: { ...before.assignments } };
  const next = { ...(live as object), [writingLiveKey]: { ...work, priorityV1: draft } };
  fn(draft, work, next);
  return JSON.parse(JSON.stringify(next));
}

export function recordAssignment(live: unknown, ids: string[], on: boolean, personal: boolean) {
  return update(live, draft => {
    for (const id of ids) draft.assignments[id] = personal ? on : null;
  });
}

/** Categories selected before assignment do not create an assignment or a deadline. */
export function recordPriorities(live: unknown, tasks: Map<string, string>, value: Priority, personal: boolean, dueAt: Date | null, now: number) {
  return update(live, (draft, work, next) => {
    for (const [id,batch] of tasks) {
      const generation = work.history?.[id]?.length ?? 0;
      if (priorityState(next,id,generation).priority !== value)
        next[priorityKey] = appendPriority(next,id,generation,batch,value,batch === "prepared" ? null : dueAt,now);
      draft.tasks[id] = { generation, version: priorityState(next,id,generation).version, personal };
    }
  });
}

/** Called under the same lesson lock, after recordHomeworkIssue has created the real batch. */
export function bindPreparedPriorities(live: Prisma.InputJsonValue, ids: string[], dueAt: Date | null) {
  const work = readWritingWork(live);
  const history = changes(live);
  const pending = ids.filter(id => history[id+":"+(work.history?.[id]?.length ?? 0)]?.at(-1)?.batch === "prepared");
  if (!pending.length) return live;
  const batches = readHomeworkBatches(live);
  const personal = new Set(priorityScope(live).personal);
  const now = Date.now();
  return update(live, (draft, _, next) => {
    for (const id of pending) {
      const batch = batches.find(b => b.taskIds.includes(id));
      if (!batch) continue;
      const generation = work.history?.[id]?.length ?? 0;
      next[priorityKey] = appendPriority(next,id,generation,batch.id,priorityOf(live,id),dueAt,now);
      draft.tasks[id] = { generation, version:priorityState(next,id,generation).version, personal:personal.has(id) };
    }
  });
}
