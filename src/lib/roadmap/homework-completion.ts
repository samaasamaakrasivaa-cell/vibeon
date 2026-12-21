/** Read-only projection. Homework owns the assignment, exercise and attempt lifecycle. */
export type HomeworkSeries = { studentId: string; lessonId: string; seriesId: string };
export type HomeworkEdition = HomeworkSeries & { version: number };
export type HomeworkWindow = { from: number; to: number };
export type HomeworkObservation = HomeworkWindow & { teacherId: string };
export type HomeworkPeriod = HomeworkWindow;
export type HomeworkPriority = "required" | "recommended" | "optional";
export type HomeworkExercise = {
  id: string;
  generation: number;
  format: string;
  priority?: HomeworkPriority;
  tracked: boolean;
};
export type HomeworkIssue = HomeworkEdition & {
  teacherId: string;
  issuedAt: number;
  dueAt?: number | null;
  nextLessonAt?: number;
  reason: "issued" | "added" | "reduced" | "changed";
  categoriesEnabled: boolean;
  // The writer knows whether the composition and its event history can be read from issuance.
  observed: boolean;
  withdrawnAt?: number;
  mode?: string;
  planned?: boolean;
  comparison?: {
    variant: string; level: string; frequency: string; calendar: string;
    opportunity?: "available" | "used" | "unavailable";
  };
  exercises: readonly HomeworkExercise[];
};
export type HomeworkAction = "started" | "saved" | "checked" | "submitted" | "completed" |
  "returned" | "resubmitted" | "accepted" | "blocked" | "unblocked";
export type HomeworkFact = HomeworkEdition & {
  teacherId: string;
  id: string;
  exerciseId: string;
  generation: number;
  attempt: number;
  cycle: number;
  at: number;
  action: HomeworkAction;
  shortSessionId?: string;
  // The first confirmed completion may follow self-check with blanks (#531).
  filled?: number;
  skipped?: number;
  accuracy?: { rubric: string; correct: number; total: number };
};
export type HomeworkFilter = {
  studentId?: string; format?: string; category?: HomeworkPriority; mode?: string; planned?: boolean;
};

export const homeworkHour = 60 * 60 * 1000;
export const homeworkSeriesKey = (key: HomeworkSeries) => JSON.stringify([key.studentId, key.lessonId, key.seriesId]);
export const homeworkEditionKey = (key: HomeworkEdition) => JSON.stringify([homeworkSeriesKey(key), key.version]);
const exerciseKey = (series: HomeworkSeries, exerciseId: string, generation: number) =>
  JSON.stringify([homeworkSeriesKey(series), exerciseId, generation]);
const periodHas = (period: HomeworkPeriod, at: number) => at >= period.from && at < period.to;
export const homeworkRate = (count: number, total: number) => total ? count / total : null;

const studentActions = new Set<HomeworkAction>(["started", "saved", "checked", "submitted", "completed", "resubmitted"]);
const cycleActions = ["started", "checked", "submitted", "returned", "resubmitted", "accepted"] as const;
const reasons = ["optional", "untracked", "blocked", "withdrawn", "unknownHistory"] as const;
type Exclusion = (typeof reasons)[number];

export function scopedHomeworkRows<T extends { id: string; teacherId: string }>(rows: readonly T[], teacherId: string) {
  return [...new Map(rows.filter(row => row.teacherId === teacherId).map(row => [row.id, row])).values()];
}

function groupBy<T>(rows: readonly T[], get: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = get(row);
    const existing = groups.get(key);
    if (existing) existing.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

export function homeworkCompletion(
  issues: readonly HomeworkIssue[], facts: readonly HomeworkFact[], observation: HomeworkObservation,
  period: HomeworkPeriod, filter: HomeworkFilter = {},
) {
  const { teacherId, from, to } = observation;
  const scopedIssues = issues.filter(issue => issue.teacherId === teacherId && issue.issuedAt <= to &&
    (!filter.studentId || issue.studentId === filter.studentId));
  const editions = new Map(scopedIssues.map(issue => [homeworkEditionKey(issue), issue]));
  const series = groupBy([...editions.values()], homeworkSeriesKey);
  const observedFacts = scopedHomeworkRows(facts, teacherId).filter(fact => {
    const edition = editions.get(homeworkEditionKey(fact));
    return edition && fact.at >= from && fact.at >= edition.issuedAt && fact.at <= to &&
      edition.exercises.some(exercise => exercise.id === fact.exerciseId && exercise.generation === fact.generation);
  }).sort((a, b) => a.at - b.at);
  const byExercise = groupBy(observedFacts, fact => exerciseKey(fact, fact.exerciseId, fact.generation));
  const exclusions = Object.fromEntries(reasons.map(reason => [reason, 0])) as Record<Exclusion, number>;
  const eligible: { issue: HomeworkIssue; started: boolean; timely: boolean; changed: boolean }[] = [];
  const firstMinimums: { issue: HomeworkIssue; at: number }[] = [];
  const noDeadline = { issues: 0, withNextLesson: 0, finishedByNextLesson: 0, observedNextLesson: 0, observed48h: 0, finished48h: 0 };
  const progress = { total: 0, notStarted: 0, inProgress: 0, completed: 0, full: 0, withSkips: 0, unknownFullness: 0,
    returnOpportunities: 0, returned: 0 };
  const accuracy = new Map<string, { format: string; rubric: string; correct: number; total: number }>();
  let future = 0, timelyKnown = 0, skipped = 0;

  function evaluate(issue: HomeworkIssue, changed: boolean) {
    if (!periodHas(period, issue.issuedAt) || (filter.mode && issue.mode !== filter.mode) ||
        (filter.planned !== undefined && issue.planned !== filter.planned)) return;
    const exercises = issue.exercises.filter(exercise => (!filter.format || exercise.format === filter.format) &&
      (!filter.category || (issue.categoriesEnabled ? exercise.priority : "required") === filter.category));
    if (!exercises.length && (filter.format || filter.category)) return;
    const tracked = exercises.filter(exercise => exercise.tracked);
    const required = tracked.filter(exercise => !issue.categoriesEnabled || exercise.priority === "required");
    const deadline = issue.dueAt;
    let exclusion: Exclusion | undefined;
    if (!issue.observed || issue.issuedAt < from || issue.issuedAt > to ||
        (issue.categoriesEnabled && tracked.some(exercise => !exercise.priority))) {
      exclusion = "unknownHistory";
    } else if (issue.withdrawnAt !== undefined && issue.withdrawnAt <= (deadline ?? to)) exclusion = "withdrawn";
    else if (!tracked.length) exclusion = "untracked";
    else if (!required.length) exclusion = "optional";
    if (exclusion) { exclusions[exclusion]++; return; }

    const eventRows = required.map(exercise => ({
      exercise, events: (byExercise.get(exerciseKey(issue, exercise.id, exercise.generation)) ?? []).filter(fact => fact.at >= issue.issuedAt),
    }));
    const blockedAt = (time: number) => eventRows.some(({ events }) => events.findLast(fact =>
      fact.at <= time && (fact.action === "blocked" || fact.action === "unblocked"))?.action === "blocked");
    const completion = eventRows.map(({ events }) => events.find(fact => fact.action === "completed"));
    const firstAt = completion.every(fact => fact !== undefined)
      ? Math.max(...completion.map(fact => fact!.at)) : undefined;
    const finish = (time: number) => firstAt !== undefined && firstAt <= time;
    if (firstAt !== undefined && (issue.withdrawnAt === undefined || firstAt < issue.withdrawnAt) && !blockedAt(firstAt)) {
      firstMinimums.push({ issue, at: firstAt });
    }
    const actions = eventRows.flatMap(({ events }) => events.filter(fact => studentActions.has(fact.action)))
      .sort((a, b) => a.at - b.at);
    if ((issue.withdrawnAt === undefined || issue.withdrawnAt > to) && !blockedAt(to)) {
      progress.total++;
      if (finish(to)) {
        progress.completed++;
        if (completion.some(fact => (fact?.skipped ?? 0) > 0)) progress.withSkips++;
        else if (completion.every(fact => fact?.skipped === 0)) progress.full++;
        else progress.unknownFullness++;
      } else if (actions.length) progress.inProgress++;
      else progress.notStarted++;
      // Re-engagement requires two distinct persisted actions with a day between
      // them. Only work still unfinished after the first day enters the cohort.
      const firstAction = actions[0]?.at;
      if (firstAction !== undefined && firstAction + 24 * homeworkHour <= to && !finish(firstAction + 24 * homeworkHour)) {
        progress.returnOpportunities++;
        if (actions.some(fact => fact.at > firstAction + 24 * homeworkHour)) progress.returned++;
      }
    }
    if (deadline === undefined || (deadline !== null && deadline < issue.issuedAt)) {
      exclusions.unknownHistory++; return;
    }
    if (deadline !== null && deadline > to) { future++; return; }
    if (deadline == null) {
      noDeadline.issues++;
      if (issue.nextLessonAt !== undefined && issue.nextLessonAt >= issue.issuedAt) {
        noDeadline.withNextLesson++;
        if (issue.nextLessonAt <= to && !blockedAt(issue.nextLessonAt)) {
          noDeadline.observedNextLesson++;
          noDeadline.finishedByNextLesson += Number(finish(issue.nextLessonAt));
        }
      }
      const limit = issue.issuedAt + 48 * homeworkHour;
      if (limit <= to && !blockedAt(limit)) {
        noDeadline.observed48h++;
        noDeadline.finished48h += Number(finish(limit));
      }
      return;
    }
    if (blockedAt(deadline)) { exclusions.blocked++; return; }
    const started = actions.length > 0;
    const timely = finish(deadline);
    eligible.push({ issue, started, timely, changed });
    if (timely && completion.every(fact => Number.isSafeInteger(fact?.skipped) && fact!.skipped! >= 0)) {
      timelyKnown++;
      skipped += Number(completion.some(fact => fact!.skipped! > 0));
    }
    for (const [index, fact] of completion.entries()) {
      const result = fact && fact.at <= deadline ? fact.accuracy : undefined;
      if (!result || !result.rubric || !Number.isSafeInteger(result.correct) || !Number.isSafeInteger(result.total) ||
          result.correct < 0 || result.correct > result.total || result.total < 1) continue;
      const { format } = eventRows[index].exercise;
      const key = JSON.stringify([format, result.rubric]);
      const count = accuracy.get(key) ?? { format, rubric: result.rubric, correct: 0, total: 0 };
      count.correct += result.correct;
      count.total += result.total;
      accuracy.set(key, count);
    }
  }

  for (const versions of series.values()) {
    const original = versions.filter(issue => issue.reason === "issued");
    const base = original.length === 1 ? original[0] : undefined;
    if (base) evaluate(base, versions.length > 1);
    else if (versions.some(issue => periodHas(period, issue.issuedAt))) exclusions.unknownHistory++;
  }
  const started = eligible.filter(row => row.started).length;
  const timely = eligible.filter(row => row.timely).length;
  return {
    total: eligible.length, started, timely, unstarted: eligible.length - started,
    students: new Set(eligible.map(row => row.issue.studentId)).size, future, exclusions, noDeadline, progress,
    timelyKnown, timelyWithoutSkips: timelyKnown - skipped, timelyWithSkips: skipped,
    timelyUnknown: timely - timelyKnown, accuracy: [...accuracy.values()], eligible, firstMinimums,
  };
}

export function homeworkAttemptCycles(facts: readonly HomeworkFact[], observation: HomeworkObservation) {
  const relevant = scopedHomeworkRows(facts, observation.teacherId).filter(fact => fact.at >= observation.from && fact.at <= observation.to);
  const cycles = groupBy(relevant, fact => JSON.stringify([
    homeworkEditionKey(fact), fact.exerciseId, fact.generation, fact.attempt, fact.cycle,
  ]));
  return [...cycles].map(([key, events]) => ({ key, ...Object.fromEntries(cycleActions.flatMap(action => {
    const times = events.filter(fact => fact.action === action).map(fact => fact.at);
    return times.length ? [[action, Math.min(...times)]] : [];
  })) }));
}
