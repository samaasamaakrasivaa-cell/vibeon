import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "../db";

type ScheduledLesson = {
  studentId: string | null;
  startsAt: Date;
  durationMin: number;
};

/** All writes that can introduce overlaps for a teacher check and write under the same database lock. */
export function inTeacherSchedule<T>(teacherId: string, run: (tx: Prisma.TransactionClient) => Promise<T>) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${"teacher-schedule:" + teacherId}, 0))`;
    return run(tx);
  });
}

export async function hasStudentOverlap(
  tx: Prisma.TransactionClient,
  teacherId: string,
  incoming: ScheduledLesson[],
  excludeIds: string[] = [],
) {
  const candidates = incoming.filter((lesson) => lesson.studentId !== null);
  if (!candidates.length) return false;

  const [conflict] = await tx.$queryRaw<{ found: boolean }[]>`
    WITH candidate AS (
      SELECT *, "startsAt" + "durationMin" * interval '1 minute' AS ends_at
      FROM jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb)
        AS lesson("studentId" text, "startsAt" timestamp, "durationMin" int)
    )
    SELECT true AS found
    FROM candidate AS pending
    JOIN "LessonInstance" AS existing ON existing."studentId" = pending."studentId"
      AND existing."startsAt" < pending.ends_at
      AND pending."startsAt" < existing."startsAt" + existing."durationMin" * interval '1 minute'
    WHERE existing."teacherId" = ${teacherId}
      AND existing.status IN ('PLANNED', 'DONE', 'MISSED')
      ${excludeIds.length ? Prisma.sql`AND existing.id NOT IN (${Prisma.join(excludeIds)})` : Prisma.empty}
    UNION ALL
    SELECT true AS found
    FROM (
      SELECT "startsAt",
        max(ends_at) OVER (PARTITION BY "studentId" ORDER BY "startsAt", ends_at
          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS previous_end
      FROM candidate
    ) AS ordered
    WHERE "startsAt" < previous_end
    LIMIT 1
  `;
  return !!conflict;
}
