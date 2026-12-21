import "server-only";
import type { User } from "@prisma/client";
import { db } from "../db";
import { publish } from "../live/bus";
import { validPracticeMode } from "../study/practice-frequency";

export async function savePracticeFrequency(teacher: Pick<User, "id" | "role">, studentId: string, mode: unknown) {
  if (teacher.role !== "TEACHER" || !validPracticeMode(mode) || process.env.SESSION_PRACTICE === "off") return false;
  const setting = JSON.stringify({ teacherId:teacher.id, studentId, mode });
  const [updated] = await db.$queryRaw<{ id:string }[]>`
    UPDATE "User" u SET notify = jsonb_set(u.notify, '{practiceFrequencyV1}', ${setting}::jsonb)
    FROM "Student" s JOIN "TeacherProfile" t ON t."userId"=s."teacherId" AND t."blockedAt" IS NULL
    WHERE s.id = ${studentId} AND s."teacherId" = ${teacher.id} AND s.status = 'ACTIVE'
      AND u.id = s."userId" AND u.role = 'STUDENT' RETURNING u.id`;
  if (!updated) return false;
  publish("practice:" + updated.id, "meeting", {});
  return true;
}
