import "server-only";
import { db } from "@/lib/db";
import { isEmptyPayload } from "./carry";
import { classroomHomework, homeworkTaskIds } from "./homework-template";
import type { classAccess } from "@/lib/live/access";
import { loadClassAnswers } from "./load-answers";
import type { AnswerMap } from "./lesson-answers";

export async function loadTeacherAnswers(access: NonNullable<Awaited<ReturnType<typeof classAccess>>>) {
  if (access.role !== "teacher") return null;
  const { slot, host } = access;
  const templateId = host.templateId;
  const ids = slot.map(({ id }) => id);
  const [members, rows] = await db.$transaction([
    db.lessonInstance.findMany({ where: { id: { in: ids } },
      select: { id: true, studentId: true, templateId: true, live: true, homework: true } }),
    db.answer.findMany({ where: { lessonInstanceId: { in: ids } } }),
  ], { isolationLevel: "RepeatableRead" });
  const { allRows } = await loadClassAnswers(slot, ids, templateId, host.startsAt, rows);
  const answers: Record<string, AnswerMap> = {};
  for (const { id, studentId, homework, live, templateId: memberTemplate } of members) {
    if (!studentId) continue;
    // Match ClassPage: a continued lesson may display carried answers, but a
    // newly assigned homework exercise must show only its own saved response.
    const assigned = new Set(homeworkTaskIds(classroomHomework(homework, live, memberTemplate)));
    const actual = new Map(rows.filter(answer => answer.lessonInstanceId === id && answer.studentId === studentId)
      .map(answer => [answer.taskId, answer]));
    answers[studentId] = Object.fromEntries(allRows
      .filter(answer => answer.lessonInstanceId === id && answer.studentId === studentId)
      .map(answer => assigned.has(answer.taskId) ? actual.get(answer.taskId) : answer)
      .flatMap(answer => answer && !isEmptyPayload(answer.payload)
        ? [[answer.taskId, answer.payload as Record<string, unknown>]] : []));
  }
  return answers;
}
