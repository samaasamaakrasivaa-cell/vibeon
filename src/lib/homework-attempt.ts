import "server-only";
import { Prisma, type User } from "@prisma/client";
import { db } from "./db";
import { homeworkBatchKey, readHomeworkBatches, recordHomeworkIssue } from "./class/homework-batches";
import { homeworkTaskDone, isHomeworkDraft, submissionRequired } from "./homework-review";
import { currentWritingPublication, loadWritingHomework, savedHomeworkDone } from "./homework-writing-server";
import { currentSpeaking4Publication } from "./speaking4-review-server";
import { writingLiveKey } from "./homework-writing";
import { isDeepStrictEqual } from "node:util";

type Action = { type: "hwSubmit" | "hwAgain" | "hwBookmark"; taskId: string; generation: number; on?: boolean; value?: unknown };
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/** The caller uses the authenticated participant's lesson, never a client-supplied lesson in a group. */
export async function homeworkAttempt(lessonId: string, user: User, action: Action) {
  if (user.role !== (action.type === "hwAgain" ? "TEACHER" : "STUDENT")) return false;
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lessonId} FOR UPDATE`;
    const data = await loadWritingHomework(tx, lessonId, user, { taskId: action.taskId });
    const task = data?.assigned.find(({ id }) => id === action.taskId);
    if (!data || !task) return false;
    const { lesson, work, answerById } = data;
    const id = task.id;
    const generation = work.history?.[id]?.length ?? 0;
    if (action.generation !== generation) return false;
    const live: Record<string, unknown> = { ...(lesson.live as Prisma.JsonObject ?? {}) };
    const answer = answerById.get(id);
    if (action.type === "hwBookmark") {
      if (typeof action.on !== "boolean") return false;
      const bookmarks = new Set(work.bookmarks);
      if (action.on) bookmarks.add(id);
      else bookmarks.delete(id);
      work.bookmarks = [...bookmarks];
    } else if (action.type === "hwSubmit") {
      if (!answer || !submissionRequired(task.type) || !isHomeworkDraft(answer.payload) || answer.status !== "DRAFT") return false;
      const { hwDraft: _, ...payload } = answer.payload as Prisma.JsonObject;
      const value = task.type === "essay" ? payload.text : task.type === "open" ? payload.val : payload.recording;
      if (!isDeepStrictEqual(value, action.value) || homeworkTaskDone(task, payload) !== true) return false;
      await tx.answer.update({ where: { id: answer.id }, data: { payload, status: "NEEDS_REVIEW" } });
      work.version++;
    } else {
      const exercise = work.exercises[id];
      if (!answer || exercise?.revision || exercise?.state === "returned" ||
          savedHomeworkDone(data, task) !== true ||
          (answer.teacherReview as { ok?: boolean } | null)?.ok === false ||
          !isDeepStrictEqual(answer.payload, action.value)) return false;
      const now = new Date();
      const at = now.toISOString();
      const history = (work.history ??= {})[id] ??= [];
      // Keep the entire private snapshot. Only the public projection is sent to the classroom.
      history.push({ at, answer, exercise, acceptedRows: work.acceptedRows?.[id],
        exam: work.ege38ByTask?.[id], speech: work.speaking4ByTask?.[id],
        publication: currentWritingPublication(work, task, answer),
        speaking4: currentSpeaking4Publication(work, task, answer) });
      delete work.exercises[id];
      delete work.ege38ByTask?.[id];
      delete work.speaking4ByTask?.[id];
      delete work.acceptedRows?.[id];
      for (const thread of Object.values(work.discussions?.[id] ?? {})) thread.attemptStart = thread.messages.length;
      const earlier = readHomeworkBatches(live).map((batch) => ({
        ...batch, taskIds: batch.taskIds.filter((key) => key !== id),
      })).filter((batch) => batch.taskIds.length);
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: user.timezone }).format(now);
      live[homeworkBatchKey] = json(recordHomeworkIssue(earlier, data.batches.flatMap((b) => b.taskIds).filter((key) => key !== id), [id], now, day, true));
      await tx.answer.update({ where: { id: answer.id }, data: {
        status: "DRAFT", payload: {}, attempts: { increment: 1 }, teacherReview: Prisma.DbNull,
        aiDraft: Prisma.DbNull, shownToStudent: false, hwMs: 0,
      } });
      const student = lesson.student?.user;
      if (student) await tx.notification.create({ data: {
        userId: student.id, kind: "homework", action: "open", link: `/class/${lessonId}?tab=homework&err=0#task-${id}`,
        title: student.lang === "EN" ? "Your teacher assigned another attempt." : "Преподаватель задал упражнение заново. Предыдущий ответ сохранён.",
      } });
      work.version++;
    }
    await tx.lessonInstance.update({ where: { id: lessonId }, data: { live: json({ ...live, [writingLiveKey]: work }) } });
    return true;
  });
}
