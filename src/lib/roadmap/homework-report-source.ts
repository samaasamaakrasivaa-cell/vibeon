import "server-only";
import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { sameLessonScope } from "@/lib/class/lesson-discussion";
import { readPlans } from "@/lib/study/plan-store";
import { type HomeworkTarget } from "@/lib/study/homework-target";
import { homeworkCompletion, homeworkEditionKey, homeworkHour, type HomeworkFilter, type HomeworkPeriod } from "./homework-completion";
import { homeworkObservationKey, validateHomeworkEvidence } from "./homework-observation";
import { loadHomeworkEvidence } from "@/lib/homework-evidence";
import { homeworkStudyHistoryAt, readHomeworkStudyHistory } from "../study/homework-analytics";
import { homeworkStudyEdition, projectHomeworkStudyHistory } from "./homework-study-source";
import { homeworkPlanReturns, homeworkReminderOutcomes, homeworkShortSessions } from "./homework-interventions";
import { homeworkSupportFacts } from "@/lib/teacher/homework-support";
import { homeworkRewardReport } from "./homework-rewards";
import { compareHomeworkPeriods, type PilotPeriod } from "./homework-pilot";
import { z } from "zod";

import { homeworkActivityScopes, matchesActivityTarget } from "./homework-activity-scope";
type Recipient = { id: string; userId: string | null };
export type KnownSourceCounts = {
  actionsInPlan: number | null;
  deliveredReminders: number | null;
  remindedStudents: number | null;
  discussionsResolved: number | null;
};
type ConfirmedReminder = { id: string; studentId: string; sentAt: number; target: HomeworkTarget };

function reminderTargetFromLink(link: string, lessonId: string): HomeworkTarget | undefined {
  const url = new URL(link, "https://local.invalid");
  const taskId = /^#task-([\w-]+)$/.exec(url.hash)?.[1];
  const batch = url.searchParams.get("batch");
  const generation = url.searchParams.get("generation") ?? "";
  const planVersion = url.searchParams.get("planVersion") ?? "";
  if (url.searchParams.get("tab") !== "homework" || !taskId || !batch ||
      !/^\d+$/.test(generation) || !/^\d+$/.test(planVersion) ||
      !Number.isSafeInteger(+generation) || !Number.isSafeInteger(+planVersion)) return;
  return { lessonId, batch, taskId, version: JSON.stringify([[taskId, +generation, +planVersion]]) };
}

const within = (value: number | undefined, period: HomeworkPeriod) =>
  value !== undefined && value >= period.from && value < period.to;
const pilotWindow = z.object({ from: z.string().datetime(), to: z.string().datetime(), variant: z.string().trim().min(1).max(64) })
  .transform((value): PilotPeriod => ({ from: Date.parse(value.from), to: Date.parse(value.to), variant: value.variant }));

function pilotWindows() {
  const raw = process.env.HOMEWORK_ANALYTICS_PILOT;
  if (!raw) return;
  try {
    const parsed = z.object({ before: pilotWindow, after: pilotWindow }).safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch { /* No comparison without a complete pilot configuration. */ }
}

export async function observedHomeworkReport(teacherId: string, recipients: readonly Recipient[],
  period: HomeworkPeriod, filter: HomeworkFilter, delivered: readonly ConfirmedReminder[] = []) {
  const selectedIds = recipients.filter(student => !filter.studentId || student.id === filter.studentId).map(s => s.id);
  if (!selectedIds.length) return;
  const [teacher, learners] = await Promise.all([
    db.user.findUnique({ where: { id: teacherId, role: "TEACHER" }, select: { id: true, role: true } }),
    db.student.findMany({ where: { teacherId, id: { in: selectedIds }, user: { role: "STUDENT" } },
      select: { id: true, user: { select: { notify: true } } } }),
  ]);
  if (!teacher) return;
  const entries = learners.flatMap(learner => readHomeworkStudyHistory(learner.user?.notify, learner.id, -Infinity, period.to));
  const windows = pilotWindows();
  const from = Math.min(period.from, windows?.before.from ?? Infinity, windows?.after.from ?? Infinity);
  const targetLessons = [...new Set([...delivered.map(entry => entry.target.lessonId),
    ...entries.flatMap(entry => entry.target?.lessonId ?? [])])];
  // Retain every version and event of a selected lesson. A dated event or an exact
  // plan/reminder target can refer to an assignment issued before the report window.
  const lessons = await db.$queryRaw<{ id: string | null; earliest: number | null }[]>`
    WITH owned AS (
      SELECT l.id,
        CASE WHEN jsonb_typeof(l.live->${homeworkObservationKey}->'editions') = 'array'
          THEN l.live->${homeworkObservationKey}->'editions' ELSE '[]'::jsonb END AS editions,
        CASE WHEN jsonb_typeof(l.live->${homeworkObservationKey}->'facts') = 'array'
          THEN l.live->${homeworkObservationKey}->'facts' ELSE '[]'::jsonb END AS facts
      FROM "LessonInstance" l JOIN "Student" s ON s.id = l."studentId" AND s."teacherId" = l."teacherId"
      WHERE l."teacherId" = ${teacherId} AND l."studentId" IN (${Prisma.join(selectedIds)})
        AND l.live->${homeworkObservationKey}->>'teacherId' = l."teacherId"
        AND l.live->${homeworkObservationKey}->>'lessonId' = l.id
        AND l.live->${homeworkObservationKey}->>'studentId' = l."studentId"
    ), coverage AS (
      SELECT min(CASE WHEN jsonb_typeof(e->'issuedAt') = 'number' THEN (e->>'issuedAt')::double precision END) AS earliest
      FROM owned CROSS JOIN LATERAL jsonb_array_elements(editions) e WHERE e->'observed' = 'true'::jsonb
    ), candidates AS (
      SELECT id FROM owned o WHERE EXISTS (
        SELECT FROM jsonb_array_elements(o.editions) e
        WHERE CASE WHEN jsonb_typeof(e->'issuedAt') = 'number' THEN (e->>'issuedAt')::numeric >= ${from}
          AND (e->>'issuedAt')::numeric <= ${period.to} ELSE false END
      ) OR EXISTS (
        SELECT FROM jsonb_array_elements(o.facts) f
        WHERE CASE WHEN jsonb_typeof(f->'at') = 'number' THEN (f->>'at')::numeric >= ${from}
          AND (f->>'at')::numeric <= ${period.to} ELSE false END
      ) ${targetLessons.length ? Prisma.sql`OR o.id IN (${Prisma.join(targetLessons)})` : Prisma.empty}
    )
    SELECT candidates.id, coverage.earliest FROM coverage LEFT JOIN candidates ON true
  `;
  const { issues, facts } = validateHomeworkEvidence(await loadHomeworkEvidence(db, teacher, lessons.flatMap(lesson => lesson.id ?? [])));
  const study = projectHomeworkStudyHistory(teacherId, entries, issues, period, filter);
  const earliest = lessons[0]?.earliest ?? Infinity;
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
    if (!match || (filter.format && !match.steps.some(step => step.format === filter.format))) return [];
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
        ? projectHomeworkStudyHistory(teacherId, homeworkStudyHistoryAt(entries, to), issues, interval, filter)
        : study;
      const value = homeworkCompletion(withStudy(historical), facts, { ...observation, to }, interval, filter);
      if (value.total) trend.unshift({ ...interval, started: value.started, timely: value.timely, total: value.total });
    }
  }
  const rewards = filter.mode || filter.format || filter.category || filter.planned !== undefined
    ? undefined : await confirmedRewards(teacherId, selectedIds, issues, facts, period).catch(() => undefined);
  const pilot = windows && observation && !filter.mode && filter.planned === undefined
    ? compareHomeworkPeriods(issues, facts, observation, windows.before, windows.after, filter)
    : null;
  return {
    observation,
    formats: [...new Set(issues.flatMap(issue => issue.exercises.map(exercise => exercise.format)))],
    completion: observation ? homeworkCompletion(withStudy(study), facts, observation, period, filter) : null,
    plans,
    sessions: study.sessions.length ? homeworkShortSessions(study.sessions, facts, issues, time, period) : undefined,
    reminders: reminders.length ? homeworkReminderOutcomes(reminders, facts, issues, time, period) : undefined,
    reminderCounts: {
      deliveredReminders: reminders.length || null,
      remindedStudents: new Set(reminders.map(reminder => reminder.studentId)).size || null,
    },
    trend, rewards, comparison: pilot?.strata.length ? pilot : undefined,
  };
}

async function confirmedRewards(teacherId: string, selectedIds: string[], issues: Parameters<typeof homeworkRewardReport>[1],
  facts: Parameters<typeof homeworkRewardReport>[2], period: HomeworkPeriod) {
  const participating = await db.studentEvent.findMany({
    where: { teacherId, studentId: { in: selectedIds }, id: { startsWith: "hw-cheer-" },
      student: { teacherId } },
    distinct: ["studentId"], select: { studentId: true },
  });
  const events = (await Promise.all(participating.map(async ({ studentId }) =>
    (await homeworkSupportFacts(teacherId, studentId)).map(event => ({ ...event, studentId }))))).flat();
  if (!events.length) return;
  const origins = await db.lessonInstance.findMany({
    where: { teacherId, studentId: { in: participating.map(s => s.studentId) },
      id: { in: [...new Set(events.map(event => event.lessonId))] } },
    select: { id: true, studentId: true },
  });
  const owner = new Map(origins.map(lesson => [lesson.id, lesson.studentId]));
  const scoped = events.filter(event => owner.get(event.lessonId) === event.studentId);
  if (!scoped.length) return;
  const observed = scoped.some(event => [event.shownAt, event.hiddenAt, event.confirmedAt].some(at => within(at, period)));
  if (!observed) return;
  return homeworkRewardReport(scoped, issues, facts, { teacherId, from: period.from, to: period.to }, period);
}

export async function confirmedHomeworkActivity(teacherId: string, recipients: readonly Recipient[],
  period: HomeworkPeriod, filter: HomeworkFilter): Promise<{ counts: KnownSourceCounts; deliveries: ConfirmedReminder[] }> {
  const unknown = { counts: { actionsInPlan: null, deliveredReminders: null, remindedStudents: null, discussionsResolved: null }, deliveries: [] };
  // These sources cannot classify confirmed facts by learning mode or by the
  // historical assignment priority. Apply those slices after a snapshot join.
  if (filter.mode || filter.category || filter.planned !== undefined) return unknown;
  const eligible = recipients.filter(student => !filter.studentId || student.id === filter.studentId);
  const learner = new Map(eligible.filter(s => s.userId).map(s => [s.userId!, s.id]));
  const recipientIds = new Set(eligible.map(s => s.id));
  if (!recipientIds.size) return unknown;
  const userIds = [...learner.keys()];
  const [accounts, notices] = await Promise.all([
    db.user.findMany({ where: { id: { in: userIds }, role: "STUDENT" }, select: { id: true, notify: true } }),
    db.notification.findMany({
      where: {
        userId: { in: userIds },
        OR: [{ kind: { in: ["hw_due", "homework_reminder", "hw_retired"] } },
          { kind: "homework", dedupe: { startsWith: "study:hwp_" } }],
        deliveries: { some: { status: "sent", sentAt: { gte: new Date(period.from), lt: new Date(period.to) } } },
      },
      select: { id: true, userId: true, kind: true, dedupe: true, link: true,
        deliveries: { where: { status: "sent", sentAt: { not: null } }, orderBy: { sentAt: "asc" }, take: 1,
          select: { sentAt: true, userId: true } } },
    }),
  ]);
  const planOwners = new Map(accounts.map(account => [account.id, readPlans(account.notify)]));
  const planReminderRecipients = new Set(notices.filter(notice => notice.kind === "homework").map(notice => notice.userId));
  const planHistory = new Map(accounts.flatMap(account => {
    const studentId = learner.get(account.id);
    if (!studentId || !planReminderRecipients.has(account.id)) return [];
    const entries = readHomeworkStudyHistory(account.notify, studentId, -Infinity, period.to);
    return [[account.id, new Map(entries.filter(entry => entry.kind === "plan").map(entry => [entry.id, entry]))] as const];
  }));
  const activePlanKeys = new Set(notices.flatMap(notice => {
    const planId = notice.kind === "homework" ? /^study:(hwp_[\w-]+):\d+$/.exec(notice.dedupe ?? "")?.[1] : undefined;
    return planId ? [JSON.stringify([notice.userId, planId])] : [];
  }));
  const planLessonIds = [...new Set([...planOwners].flatMap(([userId, plans]) => Object.entries(plans)
    .filter(([id, plan]) => within(plan.firstActionAt, period) || activePlanKeys.has(JSON.stringify([userId, id])))
    .map(([, plan]) => plan.target.lessonId)))];
  const lessonScopes = await homeworkActivityScopes(teacherId, [...recipientIds], planLessonIds, period);
  const byLesson = new Map(lessonScopes.map(row => [row.id, row]));
  const planActions = new Set<string>();
  for (const [userId, plans] of planOwners) for (const [slotId, plan] of Object.entries(plans)) {
    const row = byLesson.get(plan.target.lessonId);
    if (!row || row.studentId !== learner.get(userId) || row.studentId !== plan.studentId ||
        !within(plan.firstActionAt, period) || plan.start === undefined || plan.end === undefined ||
        plan.firstActionAt! < plan.start || plan.firstActionAt! > plan.end ||
        !matchesActivityTarget(row, plan.target, filter.format)) continue;
    planActions.add(JSON.stringify([userId, plan.planId ?? slotId, plan.version]));
  }

  const delivered: ConfirmedReminder[] = [];
  for (const notice of notices) {
    const first = notice.deliveries[0];
    if (first?.userId !== notice.userId) continue;
    const sentAt = first.sentAt?.getTime();
    if (sentAt === undefined || !within(sentAt, period)) continue;
    const student = learner.get(notice.userId);
    if (!student) continue;
    const planKey = /^study:(hwp_[\w-]+):(\d+)$/.exec(notice.dedupe ?? "");
    let target: HomeworkTarget | undefined;
    if (planKey && notice.kind === "homework") {
      const plan = planOwners.get(notice.userId)?.[planKey[1]];
      const row = plan && byLesson.get(plan.target.lessonId);
      if (plan && row && plan.studentId === student && row.studentId === student &&
          plan.version === Number(planKey[2]) && matchesActivityTarget(row, plan.target, filter.format)) {
        target = plan.target;
      } else {
        // Moving or cancelling a plan clears its live slot and link, but keeps sent deliveries.
        const saved = planHistory.get(notice.userId)?.get(`plan:${planKey[1]}:${planKey[2]}`);
        if (saved?.planVersion === Number(planKey[2]) && saved.savedAt <= sentAt &&
            (saved.status === "scheduled" || sentAt < saved.at)) target = saved.target;
      }
    } else {
      const lessonId = /^\/class\/([\w-]+)\?/.exec(notice.link ?? "")?.[1];
      if (notice.link && lessonId) target = reminderTargetFromLink(notice.link, lessonId);
    }
    if (target) delivered.push({ id: notice.id, studentId: student, sentAt, target });
  }

  const discussed = new Set<string>();
  for (const owner of lessonScopes) {
    for (const topic of owner.topics) {
      if (!topic.id || !sameLessonScope(topic, owner) || !topic.batch ||
          !owner.steps.some(step => step.id === topic.taskId && step.generation === topic.generation &&
            step.batch === topic.batch && (!filter.format || step.type === filter.format))) continue;
      discussed.add(JSON.stringify([owner.id, topic.id]));
    }
  }

  return { counts: { ...unknown.counts, actionsInPlan: planActions.size || null, discussionsResolved: discussed.size || null },
    deliveries: delivered };
}
