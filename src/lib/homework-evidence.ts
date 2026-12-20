import "server-only";
import { Prisma, type User } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { homeworkBatchesForTasks } from "./class/homework-batches";
import { classroomHomework, homeworkTaskIds } from "./class/homework-template";
import { priorityState } from "./homework-priority";
import { describeHomework, type StepInfo } from "./homework-progress";
import { isAssignedHomeworkTask } from "./homework-review";
import { readWritingWork } from "./homework-writing";

type Tx = Prisma.TransactionClient;
type Scope = { teacherId: string; studentId: string; lessonId: string };
type Exercise = {
  id: string; generation: number; format: string; tracked: boolean;
  priority: "required" | "recommended" | "optional"; blocked: boolean; count: number;
};
type Edition = { seriesId: string; version: number };
type Change = Edition & {
  issuedAt: number; dueAt: number | null; nextLessonAt?: number;
  reason: "issued" | "added" | "reduced" | "changed";
  observed: boolean; categoriesEnabled: boolean;
  set: Exercise[]; remove: string[];
};
type Issue = Omit<Change, "set" | "remove"> & { exercises: Exercise[]; withdrawnAt?: number };
type Action = "started" | "saved" | "checked" | "submitted" | "completed" | "returned" |
  "resubmitted" | "accepted" | "blocked" | "unblocked";
export type HomeworkSignal = {
  exerciseId: string; action: Action; at?: number; filled?: number; skipped?: number;
  recording?: boolean; reopen?: boolean;
};
type Fact = Edition & Omit<HomeworkSignal, "recording" | "reopen"> & {
  at: number; generation: number; attempt: number; cycle: number;
};
type History = Scope & { changes: Change[]; facts: Fact[] };
const key = "homeworkEvidenceV1";

function history(live: unknown, scope: Scope): History {
  const h = (live as Record<string, History> | null)?.[key];
  if (h?.lessonId === scope.lessonId && h.studentId === scope.studentId && h.teacherId === scope.teacherId &&
      Array.isArray(h.changes) && Array.isArray(h.facts)) return h;
  return { ...scope, changes: [], facts: [] };
}

// Keep the first snapshot and append deltas: assigning one exercise at a time stays linear on disk.
function editions(h: History, all = false) {
  const current = new Map<string, Issue>();
  const result: Issue[] = [];
  for (const { set, remove, ...change } of h.changes) {
    const prior = current.get(change.seriesId);
    const tasks = new Map(prior?.exercises.map(e => [e.id, e]));
    for (const id of remove) tasks.delete(id);
    for (const e of set) tasks.set(e.id, e);
    const issue = { ...change, exercises: [...tasks.values()] };
    current.set(issue.seriesId, issue);
    if (all) result.push(issue);
  }
  return all ? result : [...current.values()];
}

async function write(tx: Tx, h: History) {
  await tx.$executeRaw`UPDATE "LessonInstance" SET live = jsonb_set(coalesce(nullif(live,'null'::jsonb),'{}'::jsonb),
    '{homeworkEvidenceV1}', ${JSON.stringify(h)}::jsonb)
    WHERE id = ${h.lessonId} AND "teacherId" = ${h.teacherId} AND "studentId" = ${h.studentId}`;
}

/** Called after assignment/priority writes, under the recipient's lesson lock in the same transaction. */
export async function syncHomeworkSeries(tx: Tx, lessonId: string, issued?: Date) {
  const lesson = await tx.lessonInstance.findUniqueOrThrow({ where: { id: lessonId },
    select: { live: true, teacherId: true, studentId: true, homework: true, templateId: true } });
  const { teacherId, studentId, live, homework } = lesson;
  if (!teacherId || !studentId || !homework) return;
  const h = history(live, { lessonId, teacherId, studentId });
  const selection = classroomHomework(homework, live, lesson.templateId);
  const ids = homeworkTaskIds(selection);
  const pool = await tx.task.findMany({ where: {
    template: { unit: { course: { teacherId } } },
    OR: [{ id: { in: ids } }, ...(!selection.manual && lesson.templateId ? [{ templateId: lesson.templateId }] : [])],
  }, select: { id: true, type: true, content: true, options: true, section: true, hidden: true } });
  const tasks = new Map(pool.filter(t => isAssignedHomeworkTask(t, selection)).map(t => [t.id, t]));
  const batches = homeworkBatchesForTasks(selection.batches, [...tasks.keys()]);
  const work = readWritingWork(live);
  const previous = new Map(editions(h).map(i => [i.seriesId, i]));
  const at = issued?.getTime() ?? Date.now();
  const length = h.changes.length;
  for (const seriesId of new Set([...previous.keys(), ...batches.map(b => b.id)])) {
    const before = previous.get(seriesId);
    const batch = batches.find(b => b.id === seriesId);
    const old = new Map(before?.exercises.map(e => [e.id, e]));
    const set: Exercise[] = [];
    let added = false;
    for (const id of batch?.taskIds ?? []) {
      const t = tasks.get(id)!;
      const generation = work.history?.[id]?.length ?? 0;
      const { phase, count } = describeHomework(t, {});
      const { priority } = priorityState(live, id, generation);
      const e: Exercise = { id, format: t.type, generation, count, tracked: phase !== "material", blocked: phase === "blocked",
        priority: priority === "essential" ? "required" : priority === "extra" ? "optional" : priority };
      if (!old.has(id)) added = true;
      if (!isDeepStrictEqual(old.get(id), e)) set.push(e);
      old.delete(id);
    }
    const remove = [...old.keys()];
    const deadline = homework.dueAt?.getTime() ?? null;
    const dueAt = deadline !== null && deadline < at &&
      (!before || set.some(e => e.priority === "required" && e.tracked &&
        !before.exercises.some(prior => prior.id === e.id && prior.priority === "required"))) ? null :
      before && deadline !== null && deadline < before.issuedAt ? before.dueAt : deadline;
    if (!set.length && !remove.length && before?.dueAt === dueAt) continue;
    // A restore or the first encounter with a legacy series is not proof of initial membership.
    const fresh = !!issued && seriesId === issued.toISOString() && batch?.issuedAt === seriesId;
    // A prior classroom answer has no observed start in this assignment.
    const inherited = fresh && !before && (await tx.answer.findMany({ where: {
      lessonInstanceId: lessonId, studentId, taskId: { in: set.map(e => e.id) },
    }, select: { payload: true } })).some(a => Object.keys(a.payload ?? {}).length > 0);
    const next = fresh && !before ? await tx.lessonInstance.findFirst({
      where: { teacherId, studentId, id: { not: lessonId }, startsAt: { gt: issued }, status: "PLANNED" },
      orderBy: { startsAt: "asc" }, select: { startsAt: true },
    }) : null;
    const version = (before?.version ?? 0) + 1;
    h.changes.push({ seriesId, version, issuedAt: at, dueAt, nextLessonAt: next?.startsAt.getTime() ?? before?.nextLessonAt,
      observed: before?.observed ?? (fresh && !inherited), categoriesEnabled: true,
      reason: !before && fresh ? "issued" : remove.length ? "reduced" : added && before ? "added" : "changed",
      set, remove });
    for (const e of set) {
      const prior = before?.exercises.find(x => x.id === e.id);
      if (e.blocked || prior?.blocked) append(h, { seriesId, version }, e,
        { exerciseId: e.id, action: e.blocked ? "blocked" : "unblocked", at });
    }
  }
  if (length !== h.changes.length) await write(tx, h);
}

function append(h: History, edition: Edition, e: Exercise, signal: HomeworkSignal) {
  const { seriesId, version } = edition;
  const { exerciseId, action, recording, filled, skipped } = signal;
  const generation = e.generation;
  const events = h.facts.filter(f => f.seriesId === seriesId && f.exerciseId === exerciseId && f.generation === generation);
  const prior = events.at(-1);
  let attempt = prior?.attempt ?? 1;
  let cycle = prior?.cycle ?? 0;
  const last = events.findLast(f => !["blocked", "unblocked"].includes(f.action));
  if (action === "blocked" || action === "unblocked") {
    if (events.findLast(f => ["blocked", "unblocked"].includes(f.action))?.action === action) return;
  } else {
    if (last?.action === "returned" && ["saved", "resubmitted"].includes(action)) {
      attempt++;
      cycle++;
    } else if ((recording || signal.reopen) && last) attempt++;
    if (events.some(f => f.attempt === attempt && f.action === action)) return;
    if ((action === "started" || action === "saved") && !recording &&
        events.some(f => f.attempt === attempt && f.action === "completed")) return;
  }
  h.facts.push({ seriesId, version, exerciseId, generation, attempt, cycle, action,
    at: Math.max(signal.at ?? Date.now(), prior?.at ?? 0), filled, skipped });
}

/** Only server-derived counters. Replayed autosaves do not add one row per keystroke. */
export async function recordHomeworkActions(tx: Tx, lessonId: string, signals: HomeworkSignal[]) {
  if (!signals.length) return;
  const read = () => tx.$queryRaw<(Scope & { live: unknown })[]>`
    SELECT id AS "lessonId", "studentId", "teacherId", jsonb_build_object('homeworkEvidenceV1', live->'homeworkEvidenceV1') AS live
    FROM "LessonInstance" WHERE id = ${lessonId} AND live ? 'homeworkEvidenceV1' FOR UPDATE`;
  let [row] = await read();
  if (!row) {
    // Older assignments can still accumulate new cycles, with unknown initial history.
    await syncHomeworkSeries(tx, lessonId);
    [row] = await read();
    if (!row) return;
  }
  const h = history(row.live, { lessonId, studentId: row.studentId, teacherId: row.teacherId });
  const current = editions(h);
  const length = h.facts.length;
  for (const signal of signals) {
    const issue = current.find(i => i.exercises.some(e => e.id === signal.exerciseId));
    const e = issue?.exercises.find(e => e.id === signal.exerciseId);
    if (!issue || !e?.tracked) continue;
    append(h, issue, e, signal);
  }
  if (length !== h.facts.length) await write(tx, h);
}

export function learnerSignals(step: StepInfo, checked: boolean, at: number): HomeworkSignal[] {
  const exerciseId = step.id;
  const signals: HomeworkSignal[] = [{ exerciseId, action: "started", at }, { exerciseId, action: "saved", at }];
  if (checked) signals.push({ exerciseId, action: "checked", at });
  if (step.phase === "completed") signals.push({ exerciseId, action: "completed", at, filled: step.filled, skipped: step.skipped });
  return signals;
}

/** Server-only input to Roadmap. Never send live, answers, recordings or individual facts to the browser. */
export async function loadHomeworkEvidence(tx: Tx, user: Pick<User, "id" | "role">, lessonIds: string[], studentId?: string) {
  const issues: (Issue & Scope)[] = [];
  const facts: (Fact & Scope & { id: string })[] = [];
  if (user.role !== "TEACHER" || !lessonIds.length) return { issues, facts };
  const rows = await tx.lessonInstance.findMany({ where: { id: { in: lessonIds }, teacherId: user.id,
    student: { teacherId: user.id, ...(studentId ? { id: studentId } : {}) } },
    select: { id: true, studentId: true, live: true } });
  for (const row of rows) {
    if (!row.studentId) continue;
    const scope = { lessonId: row.id, teacherId: user.id, studentId: row.studentId };
    const h = history(row.live, scope);
    const versions = editions(h, true);
    const withdrawn = new Map<string, number>();
    for (const change of h.changes) {
      if (!change.remove.length) continue;
      const reassigned = change.remove.every(id => h.changes.some(v => v.seriesId !== change.seriesId &&
        v.issuedAt === change.issuedAt && v.set.some(e => e.id === id && e.generation > 0)));
      const empty = versions.some(v => v.seriesId === change.seriesId && v.version === change.version && !v.exercises.length);
      if (empty && !reassigned && !withdrawn.has(change.seriesId)) withdrawn.set(change.seriesId, change.issuedAt);
    }
    for (const issue of versions) {
      const at = withdrawn.get(issue.seriesId);
      issues.push({ ...scope, ...issue, withdrawnAt: at && at >= issue.issuedAt ? at : undefined });
    }
    h.facts.forEach((f, index) => facts.push({ ...scope, ...f, id: row.id + ":" + index }));
  }
  return { issues, facts };
}
