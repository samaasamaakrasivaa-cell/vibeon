import { homeworkEditionKey, homeworkHour } from "./homework-completion";
import type { HomeworkFilter, HomeworkPeriod } from "./homework-completion";
import type { HomeworkPlan, HomeworkSession } from "./homework-interventions";
import type { ObservedHomeworkIssue } from "./homework-observation";
import type { PlanHistory, ShortHistory } from "../study/homework-analytics";
import type { HomeworkTarget } from "../study/homework-target";

const stepIdentity = (steps: ObservedHomeworkIssue["exercises"]) => JSON.stringify([...steps]
  .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  .map(step => [step.id, step.generation, step.planVersion]));

export function homeworkStudyEdition(studentId: string, target: HomeworkTarget | null, at: number,
  issues: readonly ObservedHomeworkIssue[]) {
  if (!target) return;
  const edition = issues.filter(issue => issue.observed && issue.studentId === studentId &&
    issue.lessonId === target.lessonId && issue.seriesId === target.batch && issue.issuedAt <= at)
    .sort((a, b) => b.issuedAt - a.issuedAt || b.version - a.version)[0];
  if (!edition) return;
  const steps = target.taskId === null ? edition.exercises : edition.exercises.filter(step => step.id === target.taskId);
  if (!steps.length || stepIdentity(steps) !== target.version) return;
  return { edition, steps };
}

export function projectHomeworkStudyHistory(teacherId: string, entries: readonly (PlanHistory | ShortHistory)[],
  issues: readonly ObservedHomeworkIssue[], period: HomeworkPeriod, filter: HomeworkFilter) {
  const plans: HomeworkPlan[] = [];
  const sessions: HomeworkSession[] = [];
  const planned = new Set<string>();
  const modes = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (filter.studentId && filter.studentId !== entry.studentId) continue;
    const matched = homeworkStudyEdition(entry.studentId, entry.target, entry.kind === "plan" ? entry.savedAt : entry.at, issues);
    const task = matched?.steps[0];
    const edition = matched?.edition;
    if (entry.kind === "plan") {
      if (edition && entry.status === "scheduled") planned.add(homeworkEditionKey(edition));
      if (filter.mode || filter.planned === false || (filter.format || filter.category) && !matched?.steps.some(step =>
        (!filter.format || step.format === filter.format) && (!filter.category || step.priority === filter.category))) continue;
      plans.push({
        id: JSON.stringify([entry.studentId, entry.id]), teacherId, studentId: entry.studentId,
        lessonId: entry.lessonId, seriesId: entry.target.batch, version: edition?.version ?? 0,
        planId: entry.planId, planVersion: entry.planVersion, recordedAt: entry.savedAt,
        start: entry.start, end: entry.end, status: entry.status,
        exerciseId: entry.target.taskId ?? undefined, generation: entry.target.taskId ? task?.generation : undefined,
      });
    } else {
      if (entry.at < period.from || entry.at >= period.to) continue;
      if ((filter.mode && filter.mode !== entry.mode) || (filter.format && task?.format !== filter.format) ||
          (filter.category && task?.priority !== filter.category)) continue;
      if (edition) {
        const key = homeworkEditionKey(edition);
        const values = modes.get(key) ?? new Set<string>();
        values.add(entry.mode);
        modes.set(key, values);
      }
      if (filter.planned !== undefined) continue;
      const base = { id: JSON.stringify([entry.studentId, entry.id]), teacherId, shownAt: entry.at,
        endedAt: entry.at + entry.minutes * homeworkHour / 60 };
      if (!entry.target) sessions.push({ ...base, offered: false });
      else sessions.push({ ...base, offered: true, actionCoverage: edition?.shortSessionActionsObserved === true,
        openedAt: typeof entry.openedAt === "number" && Number.isSafeInteger(entry.openedAt) &&
          entry.openedAt >= base.shownAt && entry.openedAt <= base.endedAt ? entry.openedAt : undefined,
        evidenceKey: entry.id, target: edition ? {
        studentId: edition.studentId, lessonId: edition.lessonId, seriesId: edition.seriesId, version: edition.version,
        exerciseId: entry.target.taskId ?? undefined, generation: task?.generation,
      } : null });
    }
  }
  return { plans, sessions, planned, modes };
}
