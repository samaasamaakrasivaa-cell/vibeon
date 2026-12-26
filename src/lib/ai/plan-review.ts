"use server";

import { requireUser } from "../auth/session";
import { db } from "../db";
import { classTaskCanBeUsed } from "../class/apply-homework-template";
import { materialAnswerOn, materialContext } from "../tasks/image-answer";
import { rateLimit } from "../rate-limit";
import { suggestWritingEdits } from "../homework-writing-ai";

// Read only the saved plan. Speech drafts, grades and dialogue state stay independent.
export async function reviewPlan(lessonId: string, taskId: string, source: string) {
  const user = await requireUser("TEACHER");
  if (!(await rateLimit("hw-writing-ai:" + user.id, 12, 60))) return null;
  const lesson = await db.lessonInstance.findFirst({
    where: { id: lessonId, teacherId: user.id },
    include: { student: true },
  });
  if (!lesson?.student) return null;
  const task = await db.task.findUnique({ where: { id: taskId } });
  if (!task || task.type !== "speak" || !materialAnswerOn(task) || !(await classTaskCanBeUsed(task, lessonId, true)))
    return null;
  const answer = await db.answer.findUnique({
    where: {
      lessonInstanceId_taskId_studentId: {
        lessonInstanceId: lessonId,
        taskId,
        studentId: lesson.student.id,
      },
    },
  });
  const text = (answer?.payload as { val?: Record<string, string> } | null)?.val?.["0"];
  if (typeof text !== "string" || !text.trim() || text !== source) return null;
  const result = await suggestWritingEdits(
    { "0": text },
    user.id,
    [user.name, user.lastName, lesson.student.name, lesson.student.lastName],
    user.lang === "EN" ? "en" : "ru",
    true,
    false,
    materialContext(task),
  );
  return result.suggestions["0"] ?? [];
}
