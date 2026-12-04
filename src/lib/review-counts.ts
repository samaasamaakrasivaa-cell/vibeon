import "server-only";
import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { homeworkPendingReview } from "./homework";

export type ReviewTestTab = "review" | "assigned" | "checked";
export type ReviewQuestionTab = "new" | "answered" | "ai";

export function reviewTestWhere(teacherId: string, tab: ReviewTestTab): Prisma.PlacementAttemptWhereInput {
  const status = { review: ["submitted"], assigned: ["new", "active"], checked: ["reviewed"] }[tab];
  return { teacherId, mode: "student", studentId: { not: null }, student: { status: "ACTIVE" }, status: { in: status } };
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
    db.placementAttempt.count({ where: reviewTestWhere(teacherId, "review") }),
    db.question.count({ where: reviewQuestionWhere(teacherId, "new") }),
  ]);
  return { hw: homework.length, tests, questions, total: homework.length + tests + questions };
});
