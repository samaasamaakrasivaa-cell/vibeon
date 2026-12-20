import { homeworkEditionKey, homeworkHour, homeworkSeriesKey, scopedHomeworkRows, type homeworkCompletion, type HomeworkEdition, type HomeworkFact, type HomeworkIssue, type HomeworkObservation, type HomeworkPeriod } from "./homework-completion";

type HomeworkTarget = HomeworkEdition & { exerciseId?: string; generation?: number };
export type HomeworkPlan = HomeworkTarget & {
  id: string; teacherId: string; planId: string; planVersion: number; recordedAt: number;
  start: number; end: number; status: "scheduled" | "cancelled" | "removed";
};
export type HomeworkSession = {
  id: string; teacherId: string; shownAt: number; endedAt: number;
} & ({ offered: true; target: HomeworkTarget | null; evidenceKey: string; actionCoverage: boolean; openedAt?: number } | { offered: false });
export type HomeworkSupport = HomeworkEdition & {
  id: string; teacherId: string; at: number;
  type: "helpRequested" | "exampleReviewed" | "rewardProposed" | "rewardConfirmed" | "rewardHidden" |
    "saveError" | "reminderPlanned" | "reminderSent" | "reminderCancelled" | "teacherAction";
  teacherWorkMs?: number;
};
export type DeliveredHomeworkReminder = HomeworkTarget & { id: string; teacherId: string; sentAt: number };

const meaningful = new Set(["started", "saved", "checked", "submitted", "completed", "resubmitted"]);
const savedWork = new Set(["saved", "checked"]);
const inPeriod = (at: number, period: HomeworkPeriod) => at >= period.from && at < period.to;

function observedTargetActions(target: HomeworkTarget, issue: HomeworkIssue, facts: readonly HomeworkFact[], time: HomeworkObservation) {
  const key = homeworkEditionKey(target);
  return facts.filter(fact => homeworkEditionKey(fact) === key && fact.at >= Math.max(time.from, issue.issuedAt) && fact.at <= time.to &&
    issue.exercises.some(task => task.tracked && task.id === fact.exerciseId && task.generation === fact.generation) &&
    (!target.exerciseId || (target.exerciseId === fact.exerciseId && target.generation === fact.generation)));
}

function requiredCompletion(issue: HomeworkIssue | undefined, events: readonly HomeworkFact[], until: number) {
  if (!issue?.observed || (issue.withdrawnAt !== undefined && issue.withdrawnAt <= until)) return;
  const tracked = issue.exercises.filter(task => task.tracked);
  if (issue.categoriesEnabled && tracked.some(task => !task.priority)) return;
  const required = tracked.filter(task => !issue.categoriesEnabled || task.priority === "required");
  if (!required.length) return;
  const completions = required.map(task => events.filter(fact => fact.exerciseId === task.id && fact.generation === task.generation)
    .reduce<number | undefined>((first, fact) => fact.action === "completed" && fact.at >= issue.issuedAt &&
      fact.at <= until && (first === undefined || fact.at < first) ? fact.at : first, undefined));
  return completions.every(at => at !== undefined) ? Math.max(...completions as number[]) : undefined;
}

export function homeworkPlanReturns(plans: readonly HomeworkPlan[], facts: readonly HomeworkFact[], issues: readonly HomeworkIssue[],
  time: HomeworkObservation, period: HomeworkPeriod) {
  const visible = scopedHomeworkRows(plans, time.teacherId).filter(plan => plan.recordedAt <= time.to);
  const newest = new Map<string, HomeworkPlan>();
  for (const plan of visible) {
    const key = JSON.stringify([plan.studentId, plan.planId]);
    if ((newest.get(key)?.planVersion ?? -1) < plan.planVersion) newest.set(key, plan);
  }
  const observed = scopedHomeworkRows(facts, time.teacherId);
  const editions = new Map(issues.filter(issue => issue.teacherId === time.teacherId).map(issue => [homeworkEditionKey(issue), issue]));
  const counters = { early: 0, inSlot: 0, later24h: 0, noReturn: 0, cancelled: 0, removed: 0, incompleteWindow: 0 };
  for (const plan of newest.values()) {
    if (!inPeriod(plan.start, period)) continue;
    if (plan.status !== "scheduled") { counters[plan.status]++; continue; }
    const lateLimit = plan.start + 24 * homeworkHour;
    if (plan.recordedAt < time.from || plan.recordedAt > plan.start || plan.start < time.from || plan.end <= plan.start ||
        Math.max(plan.end, lateLimit) > time.to) {
      counters.incompleteWindow++; continue;
    }
    const edition = editions.get(homeworkEditionKey(plan));
    if (!edition?.observed || edition.issuedAt < time.from || edition.issuedAt > plan.start) {
      counters.incompleteWindow++; continue;
    }
    if (plan.exerciseId && !edition.exercises.some(task => task.tracked && task.id === plan.exerciseId && task.generation === plan.generation)) {
      counters.incompleteWindow++; continue;
    }
    if (edition.withdrawnAt !== undefined && edition.withdrawnAt <= Math.max(plan.end, lateLimit)) {
      counters.removed++; continue;
    }
    const targetFacts = observedTargetActions(plan, edition, observed, time);
    const events = targetFacts.filter(fact => fact.at >= plan.recordedAt);
    // The writer's completion signal for the concrete target is represented by the completed exercises.
    const finishedAt = requiredCompletion(edition, targetFacts, plan.start);
    const early = plan.exerciseId
      ? events.some(fact => fact.action === "completed" && fact.at < plan.start)
      : finishedAt !== undefined && finishedAt >= plan.recordedAt && finishedAt < plan.start;
    if (early) counters.early++;
    else if (events.some(fact => meaningful.has(fact.action) && fact.at >= plan.start && fact.at <= plan.end)) counters.inSlot++;
    else if (events.some(fact => meaningful.has(fact.action) && fact.at > plan.end && fact.at <= lateLimit)) counters.later24h++;
    else counters.noReturn++;
  }
  return counters;
}

export function homeworkShortSessions(
  sessions: readonly HomeworkSession[], facts: readonly HomeworkFact[], issues: readonly HomeworkIssue[],
  time: HomeworkObservation, period: HomeworkPeriod,
) {
  const observed = scopedHomeworkRows(facts, time.teacherId);
  const editions = new Map(issues.filter(issue => issue.teacherId === time.teacherId).map(issue => [homeworkEditionKey(issue), issue]));
  const counters = { shown: 0, empty: 0, eligible: 0, productive: 0, incomplete: 0, observed48h: 0, completed48h: 0 };
  const credited = new Set<string>();
  const observedSeries = new Set<string>();
  for (const session of scopedHomeworkRows(sessions, time.teacherId).sort((a, b) => b.shownAt - a.shownAt)) {
    if (!inPeriod(session.shownAt, period) || session.shownAt > time.to) continue;
    if (session.shownAt < time.from || session.endedAt < session.shownAt || session.endedAt > time.to) {
      counters.incomplete++; continue;
    }
    counters.shown++;
    if (!session.offered) { counters.empty++; continue; }
    const target = session.target;
    if (!target) { counters.incomplete++; continue; }
    const edition = editions.get(homeworkEditionKey(target));
    if (!edition?.observed || edition.issuedAt > session.shownAt || edition.issuedAt < time.from ||
      (target.exerciseId && !edition.exercises.some(task => task.tracked && task.id === target.exerciseId && task.generation === target.generation)) ||
      (edition.withdrawnAt !== undefined && edition.withdrawnAt <= session.endedAt)) {
      counters.incomplete++; continue;
    }
    if (!session.actionCoverage) { counters.incomplete++; continue; }
    const events = observedTargetActions(target, edition, observed, time);
    const saved = events.filter(fact => fact.at >= (session.openedAt ?? session.shownAt) &&
      fact.at <= session.endedAt && savedWork.has(fact.action));
    const confirmed = saved.filter(fact => fact.shortSessionId === session.evidenceKey && !credited.has(fact.id));
    if (!confirmed.length && saved.some(fact => !fact.shortSessionId)) {
      // An ordinary save may have come from another tab or a skipped attribution.
      counters.incomplete++;
    } else {
      counters.eligible++;
      if (confirmed.length) counters.productive++;
      for (const fact of confirmed) credited.add(fact.id);
    }
    const limit = session.shownAt + 48 * homeworkHour;
    if (limit > time.to) continue;
    const tracked = edition.exercises.filter(task => task.tracked);
    if (!tracked.length || (edition.categoriesEnabled && (!tracked.some(task => task.priority === "required") || tracked.some(task => !task.priority))) ||
        (edition.withdrawnAt !== undefined && edition.withdrawnAt <= limit)) continue;
    const seriesEvents = observedTargetActions(edition, edition, observed, time).filter(fact => fact.at <= limit);
    if (tracked.some(task => (!edition.categoriesEnabled || task.priority === "required") &&
      seriesEvents.filter(fact => fact.exerciseId === task.id && fact.generation === task.generation &&
        (fact.action === "blocked" || fact.action === "unblocked")).sort((a, b) => b.at - a.at)[0]?.action === "blocked")) continue;
    const finishedAt = requiredCompletion(edition, seriesEvents, limit);
    if (finishedAt !== undefined && finishedAt < session.shownAt) continue;
    const seriesKey = homeworkSeriesKey(edition);
    if (observedSeries.has(seriesKey)) continue;
    observedSeries.add(seriesKey);
    counters.observed48h++;
    counters.completed48h += Number(finishedAt !== undefined);
  }
  return counters;
}

export function homeworkSupportCounts(events: readonly HomeworkSupport[], time: HomeworkObservation, period: HomeworkPeriod) {
  const scoped = events.filter(row => row.teacherId === time.teacherId && row.at >= time.from && row.at <= time.to && inPeriod(row.at, period));
  const rows = scopedHomeworkRows(scoped, time.teacherId);
  const counts = { helpRequested: 0, exampleReviewed: 0, rewardProposed: 0, rewardConfirmed: 0, rewardHidden: 0,
    saveError: 0, reminderPlanned: 0, reminderSent: 0, reminderCancelled: 0, teacherAction: 0 };
  const reminders = new Map<string, number>();
  let teacherWorkMs = 0, measuredActions = 0;
  for (const row of rows) {
    counts[row.type]++;
    if (row.type === "reminderSent") reminders.set(row.studentId, (reminders.get(row.studentId) ?? 0) + 1);
    if (row.type === "teacherAction" && row.teacherWorkMs !== undefined && Number.isSafeInteger(row.teacherWorkMs) && row.teacherWorkMs >= 0) {
      teacherWorkMs += row.teacherWorkMs;
      measuredActions++;
    }
  }
  return { ...counts, duplicates: scoped.length - rows.length, reminders: [...reminders.values()].sort((a, b) => b - a),
    remindedStudents: reminders.size, measuredActions, teacherWorkMs: measuredActions ? teacherWorkMs : null };
}

export function homeworkReminderOutcomes(deliveries: readonly DeliveredHomeworkReminder[], facts: readonly HomeworkFact[],
  issues: readonly HomeworkIssue[], time: HomeworkObservation, period: HomeworkPeriod) {
  const scoped = scopedHomeworkRows(facts, time.teacherId);
  const editions = new Map(issues.filter(issue => issue.teacherId === time.teacherId).map(issue => [homeworkEditionKey(issue), issue]));
  const credited = new Set<string>();
  const counts = { eligible: 0, acted: 0, completed: 0, unavailable: 0 };
  for (const delivery of scopedHomeworkRows(deliveries, time.teacherId).sort((a, b) => b.sentAt - a.sentAt)) {
    if (!inPeriod(delivery.sentAt, period)) continue;
    const edition = editions.get(homeworkEditionKey(delivery));
    const end = delivery.sentAt + 48 * homeworkHour;
    if (!edition?.observed || edition.issuedAt < time.from || edition.issuedAt > delivery.sentAt || end > time.to ||
      (edition.withdrawnAt !== undefined && edition.withdrawnAt <= end) ||
      issues.some(issue => homeworkSeriesKey(issue) === homeworkSeriesKey(edition) && issue.teacherId === time.teacherId &&
        issue.version > edition.version && issue.issuedAt <= end)) { counts.unavailable++; continue; }
    const matching = observedTargetActions(delivery, edition, scoped, time);
    const done = (at: number) => delivery.exerciseId
      ? matching.find(fact => fact.action === "completed" && fact.at <= at)?.at
      : requiredCompletion(edition, matching, at);
    if (done(delivery.sentAt) !== undefined) continue;
    const later = matching.filter(fact => fact.at > delivery.sentAt && fact.at <= end && meaningful.has(fact.action));
    counts.eligible++;
    const available = later.filter(fact => !credited.has(fact.id));
    counts.acted += Number(available.length > 0);
    counts.completed += Number(done(end) !== undefined && available.some(fact => fact.action === "completed"));
    for (const fact of available) credited.add(fact.id);
  }
  return counts;
}

/** Previous work is the source of the support. Start comparison with a different future assignment. */
export function nextHomeworkAfterSupport(events: readonly HomeworkSupport[], issues: readonly HomeworkIssue[], time: HomeworkObservation) {
  const ready = issues.filter(issue => issue.teacherId === time.teacherId && issue.reason === "issued" &&
    issue.observed && issue.issuedAt >= time.from && issue.issuedAt <= time.to).sort((a, b) => a.issuedAt - b.issuedAt);
  const comparable = (issue: HomeworkIssue) => {
    const context = issue.comparison;
    if (!context?.level || !context.frequency || !context.calendar) return;
    const formats = issue.exercises.filter(task => task.tracked &&
      (!issue.categoriesEnabled || task.priority === "required")).map(task => task.format).sort();
    return formats.length ? JSON.stringify([context.level, context.frequency, context.calendar, formats]) : undefined;
  };
  const linked = new Set<string>();
  return scopedHomeworkRows(events, time.teacherId).filter(event => (event.type === "rewardConfirmed" || event.type === "exampleReviewed") &&
    event.at >= time.from && event.at <= time.to).sort((a, b) => b.at - a.at).flatMap(event => {
    const source = issues.find(issue => issue.teacherId === time.teacherId && homeworkEditionKey(issue) === homeworkEditionKey(event));
    if (!source?.observed || source.issuedAt > event.at) return [];
    const signature = comparable(source);
    if (!signature) return [];
    const following = ready.find(issue => issue.studentId === event.studentId && issue.issuedAt > event.at &&
      homeworkSeriesKey(issue) !== homeworkSeriesKey(source) && comparable(issue) === signature);
    if (!following) return [];
    const key = homeworkEditionKey(following);
    if (linked.has(key)) return [];
    linked.add(key);
    return [{ supportId: event.id, outcomeKey: key }];
  });
}

export function homeworkOutcomesAfterSupport(connections: ReturnType<typeof nextHomeworkAfterSupport>,
  eligible: ReturnType<typeof homeworkCompletion>["eligible"]) {
  const keys = new Set(connections.map(connection => connection.outcomeKey));
  const next = eligible.filter(row => keys.has(homeworkEditionKey(row.issue)));
  return { observed: next.length, started: next.filter(row => row.started).length, timely: next.filter(row => row.timely).length };
}
