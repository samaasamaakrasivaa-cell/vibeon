import { legacyHomeworkBatch } from "../class/homework-batches";
import { lockedFormat, required } from "../homework-priority";
import { homeworkUrl, type StepInfo } from "../homework-progress";

export function canPlanStep(step: StepInfo, options: unknown) {
  const o = options as { limitSec?: number; teacherOnly?: boolean; hidden?: boolean } | null;
  return !step.locked && !lockedFormat(options) && !o?.hidden && !o?.teacherOnly &&
    (!o?.limitSec || step.type === "speak" || step.type === "record");
}

export function runningTimer(live: unknown) {
  const timer = (live as { timer?: { left?: number; endsAt?: number } } | null)?.timer;
  return !!timer && (timer.left !== undefined ? timer.left > 0 : (timer.endsAt ?? 0) > Date.now());
}

export type HomeworkTarget = {
  lessonId: string;
  batch: string;
  taskId: string | null; // null means the remaining work of this exact batch
  version: string;
};

const id = (v: unknown) => typeof v === "string" && /^[\w-]{1,100}$/.test(v);

export function isHomeworkTarget(value: unknown): value is HomeworkTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const t = value as Partial<HomeworkTarget>;
  return Object.keys(t).length === 4 && id(t.lessonId) && (t.taskId === null || id(t.taskId)) &&
    typeof t.batch === "string" && /^[\w.:+-]{1,100}$/.test(t.batch) &&
    typeof t.version === "string" && t.version.length > 0 && t.version.length <= 65536;
}

const batchOf = (s: StepInfo) => s.batch ?? legacyHomeworkBatch;

// Include completed steps and materials so completing one item moves the suggestion
// within the same batch, but replacing, removing or reassigning it invalidates a plan.
export function homeworkTargetVersion(steps: readonly Pick<StepInfo, "id" | "generation" | "planVersion">[]) {
  return JSON.stringify([...steps].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map(s => [s.id, s.generation, s.planVersion ?? 0]));
}

export function homeworkTarget(lessonId: string, steps: StepInfo[], step: StepInfo, series = false): HomeworkTarget {
  const batch = batchOf(step);
  return { lessonId, batch, taskId: series ? null : step.id,
    version: homeworkTargetVersion(series ? steps.filter(s => batchOf(s) === batch) : [step]) };
}

// Narrow projection for synthetic checks. In production, always load the row with
// homeworkFor({ studentId }, [target.lessonId], tx) in the caller's access scope.
type HomeworkRow = {
  lesson: { id: string; live?: unknown; homework: { dueAt: Date | null } | null };
  title: string;
  groupTimer?: unknown;
  assignedTasks: { id: string; title: string; options?: unknown }[];
  steps: StepInfo[];
  actions: StepInfo[];
};
type Resolution = { status: "unavailable" | "done" } |
  { status: "open"; step: StepInfo; href: string; title: string; index: number; dueAt: Date | null };

export function resolveHomeworkTarget(row: HomeworkRow | undefined, target: HomeworkTarget): Resolution {
  if (!row?.lesson.homework || !isHomeworkTarget(target) || row.lesson.id !== target.lessonId)
    return { status: "unavailable" };
  const matches = (s: StepInfo) => batchOf(s) === target.batch && (target.taskId === null || target.taskId === s.id);
  const scope = row.steps.filter(matches);
  if (!scope.length || homeworkTargetVersion(scope) !== target.version) return { status: "unavailable" };

  // Keep the P1 priority and recalculate the first missing line from current answers.
  const step = row.actions.find(matches);
  if (!step) {
    const exercises = scope.filter(s => s.phase !== "material");
    return { status: exercises.length && exercises.every(s => s.phase === "completed") ? "done" : "unavailable" };
  }
  const task = row.assignedTasks.find(t => t.id === step.id);
  if (!task || !canPlanStep(step, task.options) || runningTimer(row.lesson.live) || runningTimer({ timer: row.groupTimer })) return { status: "unavailable" };
  return {
    status: "open", step, title: task.title.trim() || row.title,
    dueAt: required(step) && step.priorityDue !== null ? row.lesson.homework.dueAt : null,
    index: row.steps.findIndex(s => s.id === step.id) + 1,
    href: homeworkUrl(row.lesson.id, { ...step, planVersion: step.planVersion ?? 0 }),
  };
}
