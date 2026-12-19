import "server-only";
import { cache } from "react";
import { db } from "../db";
import { approvedFinal } from "./final-analysis";

// The teacher can approve a review before applying the level to the student's
// roadmap. Recheck the approval against the answers, including for older tests.
export const teacherApprovals = cache(async (teacherId: string) => {
  const candidates = await db.placementAttempt.findMany({
    where: {
      teacherId, mode: "student", studentId: { not: null }, status: "submitted",
      review: { path: ["approvedFinal", "source"], string_starts_with: "" },
    },
    select: { id: true, state: true, review: true },
  });
  const approvals = new Map<string, string>();
  for (const attempt of candidates) {
    const final = approvedFinal(attempt.state, attempt.review);
    if (final) approvals.set(attempt.id, final.level);
  }
  return approvals;
});

export function teacherTestResult(attempt: { id: string; status: string; level: string | null }, approvals: Map<string, string>) {
  const level = attempt.status === "submitted" && approvals.get(attempt.id);
  return level ? { status: "reviewed", level } : { status: attempt.status, level: attempt.level };
}
