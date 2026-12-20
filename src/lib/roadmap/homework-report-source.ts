import "server-only";
import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import type { homeworkHistoryForReview } from "@/lib/homework";
import { sameAttempt } from "@/lib/homework-notices";
import { sameLessonScope, type TopicWork } from "@/lib/class/lesson-discussion";
import { readWritingWork } from "@/lib/homework-writing";
import { readPlans } from "@/lib/study/plan-store";
import { homeworkTarget, resolveHomeworkTarget, type HomeworkTarget } from "@/lib/study/homework-target";
import { homeworkCompletion, homeworkEditionKey, homeworkHour, type HomeworkFilter, type HomeworkPeriod } from "./homework-completion";
import { homeworkObservationKey, projectHomeworkLedger } from "./homework-observation";
import { readHomeworkStudyHistory } from "../study/homework-analytics";
import { homeworkStudyEdition, projectHomeworkStudyHistory } from "./homework-study-source";
import { homeworkPlanReturns, homeworkReminderOutcomes, homeworkShortSessions } from "./homework-interventions";

type Row = Awaited<ReturnType<typeof homeworkHistoryForReview>>[number];
type Recipient = { id: string; userId: string | null };
export type KnownSourceCounts = {
  actionsInPlan: number | null;
  deliveredReminders: number | null;
  remindedStudents: number | null;
  discussionsResolved: number | null;
};
type ConfirmedReminder = { id: string; studentId: string; sentAt: number; target: HomeworkTarget };

const within = (value: number | undefined, period: HomeworkPeriod) =>
  value !== undefined && value >= period.from && value < period.to;

export async function observedHomeworkReport(teacherId: string, recipients: readonly Recipient[],
  period: HomeworkPeriod, filter: HomeworkFilter, delivered: readonly ConfirmedReminder[] = []) {
  const selectedIds = recipients.filter(student => !filter.studentId || student.id === filter.studentId).map(s => s.id);
  if (!selectedIds.length) return;
  const [lessons, learners] = await Promise.all([
    db.$queryRaw<{ lessonId: string; studentId: string; value: unknown }[]>`
      SELECT l.id AS "lessonId", l."studentId", l.live -> ${homeworkObservationKey} AS value
      FROM "LessonInstance" l JOIN "Student" s ON s.id = l."studentId" AND s."teacherId" = l."teacherId"
      WHERE l."teacherId" = ${teacherId} AND l."studentId" IN (${Prisma.join(selectedIds)})
        AND l.live ? ${homeworkObservationKey}`,
    db.student.findMany({ where: { teacherId, id: { in: selectedIds }, user: { role: "STUDENT" } },
      select: { id: true, user: { select: { notify: true } } } }),
  ]);
  const groups = lessons.map(({ lessonId, studentId, value }) => projectHomeworkLedger({ teacherId, lessonId, studentId }, value));
  const issues = groups.flatMap(group => group.issues);
  const facts = groups.flatMap(group => group.facts);
  const entries = learners.flatMap(learner => readHomeworkStudyHistory(learner.user?.notify, learner.id, -Infinity, period.to));
  const study = projectHomeworkStudyHistory(teacherId, entries, issues, period, filter);
  const earliest = issues.reduce((first, issue) => issue.observed ? Math.min(first, issue.issuedAt) : first, Infinity);
  // Only versions explicitly marked observed by the source contribute negative
  // results. The first captured issue is not a claim about older assignments.
  const observation = Number.isFinite(earliest) ? { teacherId, from: earliest, to: period.to } : null;
  const time = observation ?? { teacherId, from: period.from, to: period.to };
  const withStudy = (activity: typeof study) => issues.map(issue => {
    const key = homeworkEditionKey(issue);
    const modes = activity.modes.get(key);
    return { ...issue, planned: activity.planned.has(key) || undefined,
      mode: filter.mode && modes?.has(filter.mode) ? filter.mode : undefined };
  });
  const plans = study.plans.length ? homeworkPlanReturns(study.plans, facts, issues, time, period) : undefined;
  const reminders = delivered.flatMap(reminder => {
    const match = homeworkStudyEdition(reminder.studentId, reminder.target, reminder.sentAt, issues);
    if (!match) return [];
    return [{ ...reminder, teacherId, lessonId: reminder.target.lessonId, seriesId: match.edition.seriesId,
      version: match.edition.version, exerciseId: reminder.target.taskId ?? undefined,
      generation: reminder.target.taskId ? match.steps[0].generation : undefined }];
  });
  const trend = [];
  if (observation) {
    const week = 7 * 24 * homeworkHour;
    for (let to = period.to; to - week >= Math.max(period.from, observation.from); to -= week) {
      const interval = { from: to - week, to };
      const historical = filter.mode || filter.planned !== undefined
        ? projectHomeworkStudyHistory(teacherId, entries.filter(entry => entry.at < to), issues, interval, filter)
        : study;
      const value = homeworkCompletion(withStudy(historical), facts, { ...observation, to }, interval, filter);
      if (value.total) trend.unshift({ ...interval, started: value.started, timely: value.timely, total: value.total });
    }
  }
  return {
    observation,
    completion: observation ? homeworkCompletion(withStudy(study), facts, observation, period, filter) : null,
    plans,
    sessions: study.sessions.length ? homeworkShortSessions(study.sessions, facts, issues, time, period) : undefined,
    reminders: reminders.length ? homeworkReminderOutcomes(reminders, facts, issues, time, period) : undefined,
    trend,
  };
}

export async function confirmedHomeworkActivity(teacherId: string, recipients: readonly Recipient[],
  rows: readonly Row[], period: HomeworkPeriod, filter: HomeworkFilter): Promise<{ counts: KnownSourceCounts; deliveries: ConfirmedReminder[] }> {
  const unknown = { counts: { actionsInPlan: null, deliveredReminders: null, remindedStudents: null, discussionsResolved: null }, deliveries: [] };
  // These sources cannot classify confirmed facts by learning mode or by the
  // historical assignment priority. Apply those slices after a snapshot join.
  if (filter.mode || filter.category || filter.planned !== undefined) return unknown;
  const eligible = recipients.filter(student => !filter.studentId || student.id === filter.studentId);
  const learner = new Map(eligible.filter(s => s.userId).map(s => [s.userId!, s.id]));
  const recipientIds = new Set(eligible.map(s => s.id));
  const owned = rows.filter(row => row.lesson.teacherId === teacherId && row.lesson.studentId && recipientIds.has(row.lesson.studentId));
  if (!owned.length) return unknown;
  const byLesson = new Map(owned.map(row => [row.lesson.id, row]));
  const userIds = [...learner.keys()];
  const [accounts, notices, lessonScopes] = await Promise.all([
    db.user.findMany({ where: { id: { in: userIds }, role: "STUDENT" }, select: { id: true, notify: true } }),
    db.notification.findMany({
      where: {
        userId: { in: userIds },
        OR: [{ kind: { in: ["hw_due", "homework_reminder"] } },
          { kind: "homework", dedupe: { startsWith: "study:hwp_" } }],
        deliveries: { some: { status: "sent", sentAt: { gte: new Date(period.from), lt: new Date(period.to) } } },
      },
      select: { id: true, userId: true, kind: true, dedupe: true, link: true,
        deliveries: { where: { status: "sent", sentAt: { not: null } }, orderBy: { sentAt: "asc" }, take: 1, select: { sentAt: true } } },
    }),
    db.lessonInstance.findMany({ where: { teacherId, id: { in: [...byLesson.keys()] }, studentId: { in: [...recipientIds] } },
      select: { id: true, teacherId: true, studentId: true, groupId: true } }),
  ]);
  const planOwners = new Map(accounts.map(account => [account.id, readPlans(account.notify)]));
  const planActions = new Set<string>();
  for (const [userId, plans] of planOwners) for (const [slotId, plan] of Object.entries(plans)) {
    const row = byLesson.get(plan.target.lessonId);
    if (!row || row.lesson.studentId !== learner.get(userId) || row.lesson.studentId !== plan.studentId ||
        !within(plan.firstActionAt, period) || plan.start === undefined || plan.end === undefined ||
        plan.firstActionAt! < plan.start || plan.firstActionAt! > plan.end ||
        (filter.format && (!plan.target.taskId || !row.steps.some(step => step.id === plan.target.taskId && step.type === filter.format))) ||
        resolveHomeworkTarget(row, plan.target).status === "unavailable") continue;
    planActions.add(JSON.stringify([userId, plan.planId ?? slotId, plan.version]));
  }

  const delivered: ConfirmedReminder[] = [];
  const reminded = new Set<string>();
  for (const notice of notices) {
    const sentAt = notice.deliveries[0]?.sentAt?.getTime();
    if (sentAt === undefined || !within(sentAt, period)) continue;
    const student = learner.get(notice.userId);
    if (!student) continue;
    const planKey = /^study:(hwp_[\w-]+):(\d+)$/.exec(notice.dedupe ?? "");
    let target: HomeworkTarget;
    if (planKey && notice.kind === "homework") {
      const plan = planOwners.get(notice.userId)?.[planKey[1]];
      const row = plan && byLesson.get(plan.target.lessonId);
      if (!plan || !row || plan.studentId !== student || row.lesson.studentId !== student ||
          plan.version !== Number(planKey[2]) || resolveHomeworkTarget(row, plan.target).status === "unavailable" ||
          (filter.format && (!plan.target.taskId || !row.steps.some(step => step.id === plan.target.taskId && step.type === filter.format)))) continue;
      target = plan.target;
    } else {
      const lessonId = /^\/class\/([\w-]+)\?/.exec(notice.link ?? "")?.[1];
      const row = lessonId && byLesson.get(lessonId);
      if (!row || row.lesson.studentId !== student) continue;
      const step = row.steps.find(step => (!filter.format || step.type === filter.format) && sameAttempt(notice.link, row.lesson.id, step));
      if (!step) continue;
      target = homeworkTarget(row.lesson.id, row.steps, step);
    }
    delivered.push({ id: notice.id, studentId: student, sentAt, target });
    reminded.add(student);
  }

  const discussed = new Set<string>();
  for (const owner of lessonScopes) {
    const row = byLesson.get(owner.id);
    if (!row) continue;
    const discussion: TopicWork = readWritingWork(row.lesson.live);
    for (const topic of discussion.lessonDiscussionV1 ?? []) {
      if (!sameLessonScope(topic, owner) || topic.reason !== "help" || topic.resolved !== true ||
          !within(topic.resolvedAt, period) || !topic.batch ||
          !row.steps.some(step => step.id === topic.taskId && step.generation === topic.generation &&
            step.batch === topic.batch && (!filter.format || step.type === filter.format))) continue;
      discussed.add(JSON.stringify([owner.id, topic.id]));
    }
  }

  return { counts: { actionsInPlan: planActions.size || null, deliveredReminders: delivered.length || null,
    remindedStudents: reminded.size || null, discussionsResolved: discussed.size || null }, deliveries: delivered };
}
