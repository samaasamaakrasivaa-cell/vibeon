import "server-only";

import { Prisma } from "@prisma/client";

/**
 * Serialize destructive Builder operations with each other, new cards and
 * the FK references created when a lesson is assigned or an answer is saved.
 * Always take locks in id order (templates first, then their tasks).
 * The history check and the write MUST run in this same transaction.
 */
export async function lockBuilderTemplates(tx: Prisma.TransactionClient, templateIds: string[]) {
  const ids = [...new Set(templateIds)].sort();
  if (!ids.length) return [];
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "LessonTemplate" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE
  `;
  if (locked.length) {
    await tx.$queryRaw`
      SELECT id FROM "Task" WHERE "templateId" IN (${Prisma.join(locked.map(({ id }) => id))}) ORDER BY id FOR UPDATE
    `;
  }
  return locked.map(({ id }) => id);
}

/**
 * Whole-template replacement, merge or deletion must not mutate any assigned
 * template. For a single card, allow editing in a planned/live lesson before
 * there is evidence of use or issuance (the live classroom relies on this).
 * Historical lessons and any attempted or assigned homework remain protected.
 *
 * Homework assignments and old generations also store ids in arrays / JSON,
 * without foreign keys. Check those, not just the current Answer table.
 * Restrict JSON history lookup to the material owner's lessons. Return only
 * existence, never any student content.
 */
export async function builderHistoryProtected(
  tx: Prisma.TransactionClient, teacherId: string, templateIds: string[], taskIds?: string[],
  options: { allowTimingOnlyAnswers?: boolean } = {},
): Promise<boolean> {
  const whole = taskIds === undefined;
  if (!templateIds.length) return false;
  const instance = await tx.lessonInstance.findFirst({
    where: {
      templateId: { in: templateIds },
      ...(whole ? {} : { OR: [{ status: "DONE" }, { finishedAt: { not: null } }] }),
    },
    select: { id: true },
  });
  if (instance) return true;

  const ids = taskIds ?? (await tx.task.findMany({
    where: { templateId: { in: templateIds } }, select: { id: true },
  })).map(({ id }) => id);
  if (ids.length) {
    // Only a same-card edit in the live lesson may exempt a row created by
    // timing telemetry. A deletion, change of type/placement/visibility, or
    // template rewrite still protects every row (including duration).
    // Compare the entire JSON object to {}, not a score/truthiness test:
    // choice 0, explicit blanks, and any comments/attempt metadata are work.
    const timingOnly: Prisma.AnswerWhereInput = {
      status: "DRAFT", payload: { equals: {} }, attempts: 0,
      teacherReview: { equals: Prisma.DbNull }, aiDraft: { equals: Prisma.DbNull },
      shownToStudent: false,
      lessonMs: { gte: 0 }, hwMs: { gte: 0 },
      OR: [{ lessonMs: { gt: 0 } }, { hwMs: { gt: 0 } }],
      lessonInstance: { status: "PLANNED", finishedAt: null, templateId: { in: templateIds } },
    };
    const mayIgnoreTiming = !whole && options.allowTimingOnlyAnswers === true;
    if (await tx.answer.findFirst({ where: {
      taskId: { in: ids }, ...(mayIgnoreTiming ? { NOT: timingOnly } : {}),
    }, select: { id: true } })) return true;
    // The AI-review journal can retain a review independently of Answer.
    if (await tx.aiReview.findFirst({
      where: { teacherId, taskId: { in: ids } }, select: { id: true },
    })) return true;
    if (await tx.question.findFirst({ where: { taskId: { in: ids } }, select: { id: true } })) return true;
    if (await tx.homework.findFirst({
      where: { OR: [
        { taskIds: { hasSome: ids } }, { extraTaskIds: { hasSome: ids } },
        { taskOrder: { hasSome: ids } }, { removedTaskIds: { hasSome: ids } },
      ] }, select: { id: true },
    })) return true;
  }
  const refs = [...new Set(whole ? [...templateIds, ...ids] : ids)];
  if (!refs.length) return false;
  // Search exact JSON strings (the id, not a substring) in retained homework
  // assignments, previous reviewed generations, discussion and annotation
  // records. Older releases can leave them behind when changing the template.
  // Active navigation/spotlight state alone does NOT lock a live exercise.
  const [history] = await tx.$queryRaw<{ present: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM "LessonInstance" l
      WHERE (l."teacherId" = ${teacherId} OR EXISTS (
        SELECT 1 FROM "Student" s WHERE s.id = l."studentId" AND s."teacherId" = ${teacherId}
      ))
      AND EXISTS (
        SELECT 1 FROM unnest(ARRAY[${Prisma.join(refs)}]::text[]) ref(id)
        WHERE strpos(coalesce((l.live->'hwByTemplate')::text, ''), to_jsonb(ref.id)::text) > 0
           OR strpos(coalesce((l.live->'homeworkBatchesV1')::text, ''), to_jsonb(ref.id)::text) > 0
           OR strpos(coalesce((l.live->'homeworkWritingV1')::text, ''), to_jsonb(ref.id)::text) > 0
           OR strpos(coalesce(l.board::text, ''), to_jsonb(ref.id)::text) > 0
           OR EXISTS (
             SELECT 1 FROM "LessonSummary" summary WHERE summary."lessonInstanceId" = l.id
               AND (strpos(summary.topics::text, to_jsonb(ref.id)::text) > 0
                 OR strpos(summary.checks::text, to_jsonb(ref.id)::text) > 0
                 OR strpos(summary.notes::text, to_jsonb(ref.id)::text) > 0)
           )
      )
    ) AS present
  `;
  return history.present;
}

export const builderTransactionOptions = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30_000 } as const;

/** A lesson card is not homework merely because its template has been
 * attached. Check explicit assignments, including legacy template switches. */
export async function issuedHomeworkCard(tx: Prisma.TransactionClient, teacherId: string, taskId: string) {
  if (await tx.homework.findFirst({
    where: { OR: [{ taskIds: { has: taskId } }, { extraTaskIds: { has: taskId } }],
      NOT: { removedTaskIds: { has: taskId } } },
    select: { id: true },
  })) return true;
  const [legacy] = await tx.$queryRaw<{ present: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM "LessonInstance" l
      WHERE (l."teacherId" = ${teacherId} OR EXISTS (
        SELECT 1 FROM "Student" s WHERE s.id = l."studentId" AND s."teacherId" = ${teacherId}
      ))
      AND l.live->>'hwHistoryRestored' IS DISTINCT FROM 'true'
      AND EXISTS (
        SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(l.live->'hwByTemplate') = 'object'
          THEN l.live->'hwByTemplate' ELSE '{}'::jsonb END) h
        WHERE h.key IS DISTINCT FROM l."templateId"
          AND (h.value->'taskIds' ? ${taskId} OR h.value->'extraTaskIds' ? ${taskId})
          AND NOT coalesce(h.value->'removedTaskIds' ? ${taskId}, false)
      )
    ) AS present
  `;
  return legacy.present;
}
