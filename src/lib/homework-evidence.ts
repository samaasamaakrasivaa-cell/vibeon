import "server-only";
import { studyHistoryAllowed } from "./study/history-scope";
import { confirmedShortFacts, linkShortSave, type OpenedShort } from "./homework-short-evidence";
import { Prisma, type User } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { homeworkBatchesForTasks } from "./class/homework-batches";
import { classroomHomework, homeworkTaskIds } from "./class/homework-template";
import { homeworkPlanVersion } from "./homework-milestones";
import { priorityState } from "./homework-priority";
import { progressOf } from "./tasks/progress";
import type { TaskOptions, TaskType } from "./tasks/catalog";
import { describeHomework, type StepInfo } from "./homework-progress";
import { isAssignedHomeworkTask } from "./homework-review";
import { LEVELS } from "./roadmap/cefr";
import type { HomeworkIssue } from "./roadmap/homework-completion";
import { partsIn } from "./time";
import { readWritingWork } from "./homework-writing";

type Tx = Prisma.TransactionClient;
type Scope = { teacherId: string; studentId: string; lessonId: string };
type Exercise = {
  id: string; generation: number; planVersion: number; format: string; tracked: boolean;
  priority: "required" | "recommended" | "optional"; blocked: boolean; count: number;
};
type Edition = { seriesId: string; version: number };
type Issue = Edition & {
  issuedAt: number; dueAt: number | null; nextLessonAt?: number;
  reason: "issued" | "added" | "reduced" | "changed";
  observed: boolean; categoriesEnabled: boolean; shortSessionActionsObserved?: boolean;
  exercises: Exercise[]; withdrawnAt?: number;
  comparison?: HomeworkIssue["comparison"];
};
type Action = "started" | "saved" | "checked" | "submitted" | "completed" | "returned" |
  "resubmitted" | "accepted" | "blocked" | "unblocked";
export type HomeworkSignal = {
  exerciseId: string; action: Action; at?: number; filled?: number; skipped?: number;
  recording?: boolean; reopen?: boolean;
  accuracy?: { rubric: string; correct: number; total: number };
};
type Fact = Edition & Omit<HomeworkSignal, "recording" | "reopen"> & {
  id: string; at: number; generation: number; attempt: number; cycle: number;
};
type History = Scope & { editions: Issue[]; facts: Fact[] };
const key = "homeworkObservationV1";

function history(live: unknown, scope: Scope): History {
  const h = (live as Record<string, History> | null)?.[key];
  if (h?.lessonId === scope.lessonId && h.studentId === scope.studentId && h.teacherId === scope.teacherId &&
      Array.isArray(h.editions) && Array.isArray(h.facts)) return h;
  return { ...scope, editions: [], facts: [] };
}

/** Compact observations for a recipient already checked by the report. */
export function readHomeworkObservation(live: unknown, scope: Scope) {
  const ledger = history(live, scope);
  return {
    issues: ledger.editions.map(issue => ({ ...issue, ...scope })),
    facts: ledger.facts.map(fact => ({ ...fact, ...scope, id: JSON.stringify([scope.studentId, scope.lessonId, fact.id]) })),
  };
}

// Wire format consumed by the server-side HomeworkReport projection (#547).
function currentSeries(h: History) {
  return new Map(h.editions.map(i => [i.seriesId, i]));
}

async function write(tx: Tx, h: History) {
  await tx.$executeRaw`UPDATE "LessonInstance" SET live = jsonb_set(coalesce(nullif(live,'null'::jsonb),'{}'::jsonb),
    '{homeworkObservationV1}', ${JSON.stringify(h)}::jsonb)
    WHERE id = ${h.lessonId} AND "teacherId" = ${h.teacherId} AND "studentId" = ${h.studentId}`;
}

// Capture the recipient's context once. Neither a reporting window nor a feature flag proves use.
async function comparisonAtIssue(tx: Tx, teacherId: string, studentId: string, issued: Date): Promise<Issue["comparison"]> {
  const student = await tx.student.findFirst({
    where: { id: studentId, teacherId },
    select: {
      level: true, timezone: true, userId: true, user: { select: { timezone: true } },
      _count: { select: { lessons: { where: {
        teacherId, status: "DONE", isTrial: false,
        startsAt: { gte: new Date(+issued - 28 * 86400000), lt: issued },
      } } } },
    },
  });
  if (!student) return;
  // Match the schedule and study planner. Only unlinked learners use the teacher's profile entry.
  const timezone = student.userId === null ? student.timezone : student.user?.timezone;
  const level = LEVELS.find(value => value === student.level?.trim().toUpperCase());
  if (!level || !timezone) return;
  const lessons = student._count.lessons;
  if (!lessons) return;
  const frequency = lessons <= 4 ? "done28d:1-4" : lessons <= 8 ? "done28d:5-8" : "done28d:9+";
  let calendar: string;
  try {
    calendar = partsIn(issued, timezone).dow < 5 ? "mon-fri" : "sat-sun";
  } catch {
    // An unsupported time zone cannot be silently replaced by the server's calendar.
    return;
  }
  return { variant: "standard-v1", level, frequency, calendar };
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
  const previous = currentSeries(h);
  const at = issued?.getTime() ?? Date.now();
  const length = h.editions.length;
  for (const seriesId of new Set([...previous.keys(), ...batches.map(b => b.id)])) {
    const before = previous.get(seriesId);
    const batch = batches.find(b => b.id === seriesId);
    const old = new Map(before?.exercises.map(e => [e.id, e]));
    const exercises: Exercise[] = [];
    let added = false, changed = false;
    for (const id of batch?.taskIds ?? []) {
      const t = tasks.get(id)!;
      const generation = work.history?.[id]?.length ?? 0;
      const { phase, count } = describeHomework(t, {});
      const { priority } = priorityState(live, id, generation);
      const planVersion = homeworkPlanVersion(live, id, generation);
      const e: Exercise = { id, format: t.type, generation, planVersion, count, tracked: phase !== "material", blocked: phase === "blocked",
        priority: priority === "essential" ? "required" : priority === "extra" ? "optional" : priority };
      if (!old.has(id)) added = true;
      if (!isDeepStrictEqual(old.get(id), e)) changed = true;
      exercises.push(e);
      old.delete(id);
    }
    const removed = [...old.values()];
    const deadline = homework.dueAt?.getTime() ?? null;
    const dueAt = deadline !== null && deadline < at &&
      (!before || exercises.some(e => e.priority === "required" && e.tracked &&
        !before.exercises.some(prior => prior.id === e.id && prior.priority === "required"))) ? null :
      before && deadline !== null && deadline < before.issuedAt ? before.dueAt : deadline;
    if (!changed && !removed.length && before?.dueAt === dueAt) continue;
    // The old answer still belongs to the original issue after Assign again.
    if (!exercises.length && removed.some(e => (work.history?.[e.id]?.length ?? 0) === e.generation)) {
      for (const edition of h.editions) {
        if (edition.seriesId === seriesId) edition.withdrawnAt ??= at;
      }
    }
    // A restore or the first encounter with a legacy series is not proof of initial membership.
    const fresh = issued !== undefined && seriesId === issued.toISOString() && batch?.issuedAt === seriesId;
    // A prior classroom answer has no observed start in this assignment.
    const inherited = fresh && !before && (await tx.answer.findMany({ where: {
      lessonInstanceId: lessonId, studentId, taskId: { in: exercises.map(e => e.id) },
    }, select: { payload: true } })).some(a => Object.keys(a.payload ?? {}).length > 0);
    const next = fresh && !before ? await tx.lessonInstance.findFirst({
      where: { teacherId, studentId, id: { not: lessonId }, startsAt: { gt: issued }, status: "PLANNED" },
      orderBy: { startsAt: "asc" }, select: { startsAt: true },
    }) : null;
    const version = (before?.version ?? 0) + 1;
    const required = (list: Exercise[]) => list.filter(e => e.tracked && e.priority === "required").length;
    const reduced = before && required(exercises) < required(before.exercises);
    h.editions.push({ seriesId, version, issuedAt: at, dueAt, nextLessonAt: next?.startsAt.getTime() ?? before?.nextLessonAt,
      shortSessionActionsObserved: await studyHistoryAllowed(tx, { lessonId, studentId }),
      comparison: fresh && !before && !inherited ? await comparisonAtIssue(tx, teacherId, studentId, issued) : before?.comparison,
      observed: before?.observed ?? (fresh && !inherited), categoriesEnabled: true,
      reason: !before && fresh ? "issued" : reduced || removed.length ? "reduced" : added && before ? "added" : "changed",
      exercises });
    for (const e of exercises) {
      const prior = before?.exercises.find(x => x.id === e.id);
      if (e.blocked || prior?.blocked) append(h, { seriesId, version }, e,
        { exerciseId: e.id, action: e.blocked ? "blocked" : "unblocked", at });
    }
  }
  if (length !== h.editions.length) await write(tx, h);
}

function append(h: History, edition: Edition, e: Exercise, signal: HomeworkSignal, linked = false) {
  const { seriesId, version } = edition;
  const { exerciseId, action, recording, filled, skipped, accuracy } = signal;
  const generation = e.generation;
  const events = h.facts.filter(f => f.seriesId === seriesId && f.exerciseId === exerciseId && f.generation === generation);
  const prior = events.at(-1);
  const at = Math.max(signal.at ?? Date.now(), prior?.at ?? 0);
  let attempt = prior?.attempt ?? 1;
  let cycle = prior?.cycle ?? 1;
  const last = events.findLast(f => !["blocked", "unblocked"].includes(f.action));
  if (action === "blocked" || action === "unblocked") {
    if (events.findLast(f => ["blocked", "unblocked"].includes(f.action))?.action === action) return;
  } else {
    if (last?.action === "returned" && ["saved", "resubmitted"].includes(action)) {
      attempt++;
      cycle++;
    } else if ((recording || signal.reopen) && last) attempt++;
    // Retain meaningful returns to a draft without collecting typing activity.
    const previous = events.findLast(f => f.attempt === attempt && f.action === action);
    if (!linked && previous && (action !== "saved" || (previous.filled === filled && at - previous.at < 300_000))) return;
    if (!linked && (action === "started" || action === "saved") && !recording &&
        events.some(f => f.attempt === attempt && f.action === "completed")) return;
  }
  h.facts.push({ id: (h.facts.length + 1).toString(36), seriesId, version, exerciseId, generation, attempt, cycle, action,
    at, filled, skipped, accuracy });
}

/** Only server-derived counters. Replayed autosaves do not add one row per keystroke. */
export async function recordHomeworkActions(tx: Tx, lessonId: string, signals: HomeworkSignal[], opened?: OpenedShort) {
  if (!signals.length) return;
  const read = () => tx.$queryRaw<(Scope & { live: unknown })[]>`
    SELECT id AS "lessonId", "studentId", "teacherId", jsonb_build_object('homeworkObservationV1', live->'homeworkObservationV1') AS live
    FROM "LessonInstance" WHERE id = ${lessonId} AND live ? 'homeworkObservationV1' FOR UPDATE`;
  let [row] = await read();
  if (!row || signals.some(s => s.action === "returned")) {
    // A return also changes the plan target version.
    // Older assignments can still accumulate new cycles, with unknown initial history.
    await syncHomeworkSeries(tx, lessonId);
    [row] = await read();
    if (!row) return;
  }
  const h = history(row.live, { lessonId, studentId: row.studentId, teacherId: row.teacherId });
  const current = [...currentSeries(h).values()];
  const length = h.facts.length;
  for (const signal of signals) {
    const issue = current.find(i => i.exercises.some(e => e.id === signal.exerciseId));
    const e = issue?.exercises.find(e => e.id === signal.exerciseId);
    if (!issue || !e?.tracked) continue;
    const at = Math.max(signal.at ?? Date.now(), issue.issuedAt);
    const linked = !!(opened?.exposure && issue.observed && issue.shortSessionActionsObserved &&
      (signal.action === "saved" || signal.action === "checked") &&
      await linkShortSave(tx, opened, h, issue, e, at, (h.facts.length + 1).toString(36)));
    append(h, issue, e, { ...signal, at }, linked);
  }
  if (length !== h.facts.length) await write(tx, h);
}

export function learnerSignals(step: StepInfo, checked: boolean, at: number,
  task: { id: string; type: string; content: string; options: unknown }, payload: Record<string, unknown>): HomeworkSignal[] {
  const exerciseId = step.id;
  const signals: HomeworkSignal[] = [{ exerciseId, action: "started", at }, { exerciseId, action: "saved", at, filled: step.filled }];
  if (checked) signals.push({ exerciseId, action: "checked", at });
  if (step.phase === "completed") {
    const steps = progressOf({ ...task, type: task.type as TaskType, options: (task.options ?? {}) as TaskOptions }, payload);
    // Only comparable objective marks. Skips are not correct and manual rows have no objective score.
    const accuracy = steps?.length && !steps.includes("done") && steps.some(s => s === "ok" || s === "bad") ?
      { rubric: "key-v1", correct: steps.filter(s => s === "ok").length, total: steps.length } : undefined;
    signals.push({ exerciseId, action: "completed", at, filled: step.filled, skipped: step.skipped, accuracy });
  }
  return signals;
}

/** Server-only input to Roadmap. Never send live, answers, recordings or individual facts to the browser. */
export async function loadHomeworkEvidence(tx: Tx, user: Pick<User, "id" | "role">, lessonIds: string[], studentId?: string) {
  const issues: (Issue & Scope)[] = [];
  const facts: (Fact & Scope & { shortSessionId?: string })[] = [];
  if (user.role !== "TEACHER" || !lessonIds.length) return { issues, facts };
  const rows = await tx.$queryRaw<{ id: string; studentId: string; live: unknown }[]>`
    SELECT l.id, l."studentId", jsonb_build_object('homeworkObservationV1', l.live->'homeworkObservationV1') AS live
    FROM "LessonInstance" l JOIN "Student" s ON s.id = l."studentId" AND s."teacherId" = l."teacherId"
    WHERE l."teacherId" = ${user.id} AND l.id IN (${Prisma.join(lessonIds)})
      ${studentId ? Prisma.sql`AND s.id = ${studentId}` : Prisma.empty}
  `;
  const students = await tx.student.findMany({
    where: { teacherId: user.id, id: { in: [...new Set(rows.flatMap(r => r.studentId ?? []))] }, user: { role: "STUDENT" } },
    select: { id: true, user: { select: { notify: true } } },
  });
  const accounts = new Map(students.map(s => [s.id, s.user?.notify]));
  for (const row of rows) {
    if (!row.studentId) continue;
    const scope = { lessonId: row.id, teacherId: user.id, studentId: row.studentId };
    const h = history(row.live, scope);
    for (const issue of h.editions) issues.push({ ...issue, ...scope });
    const links = confirmedShortFacts(accounts.get(row.studentId), h, Date.now());
    for (const f of h.facts) facts.push({ ...f, ...scope, id: JSON.stringify([row.studentId, row.id, f.id]),
      shortSessionId: links.get(f.id) });
  }
  return { issues, facts };
}
