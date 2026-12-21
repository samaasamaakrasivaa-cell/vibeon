import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { isDemoEmail } from "../auth/cabinet";
import { isoDay } from "../time";

type Reader = Pick<Prisma.TransactionClient, "$queryRaw">;
type Scope = { lessonId: string; studentId?: string; userId?: string };
type Pair = { teacherId: string; studentId: string; email: string; birthday: Date | null; timezone: string };

// The same server-only selector as HOMEWORK_CHEERS. No client-supplied digest,
// session switch or teacher-wide permission. Keep the existing global mode separate.
export async function studyHistoryAllowed(tx: Reader, { lessonId, studentId, userId }: Scope) {
  const mode = process.env.HOMEWORK_P3_STUDY_HISTORY;
  const cheers = process.env.HOMEWORK_CHEERS;
  if (mode === "on") return !cheers?.startsWith("pair:");
  if (!mode || !/^pair:[0-9a-f]{64}$/.test(mode) || (cheers && cheers !== "off" && cheers !== mode)) return false;

  // Resolve the individual issue even in a group. Do not fetch a birthday or
  // lock an unrelated account. The selected pair is rechecked under row locks.
  const [issue] = await tx.$queryRaw<Pick<Pair, "teacherId" | "studentId">[]>`
    SELECT "teacherId", "studentId" FROM "LessonInstance" WHERE id = ${lessonId}`;
  if (!issue?.teacherId || !issue.studentId || (studentId !== undefined && studentId !== issue.studentId)) return false;
  const digest = createHash("sha256").update(issue.teacherId + ":" + issue.studentId).digest("hex");
  if (mode !== "pair:" + digest) return false;

  // Saving an answer may already hold a lesson lock. Skip a busy link rather
  // than wait for a planner holding the student account in the opposite order.
  const [pair] = await tx.$queryRaw<Pick<Pair, "email" | "birthday" | "timezone">[]>`
    SELECT u.email, s.birthday, s.timezone FROM "Student" s
    JOIN "User" u ON u.id = s."userId" AND u.role = 'STUDENT'
    JOIN "User" t ON t.id = s."teacherId" AND t.role = 'TEACHER'
    JOIN "LessonInstance" l ON l."teacherId" = t.id AND l."studentId" = s.id
    WHERE l.id = ${lessonId} AND s.id = ${issue.studentId} AND t.id = ${issue.teacherId}
      AND s.status = 'ACTIVE' AND u."linkedUserId" = t.id AND t."linkedUserId" = u.id
      AND (${userId ?? null}::text IS NULL OR u.id = ${userId ?? null})
      AND u."telegramChatId" IS NULL AND t."telegramChatId" IS NULL
    FOR NO KEY UPDATE OF u SKIP LOCKED FOR SHARE OF t, s, l SKIP LOCKED`;
  if (!pair || !isDemoEmail(pair.email) || !pair.birthday || !(pair.birthday.getUTCFullYear() > 1900)) return false;
  try {
    const today = isoDay(new Date(), pair.timezone);
    return pair.birthday.toISOString().slice(0, 10) <= String(Number(today.slice(0, 4)) - 18) + today.slice(4);
  } catch {
    return false;
  }
}
