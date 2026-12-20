import "server-only";
import { Prisma } from "@prisma/client";
import { checkpointKind, checkpointStatus } from "./definition";

// Alias c is the checkpoint. Only the last attempt per item is active.
// A partial resubmission must not wake the queue before the other items arrive.
export const checkpointRevisionPhase = Prisma.sql`(
  SELECT CASE
    WHEN bool_or(r.value->-1->>'phase' = 'open') THEN 'open'
    WHEN bool_or(r.value->-1->>'phase' = 'submitted') THEN 'submitted'
  END
  FROM jsonb_each(CASE WHEN jsonb_typeof(c.results->'revisions') = 'object'
    THEN c.results->'revisions' ELSE '{}'::jsonb END) r
)`;

export const checkpointQueueTab = Prisma.sql`CASE
  WHEN c.status = ${checkpointStatus.assigned} THEN 'assigned'
  ELSE CASE ${checkpointRevisionPhase}
    WHEN 'open' THEN 'revision'
    WHEN 'submitted' THEN 'review'
    ELSE CASE WHEN c.status = ${checkpointStatus.review} THEN 'review' ELSE 'checked' END
  END
END`;

export function checkpointQueueWhere(teacherId: string, tab: string, search: Prisma.Sql) {
  return Prisma.sql`s."teacherId" = ${teacherId} AND c.kind = ${checkpointKind}
    AND c.status IN (${Prisma.join(Object.values(checkpointStatus))})
    AND ${checkpointQueueTab} = ${tab} ${search}`;
}

export const reviewNoticeKey = (id: string) => `checkpoint-submitted:${id}`;

// Call under the checkpoint lock, after the write. Reuse the original in-app
// notice without enqueueing another delivery for each individual exercise.
export async function syncRevisionNotice(tx: Prisma.TransactionClient, id: string) {
  const [row] = await tx.$queryRaw<{ teacherId: string; tab: string }[]>`
    SELECT s."teacherId", ${checkpointQueueTab} AS tab
    FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
    WHERE c.id = ${id} AND c.kind = ${checkpointKind}`;
  if (!row) return;
  const pending = row.tab === "review";
  const stamp = pending ? null : new Date();
  await tx.notification.updateMany({
    where: { userId: row.teacherId, dedupe: reviewNoticeKey(id), doneAt: pending ? { not: null } : null },
    data: { doneAt: stamp, readAt: stamp },
  });
  return row.teacherId;
}
