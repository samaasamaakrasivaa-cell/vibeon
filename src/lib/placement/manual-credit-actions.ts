"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { requireUser } from "../auth/session";
import { db } from "../db";
import { manualCreditScore } from "./manual-credit";
import { writeManualCredit } from "./manual-credit-write";
import { stateOf } from "./run";

export async function setManualCredit(attemptId: string, itemId: string, source: string, previousEventId: string | null, credited: boolean) {
  if (typeof credited !== "boolean" || typeof source !== "string" || !/^[a-f0-9]{64}$/.test(source)) return { ok: false };
  const teacher = await requireUser("TEACHER");
  const attempt = await db.placementAttempt.findFirst({ where: { id: attemptId, teacherId: teacher.id } });
  if (!attempt) return { ok: false };
  const review = (attempt.review ?? {}) as Record<string, unknown>;
  const { decision } = manualCreditScore({ ...attempt, state: stateOf(attempt.state), review }, itemId);
  const id = randomUUID();
  const result = await writeManualCredit(attemptId, { id: teacher.id, role: "TEACHER" }, {
    id,
    action: credited ? "confirm" : "revoke",
    previousEventId,
    proposal: { id: credited ? id : decision?.proposalId ?? "", itemId, source, attemptId },
    reason: credited ? "Преподаватель принял ответ" : "Преподаватель отозвал зачёт",
  });
  if (result === "saved") {
    revalidatePath(`/teacher/placement/${attemptId}`);
    revalidatePath(`/teacher/placement/${attemptId}/report`);
  }
  return { ok: result === "saved" };
}
