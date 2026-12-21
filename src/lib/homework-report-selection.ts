import "server-only";
import { Prisma } from "@prisma/client";
import { homeworkBatchKey, readHomeworkBatches, wordPracticeAssignments } from "./class/homework-batches";
import { db } from "./db";
import { homeworkObservationKey } from "./roadmap/homework-observation";
import type { HomeworkPeriod } from "./roadmap/homework-completion";

type SelectionRow = {
  id: string;
  studentId: string;
  teacherId: string;
  live: unknown;
  wordTraining: string[];
  matchesPeriod: boolean;
  unlinkedTasks: boolean;
};

export function homeworkReportStudents<T extends { id: string }>(students: readonly T[], requested?: string) {
  return requested ? students.filter(student => student.id === requested) : students;
}

/** Reads only assignment metadata. Scope the detail read to the batch period, not the lesson date. */
export async function homeworkReportSelection(teacherId: string, studentIds: string[], period: HomeworkPeriod,
  client: Prisma.TransactionClient = db) {
  if (!studentIds.length) return [];
  const from = new Date(period.from).toISOString();
  const to = new Date(period.to).toISOString();
  return client.$queryRaw<SelectionRow[]>`
    WITH owned AS (
      SELECT l.id, l."teacherId", l."studentId", l.live->${homeworkObservationKey} AS ledger,
        CASE WHEN jsonb_typeof(l.live->${homeworkBatchKey}) = 'array'
          THEN l.live->${homeworkBatchKey} ELSE '[]'::jsonb END AS batches,
        h."taskIds" || h."extraTaskIds" AS tasks, coalesce(h."removedTaskIds", ARRAY[]::text[]) AS removed,
        coalesce(h."wordTraining", ARRAY[]::text[]) AS words, NOT h.manual AS implicit_tasks,
        CASE WHEN l.live->'hwHistoryRestored' IS DISTINCT FROM 'true'::jsonb AND
          jsonb_typeof(l.live->'hwByTemplate') = 'object'
          THEN (l.live->'hwByTemplate') - coalesce(l."templateId", '') ELSE '{}'::jsonb END AS archive
      FROM "LessonInstance" l JOIN "Homework" h ON h."lessonInstanceId" = l.id
        JOIN "Student" s ON s.id = l."studentId" AND s."teacherId" = l."teacherId"
      WHERE l."teacherId" = ${teacherId} AND l."studentId" IN (${Prisma.join(studentIds)})
        AND s.status = 'ACTIVE' AND l.status IN ('DONE', 'PLANNED')
    ), flags AS (
      SELECT o.*,
        EXISTS (
          SELECT FROM jsonb_array_elements(o.batches) b
          WHERE b->>'issuedAt' >= ${from} AND b->>'issuedAt' < ${to}
        ) OR EXISTS (
          SELECT FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.ledger->'editions') = 'array'
            THEN o.ledger->'editions' ELSE '[]'::jsonb END) e
          WHERE CASE WHEN jsonb_typeof(e->'issuedAt') = 'number'
            THEN (e->>'issuedAt')::numeric >= ${period.from} AND (e->>'issuedAt')::numeric < ${period.to}
            ELSE false END
        ) AS matches_period,
        EXISTS (
          SELECT FROM unnest(o.tasks) task WHERE NOT task = ANY(o.removed)
          AND NOT EXISTS (
            SELECT FROM jsonb_array_elements(o.batches) b WHERE b->'taskIds' ? task
          )
        ) OR o.implicit_tasks OR EXISTS (
          SELECT FROM jsonb_each(o.archive) a
          WHERE coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(a.value->'taskIds') = 'array'
            THEN a.value->'taskIds' ELSE '[]'::jsonb END), 0) > 0
            OR coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(a.value->'extraTaskIds') = 'array'
            THEN a.value->'extraTaskIds' ELSE '[]'::jsonb END), 0) > 0
        ) AS unlinked_tasks
      FROM owned o
    )
    SELECT f.id, f."teacherId", f."studentId", f.matches_period AS "matchesPeriod", f.unlinked_tasks AS "unlinkedTasks",
      jsonb_build_object(${homeworkBatchKey}::text, f.batches) ||
        CASE WHEN f.matches_period THEN jsonb_build_object(${homeworkObservationKey}::text, f.ledger) ELSE '{}'::jsonb END AS live,
      f.words || ARRAY(
        SELECT k FROM jsonb_each(f.archive) a CROSS JOIN LATERAL
        jsonb_array_elements_text(CASE WHEN jsonb_typeof(a.value->'wordTraining') = 'array'
          THEN a.value->'wordTraining' ELSE '[]'::jsonb END) k
      ) AS "wordTraining"
    FROM flags f
    WHERE f.matches_period OR f.unlinked_tasks OR cardinality(f.words) > 0 OR EXISTS (
      SELECT FROM jsonb_each(f.archive) a
      WHERE jsonb_typeof(a.value->'wordTraining') = 'array' AND a.value->'wordTraining' <> '[]'::jsonb
    ) OR EXISTS (
      SELECT FROM jsonb_array_elements(f.batches) b
      WHERE b->'wordPractice'->>'issuedAt' >= ${from} AND b->'wordPractice'->>'issuedAt' < ${to}
    )
  `;
}

export function homeworkReportOverview(rows: readonly SelectionRow[], { from, to }: HomeworkPeriod) {
  return rows.reduce((counts, row) => {
    const batches = readHomeworkBatches(row.live);
    const practice = wordPracticeAssignments(batches, row.wordTraining, from, to);
    return {
      assignments: counts.assignments + batches.filter(batch => {
        const at = Date.parse(batch.issuedAt ?? "");
        return batch.taskIds.length && at >= from && at < to;
      }).length,
      undated: counts.undated + Number(row.unlinkedTasks || batches.some(batch => batch.taskIds.length &&
        !Number.isFinite(Date.parse(batch.issuedAt ?? "")))),
      wordAssignments: counts.wordAssignments + practice.dated,
      undatedWords: counts.undatedWords + practice.undated,
    };
  }, { assignments: 0, undated: 0, wordAssignments: 0, undatedWords: 0 });
}
