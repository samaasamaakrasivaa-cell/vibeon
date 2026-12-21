import assert from "node:assert/strict";
import { homeworkAttemptCycles, homeworkCompletion, homeworkEditionKey, homeworkHour as hour, homeworkRate,
  type HomeworkExercise, type HomeworkFact, type HomeworkIssue } from "../src/lib/roadmap/homework-completion";
import { homeworkOutcomesAfterSupport, homeworkPlanReturns, homeworkShortSessions, homeworkSupportCounts, nextHomeworkAfterSupport,
  type HomeworkPlan, type HomeworkSession, type HomeworkSupport } from "../src/lib/roadmap/homework-interventions";
import { compareHomeworkPeriods } from "../src/lib/roadmap/homework-pilot";

const H = (hours: number) => hours * hour;
const time = { teacherId: "teacher", from: 0, to: H(100) };
const period = { from: 0, to: H(96) };
const required: HomeworkExercise = { id: "required", generation: 1, format: "quiz", priority: "required", tracked: true };
const optional: HomeworkExercise = { ...required, id: "optional", priority: "optional" };
function issue(studentId: string, seriesId: string, overrides: Partial<HomeworkIssue> = {}): HomeworkIssue {
  return { studentId, lessonId: `lesson-${studentId}`, seriesId, teacherId: "teacher", version: 1,
    issuedAt: H(1), dueAt: H(12), observed: true, reason: "issued", categoriesEnabled: true,
    exercises: [required], ...overrides };
}
function fact(target: HomeworkIssue, action: HomeworkFact["action"], hour: number, overrides: Partial<HomeworkFact> = {}): HomeworkFact {
  const { studentId, lessonId, seriesId, version, teacherId } = target;
  return { studentId, lessonId, seriesId, version, teacherId, id: `${teacherId}:${seriesId}:${studentId}:${action}:${hour}`,
    action, at: H(hour), exerciseId: required.id, generation: 1, attempt: 1, cycle: 1, ...overrides };
}
const [a1, a2, b1, b2, c1, c2, c3] = [issue("a", "1"), issue("a", "2"), issue("b", "1"),
  issue("b", "2"), issue("c", "1"), issue("c", "2", { exercises: [optional] }), issue("c", "3")];
const issued = [a1, a2, b1, b2, c1, c2, c3];
const initial = [
  fact(a1, "completed", 8, { skipped: 0, filled: 3, accuracy: { rubric: "single-choice", correct: 3, total: 3 } }),
  fact(a2, "checked", 6),
  fact(a2, "completed", 6, { skipped: 1, filled: 2, accuracy: { rubric: "single-choice", correct: 2, total: 3 } }),
  fact(b1, "started", 3), fact(c1, "started", 13), fact(c1, "completed", 14), fact(c3, "blocked", 2),
];

const result = homeworkCompletion(issued, initial, time, period);
assert.deepEqual([result.total, result.started, result.timely, result.unstarted, result.students], [5, 4, 2, 1, 3]);
assert.deepEqual([homeworkRate(result.timely, result.started), homeworkRate(result.timely, result.total),
  homeworkRate(result.unstarted, result.total)], [0.5, 0.4, 0.2]);
assert.deepEqual(result.exclusions, { optional: 1, untracked: 0, blocked: 1, withdrawn: 0, unknownHistory: 0 });
assert.deepEqual(homeworkCompletion(issued, [...initial, ...initial], time, period), result);
console.log("09-01 · 5 due, 4 started, 2 timely, 1 unstarted, 3 students, 2 exclusions");

assert.deepEqual([result.timelyKnown, result.timelyWithoutSkips, result.timelyWithSkips], [2, 1, 1]);
assert.equal(homeworkRate(result.timelyWithoutSkips, result.timelyKnown), 0.5);
assert.deepEqual(result.accuracy, [{ format: "quiz", rubric: "single-choice", correct: 5, total: 6 }]);
const unknown = homeworkCompletion([a1], [fact(a1, "completed", 8)], time, period);
assert.deepEqual([unknown.timely, unknown.timelyKnown, unknown.timelyUnknown], [1, 0, 1]);
console.log("09-02 · self-check counts as completed, 1/2 without blanks, unknown remains unknown");

const submitted = fact(a1, "submitted", 5);
const repeated = [fact(a1, "returned", 10), fact(a1, "resubmitted", 19, { cycle: 2 }),
  fact(a1, "accepted", 20, { cycle: 2 })];
const cycles = homeworkAttemptCycles([submitted, ...repeated, submitted, ...repeated], time);
assert.deepEqual(cycles.map(({ key, ...cycle }) => cycle), [
  { submitted: H(5), returned: H(10) }, { resubmitted: H(19), accepted: H(20) },
]);
assert.equal(homeworkCompletion([a1], [initial[0], ...repeated], time, period).timely, 1);
console.log("09-03 · first submission and two cycles preserved, replays deduplicated");

const added = { ...a1, version: 2, issuedAt: H(9), reason: "added" as const, exercises: [required, { ...required, id: "new" }] };
const reducedStart = { ...b1, exercises: [required, { ...required, id: "other" }] };
const reduced = { ...b1, version: 2, issuedAt: H(9), reason: "reduced" as const };
const afterEdits = homeworkCompletion([a1, added, reducedStart, reduced], [
  initial[0], fact(reduced, "completed", 10),
], time, period);
assert.deepEqual(afterEdits.eligible.map(row => [row.changed, row.timely]), [[true, true], [true, false]]);
const wrongEdition = fact(added, "completed", 10, { generation: 2 });
assert.equal(homeworkCompletion([a1, added], [wrongEdition], time, period).timely, 0);
assert.deepEqual(homeworkCompletion([{ ...c2, categoriesEnabled: false }], [], time, period).total, 1);
const blockedExtra = fact(a1, "blocked", 5, { exerciseId: optional.id });
assert.equal(homeworkCompletion([{ ...a1, exercises: [required, optional] }], [initial[0], blockedExtra], time, period).timely, 1);
console.log("09-04 · added or reduced volume does not rewrite the original outcome");

function plan(target: HomeworkIssue, start: number, overrides: Partial<HomeworkPlan> = {}): HomeworkPlan {
  return { ...target, id: `plan:${target.studentId}:${target.seriesId}:${start}`, planId: `${target.studentId}:${target.seriesId}`,
    planVersion: 1, recordedAt: H(2), start: H(start), end: H(start + 1), status: "scheduled", ...overrides };
}
const plans = [plan(a1, 5), plan(a1, 10, { planVersion: 2 }), plan(a2, 10), plan(b1, 10), plan(b2, 10)];
const planFacts = [initial[0], fact(a2, "saved", 10.5), fact(b1, "checked", 13)];
assert.deepEqual(homeworkPlanReturns(plans, planFacts, issued, time, period),
  { early: 1, inSlot: 1, later24h: 1, noReturn: 1, cancelled: 0, removed: 0, incompleteWindow: 0 });
const stray = fact(b2, "saved", 10.5, { exerciseId: "absent" });
assert.equal(homeworkPlanReturns([plan(b2, 10)], [stray], issued, time, period).noReturn, 1);
assert.equal(homeworkPlanReturns([plan(b2, 10)], [], [{ ...b2, withdrawnAt: H(11) }], time, period).removed, 1);
const missingEdition = plan(b2, 10, { version: 3, exerciseId: required.id, generation: 1 });
assert.deepEqual(homeworkPlanReturns([missingEdition], [], issued, time, period),
  { early: 0, inSlot: 0, later24h: 0, noReturn: 0, cancelled: 0, removed: 0, incompleteWindow: 1 });
function session(target: HomeworkIssue, offered: boolean = true, whole = false): HomeworkSession {
  const base = { teacherId: target.teacherId, id: `session:${target.studentId}:${target.seriesId}`, shownAt: H(3), endedAt: H(4) };
  return offered ? { ...base, offered, actionCoverage: true, evidenceKey: base.id,
    target: whole ? target : { ...target, exerciseId: required.id, generation: 1 } }
    : { ...base, offered };
}
const sessions = [session(a1), session(a2), session(b1, false)];
assert.deepEqual(homeworkShortSessions(sessions, [fact(a1, "saved", 3.5, { shortSessionId: session(a1).id }), fact(a2, "started", 3.5), ...initial], issued, time, period),
  { shown: 3, empty: 1, eligible: 2, productive: 1, incomplete: 0, observed48h: 2, completed48h: 2 });
assert.equal(homeworkShortSessions([session(a1, true, true)],
  [fact(a1, "saved", 3.5, { generation: 2 })], issued, time, period).productive, 0);
const ambiguousSave = homeworkShortSessions([session(a1)], [fact(a1, "saved", 3.5)], issued, time, period);
assert.deepEqual([ambiguousSave.eligible, ambiguousSave.productive, ambiguousSave.incomplete], [0, 0, 1]);
const openedSession = { ...session(a1), openedAt: H(3.75) };
const earlySave = homeworkShortSessions([openedSession], [fact(a1, "saved", 3.5)], issued, time, period);
assert.deepEqual([earlySave.eligible, earlySave.productive, earlySave.incomplete], [1, 0, 0]);
const linkedSave = homeworkShortSessions([openedSession], [fact(a1, "saved", 3.8),
  fact(a1, "checked", 3.9, { shortSessionId: openedSession.id })], issued, time, period);
assert.deepEqual([linkedSave.eligible, linkedSave.productive, linkedSave.incomplete], [1, 1, 0]);
console.log("09-05 · moved plan, 1 per category, saved action distinct from starting");

const absent = homeworkCompletion([b2, { ...b1, observed: false }, { ...a2, dueAt: null, nextLessonAt: H(10) }],
  initial, time, period);
assert.equal(homeworkRate(absent.timely, absent.started), null);
assert.equal(absent.exclusions.unknownHistory, 1);
assert.deepEqual(absent.noDeadline, { issues: 1, withNextLesson: 1, finishedByNextLesson: 1, observedNextLesson: 1, observed48h: 1, finished48h: 1 });
assert.equal(homeworkPlanReturns(plans, planFacts, issued, { ...time, to: H(30) }, period).incompleteWindow, 4);
assert.equal(homeworkShortSessions(sessions, initial, issued, { ...time, to: H(30) }, period).observed48h, 0);
assert.equal(homeworkShortSessions([session(a1)], initial.filter(f => f.studentId === "a"), [a1], time, period).productive, 0);
console.log("09-06 · missing denominators and incomplete observation windows stay unknown");

const groupA = { ...a1, lessonId: "shared-group-case" };
const groupB = { ...groupA, studentId: "b" };
const foreign = { ...groupA, teacherId: "foreign" };
const groupResult = homeworkCompletion([groupA, groupB, foreign], [
  fact(groupA, "completed", 3), fact(foreign, "completed", 2), fact(foreign, "blocked", 5),
], time, period);
assert.deepEqual([groupResult.total, groupResult.students, groupResult.timely], [2, 2, 1]);
assert.equal(homeworkAttemptCycles([fact(foreign, "submitted", 2)], time).length, 0);
console.log("09-07 · per-student group accounting and teacher isolation");

function support(target: HomeworkIssue, type: HomeworkSupport["type"], at: number): HomeworkSupport {
  return { ...target, id: `${type}:${at}`, type, at: H(at) };
}
const context = { level: "B2", frequency: "weekly", calendar: "term" };
const supportSource = { ...a1, comparison: { ...context, variant: "P1" } };
const cheer = support(supportSource, "rewardConfirmed", 18);
const later = issue("a", "later", { issuedAt: H(25), dueAt: H(34), comparison: supportSource.comparison });
assert.deepEqual(nextHomeworkAfterSupport([cheer, cheer], [supportSource, a2, b2, later], time),
  [{ supportId: cheer.id, outcomeKey: homeworkEditionKey(later) }]);
assert.deepEqual(nextHomeworkAfterSupport([cheer], [supportSource, { ...later, issuedAt: cheer.at }, b2], time), []);
assert.deepEqual(nextHomeworkAfterSupport([cheer], [a1, later], time), []);
assert.deepEqual(homeworkOutcomesAfterSupport(nextHomeworkAfterSupport([cheer, support(a1, "exampleReviewed", 20)], [supportSource, later], time),
  homeworkCompletion([a1, later], [initial[0], fact(later, "completed", 30)], time, period).eligible),
  { observed: 1, started: 1, timely: 1 });
const reminder = support(a1, "reminderSent", 15);
const counts = homeworkSupportCounts([cheer, cheer, reminder, support(a1, "reminderPlanned", 12),
  support(a2, "reminderSent", 20), support(a1, "teacherAction", 20)], time, period);
assert.deepEqual([counts.rewardConfirmed, counts.duplicates, counts.reminders, counts.teacherWorkMs], [1, 1, [2], null]);
console.log("09-08 · support only linked to following comparable work, prior completion excluded");

const before = { from: 0, to: H(24), variant: "P1" };
const after = { from: H(24), to: H(50), variant: "plan" };
const baseline = { ...a1, comparison: { ...context, variant: before.variant } };
const pilot = { ...later, comparison: { ...context, variant: after.variant, opportunity: "used" as const } };
const holiday = issue("a", "holiday", { issuedAt: H(25), dueAt: H(34),
  comparison: { ...context, variant: after.variant, calendar: "holiday" } });
const comparison = compareHomeworkPeriods([baseline, pilot, holiday], [fact(baseline, "started", 2),
  fact(pilot, "completed", 32), fact(holiday, "started", 26)], time, before, after)!;
assert.deepEqual([comparison.before.timely, comparison.after.timely, comparison.percentagePoints, comparison.improved,
  comparison.unavailableAfter, comparison.uptake], [0, 1, 100, 1, 1, { eligible: 1, used: 1, opportunityMissing: 0 }]);
assert.equal(compareHomeworkPeriods([baseline, pilot], [], { ...time, to: H(40) }, before, after), null);
const mix = [before, after].flatMap((window, phase) => ["B1", "B2"].flatMap((level, index) =>
  Array.from({ length: phase === index ? 1 : 4 }, (_, n) => issue("mix", `${phase}:${level}:${n}`, {
    issuedAt: H(phase === 0 ? 1 : 26), dueAt: H(phase === 0 ? 12 : 37),
    comparison: { ...context, variant: window.variant, level },
  })),
));
const mixedFacts = mix.map(row => fact(row, row.comparison!.level === "B1" ? "completed" : "started",
  row.comparison!.variant === before.variant ? 8 : 32));
const mixed = compareHomeworkPeriods(mix, mixedFacts, time, before, after)!;
assert.deepEqual([mixed.before.rate, mixed.after.rate, mixed.percentagePoints, mixed.improved, mixed.unchanged], [0.2, 0.8, 0, 0, 1]);
assert.deepEqual(mixed.strata.map(row => row.percentagePoints), [0, 0]);
assert.deepEqual(mixed.uptake, { eligible: null, used: null, opportunityMissing: mixed.after.assignments });
const unavailable = { ...pilot, comparison: { ...pilot.comparison, opportunity: "unavailable" as const } };
assert.deepEqual(compareHomeworkPeriods([baseline, unavailable], [], time, before, after)?.uptake,
  { eligible: 0, used: 0, opportunityMissing: 0 });
const unknownOpportunity = issue("b", "unknown-opportunity", { issuedAt: H(27), dueAt: H(34),
  comparison: { ...context, variant: after.variant } });
assert.deepEqual(compareHomeworkPeriods([baseline, pilot, unknownOpportunity], [], time, before, after)?.uptake,
  { eligible: 1, used: 1, opportunityMissing: 1 });
const available = { ...pilot, comparison: { ...pilot.comparison, opportunity: "available" as const } };
assert.deepEqual(compareHomeworkPeriods([baseline, available, unknownOpportunity], [], time, before, after)?.uptake,
  { eligible: 1, used: null, opportunityMissing: 1 });
console.log("Pilot · matched term and volume, holiday separate, no comparison for an incomplete window");
