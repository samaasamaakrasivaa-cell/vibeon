"use server";

import { getSessionUser } from "@/lib/auth/session";
import { classAccess } from "@/lib/live/access";
import { loadClassAnswers } from "./load-answers";
import type { AnswerMap } from "./lesson-answers";

export async function loadTeacherAnswers(lessonId: string, templateId: string | null) {
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return null;
  const access = await classAccess(lessonId, user);
  if (access?.role !== "teacher" || access.host.templateId !== templateId) return null;

  const { slot, host } = access;
  const { allRows } = await loadClassAnswers(slot, slot.map(({ id }) => id), templateId, host.startsAt);
  const answers: Record<string, AnswerMap> = {};
  for (const { id, studentId } of slot) {
    if (!studentId) continue;
    answers[studentId] = Object.fromEntries(allRows
      .filter((answer) => answer.lessonInstanceId === id && answer.studentId === studentId)
      .map((answer) => [answer.taskId, (answer.payload ?? {}) as Record<string, unknown>]));
  }
  return answers;
}
