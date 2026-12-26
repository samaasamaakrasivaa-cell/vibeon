import "server-only";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { hasHomeworkComparison } from "../class/homework-comparison";
import { db } from "../db";
import { isDemoEmail } from "../auth/cabinet";
import { birthdayDate } from "../birthdays";
import { isoDay } from "../time";
import { examInProgress, lockedAssignments } from "../homework-priority-server";
import { activity } from "../homework-milestones";
import { homeworkTaskDone, isAssignedHomeworkTask, isHomeworkDraft } from "../homework-review";
import { readWritingWork, writingComplete, writingValues } from "../homework-writing";
import { classroomHomework, homeworkTaskIds } from "../class/homework-template";
import { ALL_TYPES } from "../tasks/catalog";
import { supportsMaterialAnswer } from "../tasks/image-answer";
import { supportPrefix, supportWeek, type SupportCard } from "./homework-support-rules";

type Client = Prisma.TransactionClient;
const eventData = z.object({
  lessonId: z.string(), taskId: z.string(), generation: z.number(), batch: z.string().optional(), later: z.boolean(),
  hiddenAt: z.number().optional(), confirmedAt: z.number().optional(), comparisonOpenedAt: z.number().optional(),
});
export function supportData(text: string) {
  try { return eventData.safeParse(JSON.parse(text)).data; } catch { return undefined; }
}

const selection = {
  id: true, status: true, shownToStudent: true, studentId: true, taskId: true, lessonInstanceId: true, payload: true, teacherReview: true,
  task: { select: { id: true, type: true, content: true, options: true, title: true, section: true, hidden: true, templateId: true } },
  student: { select: { birthday: true, form: true, timezone: true, user: { select: { lang: true, id: true } } } },
  lessonInstance: { select: { live: true, homework: true, templateId: true, studentId: true } },
} satisfies Prisma.AnswerSelect;
type Source = Prisma.AnswerGetPayload<{ select: typeof selection }>;

export function supportId(lessonId: string, studentId: string, taskId: string, generation: number, returnedAt: string) {
  return supportPrefix + createHash("sha256").update(JSON.stringify([
    lessonId, studentId, taskId, generation, returnedAt,
  ])).digest("hex");
}

function acceptedRevision(row: Source, now: number): SupportCard | undefined {
  const { task, lessonInstance: lesson, student } = row;
  if (row.studentId !== lesson.studentId || !lesson.homework || !student.user) return;
  const birthday = birthdayDate(student.birthday, student.form);
  if (!birthday || !(birthday.getUTCFullYear() > 1900)) return;
  const today = isoDay(new Date(now), student.timezone);
  if (birthday.toISOString().slice(0, 10) > String(Number(today.slice(0, 4)) - 18) + today.slice(4)) return;

  const assignment = classroomHomework(lesson.homework, lesson.live, lesson.templateId);
  if (task.templateId !== lesson.templateId && !homeworkTaskIds(assignment).includes(task.id)) return;
  if (task.hidden || !isAssignedHomeworkTask(task, assignment) || isHomeworkDraft(row.payload) || !homeworkTaskDone(task, row.payload, true)) return;
  const work = readWritingWork(lesson.live);
  if (!hasHomeworkComparison({ id: row.lessonInstanceId, studentId: lesson.studentId }, task, row, work)) return;
  const exercise = work.exercises[task.id];
  const previous = exercise?.attempts?.at(-1);
  const review = row.teacherReview as { ok?: boolean; at?: string } | null;
  if (review?.ok !== true || !review.at) return;
  const generation = work.history?.[task.id]?.length ?? 0;
  const marks = activity(lesson.live, task.id, generation);
  const acceptedAt = Date.parse(review.at);
  if (!(acceptedAt <= now) || marks.withdrawn) return;
  let returnedAt: string;
  if (task.type === "record" || task.type === "speak") {
    const prior = work.previousRecordings?.[task.id]?.at(-1);
    const feedback = prior?.review as { at?: string } | null;
    // Upload also sets lastAction. Require the explicit hwSubmit for this replacement.
    if (!prior || !feedback?.at || !marks.resubmitted || !marks.lastAction ||
        !(Date.parse(feedback.at) <= Date.parse(prior.at) && Date.parse(prior.at) < marks.resubmitted &&
          marks.resubmitted <= marks.lastAction && marks.lastAction <= acceptedAt)) return;
    returnedAt = prior.at;
  } else {
    if (!exercise?.published?.correct || exercise.state !== "accepted" || !previous ||
        !marks.returned || !marks.resubmitted ||
        !(Date.parse(previous.returnedAt) <= marks.returned && marks.returned <= marks.resubmitted &&
          marks.resubmitted <= acceptedAt)) return;
    const values = writingValues(task, row.payload);
    if (!writingComplete(values) || !Object.keys(values).some(key => previous.values[key].trim() !== values[key].trim())) return;
    returnedAt = previous.returnedAt;
  }
  const id = supportId(row.lessonInstanceId, row.studentId, task.id, generation, returnedAt);
  return { id, lessonId: row.lessonInstanceId, taskId: task.id, generation, acceptedAt, lang: student.user.lang,
    batch: assignment.batches.find(b => b.taskIds.includes(task.id))?.id, title: task.title, later: false };
}

// A Speaking plan is auxiliary. Only a replacement recording can qualify.
const materialTypes = ALL_TYPES.filter(type => type !== "speak" && supportsMaterialAnswer(type));

function sources(teacherId: string, ids: string[]): Prisma.AnswerWhereInput {
  return {
    studentId: { in: ids }, status: "REVIEWED",
    student: { teacherId, status: "ACTIVE", teacher: { blockedAt: null } },
    lessonInstance: { teacherId, status: { in: ["PLANNED", "DONE"] }, homework: { isNot: null } },
    task: {
      template: { unit: { course: { teacherId } } },
      OR: [
        { type: { in: ["essay", "open", "translate", "transform", "record", "speak", "image"] } },
        { type: { in: materialTypes }, options: { path: ["answer"], equals: true } },
      ],
    },
  };
}

// A scoped rehearsal never falls back to the global pilot. Resolve the scope again on every decision.
function supportScope(teacherId: string, ids: string[]) {
  const mode = process.env.HOMEWORK_CHEERS;
  if (mode === "on") return { ids, pairOnly: false };
  if (!mode?.startsWith("pair:")) return null;
  const match = ids.find(id => mode === "pair:" + createHash("sha256").update(teacherId + ":" + id).digest("hex"));
  return match ? { ids: [match], pairOnly: true } : null;
}

async function linkedDemo(client: Client, teacherId: string, studentId: string) {
  const student = await client.student.findUnique({
    where: { id: studentId, teacherId, status: "ACTIVE" },
    select: {
      user: { select: { id: true, role: true, email: true, linkedUserId: true } },
      teacher: { select: { user: { select: { role: true, linkedUserId: true } } } },
    },
  });
  const learner = student?.user;
  const teacher = student?.teacher.user;
  return learner?.role === "STUDENT" && teacher?.role === "TEACHER" && isDemoEmail(learner.email) &&
    learner.linkedUserId === teacherId && teacher.linkedUserId === learner.id;
}

export async function supportCards(client: Client, teacherId: string, ids: string[], now = Date.now()) {
  const cards = new Map<string, SupportCard>();
  const scope = supportScope(teacherId, ids);
  if (!scope || !scope.ids.length) return cards;
  if (scope.pairOnly && !await linkedDemo(client, teacherId, scope.ids[0])) return cards;
  const since = new Date(now - supportWeek);
  const answers = await client.answer.findMany({
    where: { ...sources(teacherId, scope.ids), updatedAt: { gt: since } }, select: selection,
  });
  const locked = await lockedAssignments(client, [...new Set(answers.map(row => row.taskId))]);
  const candidates = answers.flatMap(row => {
    if (locked.has(row.taskId) || examInProgress(row.lessonInstance.live, row.taskId)) return [];
    const card = acceptedRevision(row, now);
    return card && card.acceptedAt > +since ?
      [{ card, sid: row.studentId }] : [];
  }).sort((a, b) => b.card.acceptedAt - a.card.acceptedAt || a.card.id.localeCompare(b.card.id));
  if (!candidates.length) return cards;
  const events = await client.studentEvent.findMany({
    where: { teacherId, studentId: { in: scope.ids }, id: { startsWith: supportPrefix },
      OR: [{ createdAt: { gt: since } }, { id: { in: candidates.map(c => c.card.id) } }] },
  });
  const recent = new Map(events.filter(e => e.createdAt > since).map(e => [e.studentId, e.id]));
  const known = new Map(events.map(event => [event.id, event]));
  for (const { sid, card } of candidates) {
    if (cards.has(sid) || (recent.has(sid) && recent.get(sid) !== card.id)) continue;
    const event = known.get(card.id);
    const stored = event && supportData(event.text);
    if (event && (!stored || stored.hiddenAt || stored.confirmedAt)) continue;
    cards.set(sid, { ...card, allowExternal: !scope.pairOnly, later: !!stored?.later });
  }
  return cards;
}

export type SupportDecision = "show" | "later" | "hide" | { name: string; why: string; external: boolean };

/** Serialize both tabs on the recipient, then re-read the published attempt under the classroom lock. */
export async function decideSupport(teacherId: string, studentId: string, id: string, decision: SupportDecision) {
  const scope = supportScope(teacherId, [studentId]);
  if (!scope || !id.startsWith(supportPrefix)) return null;
  if (scope.pairOnly && typeof decision === "object" && decision.external) return null;
  return db.$transaction(async tx => {
    const owned = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Student" WHERE id = ${studentId}
      AND "teacherId" = ${teacherId} AND status = 'ACTIVE' FOR NO KEY UPDATE`;
    if (!owned.length) return null;
    if (scope.pairOnly) {
      // Hold both account links through the grant. A concurrent unlink must not race confirmation.
      const pair = await tx.$queryRaw<{ id: string }[]>`SELECT t.id FROM "User" t
        JOIN "User" u ON u.id = t."linkedUserId" AND u."linkedUserId" = t.id
        JOIN "Student" s ON s."userId" = u.id
        WHERE t.id = ${teacherId} AND s.id = ${studentId} FOR SHARE OF t, u SKIP LOCKED`;
      if (!pair.length) return null;
    }
    const event = await tx.studentEvent.findFirst({ where: { id, studentId, teacherId } });
    const stored = event && supportData(event.text);
    if (event && (!stored || stored.hiddenAt || stored.confirmedAt)) return null;
    if (stored) {
      await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${stored.lessonId} AND "teacherId" = ${teacherId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Answer" WHERE "lessonInstanceId" = ${stored.lessonId}
        AND "studentId" = ${studentId} AND "taskId" = ${stored.taskId} FOR UPDATE`;
    }
    const card = (await supportCards(tx, teacherId, [studentId])).get(studentId);
    if (card?.id !== id) return null;
    const now = new Date();
    if (decision === "show") {
      const { lessonId, taskId, generation, batch } = card;
      // Never show a technical row as an open manual event, including on rollback.
      if (!event) await tx.studentEvent.create({ data: { id, teacherId, studentId, doneAt: now, day: isoDay(now, "UTC"),
        text: JSON.stringify({ lessonId, taskId, generation, batch, later: false }) } });
      return { id };
    }
    if (!stored) return null;
    if (decision === "later") stored.later = true;
    else if (decision === "hide") stored.hiddenAt = +now;
    else {
      const user = (await tx.student.findUniqueOrThrow({ where: { id: studentId }, select: { userId: true } })).userId;
      if (!user || !decision.name || !decision.why) return null;
      await tx.award.create({ data: { id, studentId, teacherId, kind: "cheer", icon: "heart", color: "rose",
        name: decision.name, why: decision.why, pinned: false, onMain: false } });
      stored.confirmedAt = +now;
      const notice = { userId: user, kind: "award", dedupe: id, link: "/student/progress?tab=awards",
        title: card.lang === "EN" ? "Your teacher sent you encouragement." : "Преподаватель прислал поощрение." };
      await tx.studentEvent.update({ where: { id }, data: { text: JSON.stringify(stored), doneAt: now } });
      if (!decision.external) await tx.notification.create({ data: notice });
      return { id, notice: decision.external ? notice : undefined };
    }
    await tx.studentEvent.update({ where: { id }, data: { text: JSON.stringify(stored), doneAt: now } });
    return { id };
  });
}

export async function homeworkSupportFacts(teacherId: string, studentId: string) {
  const events = await db.studentEvent.findMany({ where: { teacherId, studentId, id: { startsWith: supportPrefix } },
    select: { id: true, text: true, createdAt: true } });
  return events.flatMap(({ id, text, createdAt }) => {
    const data = supportData(text);
    if (!data) return [];
    const { hiddenAt, confirmedAt, comparisonOpenedAt } = data;
    return [{ id, reason: "revisionAccepted" as const, lessonId: data.lessonId, batch: data.batch ?? "legacy",
      generation: data.generation, shownAt: +createdAt, hiddenAt, confirmedAt, comparisonOpenedAt }];
  });
}

/** Read report events in one query. A decision can happen after the original showing. */
export async function homeworkSupportFactsForReport(teacherId: string, studentIds: string[], period: { from: number; to: number }) {
  if (!studentIds.length) return [];
  const events = await db.$queryRaw<{ id: string; studentId: string; createdAt: Date; data: unknown }[]>`
    WITH owned AS MATERIALIZED (
      SELECT e.id, e."studentId", e."createdAt",
        CASE WHEN pg_input_is_valid(e.text, 'jsonb') THEN e.text::jsonb END AS data
      FROM "StudentEvent" e JOIN "Student" s ON s.id = e."studentId" AND s."teacherId" = e."teacherId"
      WHERE e."teacherId" = ${teacherId} AND e."studentId" IN (${Prisma.join(studentIds)})
        AND starts_with(e.id, ${supportPrefix})
    )
    SELECT e.id, e."studentId", e."createdAt",
      jsonb_strip_nulls(jsonb_build_object('lessonId', e.data->'lessonId', 'taskId', e.data->'taskId',
        'batch', e.data->'batch', 'generation', e.data->'generation', 'later', e.data->'later',
        'hiddenAt', e.data->'hiddenAt', 'confirmedAt', e.data->'confirmedAt')) AS data
    FROM owned e JOIN "LessonInstance" l ON l.id = e.data->>'lessonId'
      AND l."teacherId" = ${teacherId} AND l."studentId" = e."studentId"
    WHERE (e."createdAt" >= ${new Date(period.from)} AND e."createdAt" < ${new Date(period.to)})
      OR EXISTS (
        SELECT FROM (VALUES (e.data->'confirmedAt'), (e.data->'hiddenAt')) decision(at)
        WHERE CASE WHEN jsonb_typeof(decision.at) = 'number'
          THEN (decision.at::numeric) >= ${period.from} AND (decision.at::numeric) < ${period.to}
          ELSE false END
      )
  `;
  return events.flatMap(({ id, studentId, createdAt, data }) => {
    const parsed = eventData.safeParse(data);
    if (!parsed.success) return [];
    const { lessonId, taskId, batch, generation, hiddenAt, confirmedAt } = parsed.data;
    return [{ id, studentId, lessonId, taskId, batch: batch ?? "legacy", generation, shownAt: +createdAt, hiddenAt, confirmedAt }];
  });
}
