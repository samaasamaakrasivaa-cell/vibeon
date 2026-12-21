import { homeworkCompletion, type HomeworkFact, type HomeworkObservation, type HomeworkPeriod } from "./homework-completion";
import { homeworkOutcomesAfterSupport, nextHomeworkAfterSupport, type HomeworkSupport } from "./homework-interventions";
import type { ObservedHomeworkIssue } from "./homework-observation";

export type RewardEvidence = {
  id: string; studentId: string; lessonId: string; taskId: string; batch: string; generation: number;
  shownAt: number; hiddenAt?: number; confirmedAt?: number;
};

export function homeworkRewardReport(events: readonly RewardEvidence[], issues: readonly ObservedHomeworkIssue[],
  facts: readonly HomeworkFact[], time: HomeworkObservation, period: HomeworkPeriod) {
  const relevant = [...new Map(events.map(event => [JSON.stringify([event.studentId, event.lessonId, event.id]), event])).values()];
  const fallsWithin = (at?: number) => at !== undefined && at >= period.from && at >= time.from && at < period.to && at <= time.to;
  const proposed = relevant.filter(event => fallsWithin(event.shownAt));
  const hidden = relevant.filter(event => fallsWithin(event.hiddenAt));
  const confirmed = relevant.filter(event => fallsWithin(event.confirmedAt));
  const links: HomeworkSupport[] = [];
  for (const event of confirmed) {
    const versions = issues.filter(issue => issue.teacherId === time.teacherId && issue.studentId === event.studentId &&
      issue.lessonId === event.lessonId && issue.seriesId === event.batch && issue.issuedAt <= event.shownAt && issue.observed &&
      issue.exercises.some(exercise => exercise.id === event.taskId && exercise.generation === event.generation));
    if (versions.length !== 1) continue; // The reward contains a generation, not an edition.
    links.push({ ...versions[0], id: JSON.stringify([event.studentId, event.id, "confirmed"]), type: "rewardConfirmed",
      at: event.confirmedAt! });
  }
  const eligible = homeworkCompletion(issues, facts, time, period).eligible;
  const after = homeworkOutcomesAfterSupport(nextHomeworkAfterSupport(links, issues, time), eligible);
  return { proposed: proposed.length, hidden: hidden.length, confirmed: confirmed.length, observedFollowing: after.observed,
    startedFollowing: after.started, timelyFollowing: after.timely };
}
