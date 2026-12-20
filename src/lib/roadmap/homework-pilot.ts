import { homeworkCompletion, homeworkRate, type HomeworkFact, type HomeworkFilter, type HomeworkIssue, type HomeworkObservation, type HomeworkPeriod } from "./homework-completion";

export type PilotPeriod = HomeworkPeriod & { variant: string };
type Outcome = ReturnType<typeof homeworkCompletion>["eligible"][number];
type StudentOutcome = { started: number; timely: number };

function cohort({ issue, changed }: Outcome) {
  const context = issue.comparison;
  if (!context?.level || !context.frequency || !context.calendar) return;
  const formats = issue.exercises.filter(exercise => exercise.tracked &&
    (!issue.categoriesEnabled || exercise.priority === "required")).map(exercise => exercise.format).sort();
  return { level: context.level, frequency: context.frequency, calendar: context.calendar, changed, formats };
}

/** A descriptive comparison of completed windows. The caller supplies verified pilot exposure. */
export function compareHomeworkPeriods(issues: readonly HomeworkIssue[], facts: readonly HomeworkFact[], time: HomeworkObservation,
  before: PilotPeriod, after: PilotPeriod, filter?: HomeworkFilter) {
  if (!(time.from <= before.from && before.from < before.to && before.to <= after.from &&
        after.from < after.to && after.to <= time.to)) return null;
  const published = (period: PilotPeriod) => homeworkCompletion(issues, facts, { ...time, to: period.to }, period, filter).eligible
    .filter(row => row.issue.comparison?.variant === period.variant);
  const baseline = published(before), pilot = published(after);
  const groups = new Map<string, { context: NonNullable<ReturnType<typeof cohort>>; before: Outcome[]; after: Outcome[] }>();
  for (const [phase, rows] of [["before", baseline], ["after", pilot]] as const) for (const row of rows) {
    const context = cohort(row);
    if (!context) continue;
    const key = JSON.stringify(context);
    const group = groups.get(key) ?? { context, before: [], after: [] };
    group[phase].push(row);
    groups.set(key, group);
  }
  const pairedGroups = [...groups.values()].filter(group => group.before.length && group.after.length);
  const comparableBefore = pairedGroups.flatMap(group => group.before);
  const comparableAfter = pairedGroups.flatMap(group => group.after);
  const tally = (rows: Outcome[]) => {
    const started = rows.filter(row => row.started).length;
    const timely = rows.filter(row => row.timely).length;
    return { assignments: rows.length, started, timely, students: new Set(rows.map(row => row.issue.studentId)).size, rate: homeworkRate(timely, started) };
  };
  const studentRates = (rows: Outcome[]) => {
    const data = new Map<string, StudentOutcome>();
    for (const row of rows) {
      const current = data.get(row.issue.studentId) ?? { started: 0, timely: 0 };
      current.started += Number(row.started);
      current.timely += Number(row.timely);
      data.set(row.issue.studentId, current);
    }
    return data;
  };
  const trajectories = new Map<string, number>();
  for (const group of pairedGroups) {
    const earlier = studentRates(group.before);
    const later = studentRates(group.after);
    for (const [student, before] of earlier) {
      const after = later.get(student);
      if (!before.started || !after?.started) continue;
      const weightedChange = before.started * (after.timely / after.started) - before.timely;
      trajectories.set(student, (trajectories.get(student) ?? 0) + weightedChange);
    }
  }
  let improved = 0, unchanged = 0, worsened = 0;
  for (const difference of trajectories.values()) {
    if (difference > 1e-9) improved++;
    else if (difference < -1e-9) worsened++;
    else unchanged++;
  }
  const initial = tally(comparableBefore), current = tally(comparableAfter);
  const strata = pairedGroups.map(group => {
    const baseline = tally(group.before), pilot = tally(group.after);
    return { ...group.context, before: baseline, after: pilot,
      percentagePoints: baseline.rate === null || pilot.rate === null ? null : (pilot.rate - baseline.rate) * 100 };
  });
  let weightedPoints = 0, weightedStarted = 0;
  for (const stratum of strata) {
    if (stratum.percentagePoints === null) continue;
    weightedPoints += stratum.before.started * stratum.percentagePoints;
    weightedStarted += stratum.before.started;
  }
  const eligible = new Set<string>(), used = new Set<string>();
  let opportunityMissing = 0;
  for (const { issue } of comparableAfter) {
    const opportunity = issue.comparison?.opportunity;
    if (!opportunity) opportunityMissing++;
    if (opportunity === "available" || opportunity === "used") eligible.add(issue.studentId);
    if (opportunity === "used") used.add(issue.studentId);
  }
  const confirmedCount = (count: number) => count === 0 && opportunityMissing > 0 ? null : count;
  return {
    beforePeriod: before, afterPeriod: after,
    before: initial, after: current,
    unavailableBefore: baseline.length - comparableBefore.length, unavailableAfter: pilot.length - comparableAfter.length,
    strata, percentagePoints: weightedStarted ? weightedPoints / weightedStarted : null,
    improved, unchanged, worsened,
    uptake: { eligible: confirmedCount(eligible.size), used: confirmedCount(used.size), opportunityMissing },
  };
}
