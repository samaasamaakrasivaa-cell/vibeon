import "server-only";
import type { Answer } from "@prisma/client";
import { db } from "@/lib/db";
import { carriedAnswers, isEmptyPayload } from "./carry";

type Participant = { teacherId: string | null; id: string; studentId: string | null };

export async function loadClassAnswers(
  slot: Participant[], ids: string[], templateId: string | null, before: Date,
  savedRows?: Answer[],
) {
  const rows = savedRows ?? await db.answer.findMany({ where: { lessonInstanceId: { in: ids } } });
  const allRows = [...rows];
  let carriedFrom: Date | null = null;
  if (templateId) {
    const lessonIds = slot.map(({ id }) => id);
    for (const { id, studentId, teacherId } of slot) {
      if (!studentId || !ids.includes(id)) continue;
      const base = await carriedAnswers({ lessonIds, teacherId, studentId, templateId, before });
      for (const [taskId, carried] of base) {
        const index = allRows.findIndex((a) => a.lessonInstanceId === id && a.taskId === taskId && a.studentId === studentId);
        const current = allRows[index];
        if (current && !isEmptyPayload(current.payload)) continue;
        const row = {
          ...(current ?? {
            id: `carry-${taskId}`, lessonInstanceId: id, taskId, studentId, lessonMs: 0, hwMs: 0,
            aiDraft: null, createdAt: carried.startsAt, updatedAt: carried.startsAt,
          }),
          payload: carried.payload, status: carried.status, teacherReview: carried.teacherReview, shownToStudent: carried.shownToStudent,
        } as (typeof rows)[number];
        if (current) allRows[index] = row;
        else allRows.push(row);
        if (!carriedFrom || carried.startsAt > carriedFrom) carriedFrom = carried.startsAt;
      }
    }
  }
  return { rows, allRows, carriedFrom };
}
