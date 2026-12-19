import "server-only";
import { cache } from "react";
import { Prisma } from "@prisma/client";
import { teacherApprovals, teacherTestResult } from "./placement/teacher-approvals";
import { db } from "./db";
import { homeworkPendingReview } from "./homework";
import { checkpointKind, checkpointStatus } from "./checkpoints/definition";

export type ReviewTestTab = "review" | "assigned" | "checked";
export type ReviewQuestionTab = "new" | "answered" | "ai";

const checkpointStatuses = { review: checkpointStatus.review, assigned: checkpointStatus.assigned, checked: checkpointStatus.done };

// Use the same placement filter for the badge and the paged union.
async function placementFilter(teacherId: string, tab: ReviewTestTab) {
  if (tab === "assigned") return Prisma.sql`p.status IN ('new', 'active')`;
  const ids = [...(await teacherApprovals(teacherId)).keys()];
  if (!ids.length) return Prisma.sql`p.status = ${tab === "review" ? "submitted" : "reviewed"}`;
  return tab === "review"
    ? Prisma.sql`p.status = 'submitted' AND p.id NOT IN (${Prisma.join(ids)})`
    : Prisma.sql`(p.status = 'reviewed' OR (p.status = 'submitted' AND p.id IN (${Prisma.join(ids)})))`;
}

async function placementWhere(teacherId: string, tab: ReviewTestTab, studentIds?: string[]) {
  const filter = await placementFilter(teacherId, tab);
  const search = studentIds ? Prisma.sql`AND s.id IN (${Prisma.join(studentIds)})` : Prisma.empty;
  return Prisma.sql`p."teacherId" = ${teacherId} AND p.mode = 'student' AND s.status = 'ACTIVE' AND ${filter} ${search}`;
}

export async function reviewTestCount(teacherId: string, tab: ReviewTestTab, studentIds?: string[]) {
  if (studentIds?.length === 0) return 0;
  const where = await placementWhere(teacherId, tab, studentIds);
  const search = studentIds ? { studentId: { in: studentIds } } : {};
  const [placement, checkpoints] = await Promise.all([
    db.$queryRaw<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM "PlacementAttempt" p
      JOIN "Student" s ON s.id = p."studentId" WHERE ${where}`,
    db.checkpoint.count({ where: {
      kind: checkpointKind, status: checkpointStatuses[tab], student: { teacherId }, ...search,
    } }),
  ]);
  return placement[0].count + checkpoints;
}

type ReviewTestRow = {
  kind: "placement" | "checkpoint"; id: string; assignedAt: Date; submittedAt: Date | null; status: string;
  track: string | null; level: string | null; topic: string | null; studentId: string; name: string; lastName: string | null;
};

/** Slice the combined queue in PostgreSQL so counts, search and pagination cover both test types. */
export async function reviewTestPage(teacherId: string, tab: ReviewTestTab, offset: number, limit: number, studentIds?: string[]) {
  if (studentIds?.length === 0) return [];
  const search = studentIds ? Prisma.sql`AND s.id IN (${Prisma.join(studentIds)})` : Prisma.empty;
  const where = await placementWhere(teacherId, tab, studentIds);
  const rows = await db.$queryRaw<ReviewTestRow[]>`
    SELECT 'placement' AS kind, p.id, p.status, p.track, p.level, NULL::text AS topic,
           p."createdAt" AS "assignedAt", p."submittedAt", s.id AS "studentId", s.name, s."lastName"
    FROM "PlacementAttempt" p
    JOIN "Student" s ON s.id = p."studentId"
    WHERE ${where}
    UNION ALL
    SELECT 'checkpoint', c.id, c.status, NULL, NULL, c.results->>'topic',
           c."assignedAt", c."takenAt", s.id, s.name, s."lastName"
    FROM "Checkpoint" c
    JOIN "Student" s ON s.id = c."studentId"
    WHERE s."teacherId" = ${teacherId} AND c.kind = ${checkpointKind} AND c.status = ${checkpointStatuses[tab]} ${search}
    ORDER BY "assignedAt" DESC, id DESC, kind
    LIMIT ${limit} OFFSET ${offset}`;
  if (tab !== "checked") return rows;
  const approvals = await teacherApprovals(teacherId);
  return rows.map(row => row.kind === "placement" ? { ...row, ...teacherTestResult(row, approvals) } : row);
}

export function reviewQuestionWhere(teacherId: string, tab: ReviewQuestionTab): Prisma.QuestionWhereInput {
  const filters = {
    new: { askedTeacher: true, answeredAt: null },
    answered: { answeredAt: { not: null } },
    ai: { askedTeacher: false, answeredAt: null },
  };
  return { student: { teacherId }, ...filters[tab] };
}

/** The menu and the review page use the same predicates and homework state. */
export const reviewCounts = cache(async (teacherId: string) => {
  const [homework, tests, questions] = await Promise.all([
    homeworkPendingReview(teacherId),
    reviewTestCount(teacherId, "review"),
    db.question.count({ where: reviewQuestionWhere(teacherId, "new") }),
  ]);
  return { hw: homework.length, tests, questions, total: homework.length + tests + questions };
});
