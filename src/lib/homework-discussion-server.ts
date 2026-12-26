import { recordHomeworkActions } from "./homework-evidence";
import "server-only";
import type { Prisma, User } from "@prisma/client";
import { z } from "zod";
import { db } from "./db";
import { currentCorrection, reviewedArrowStatus, isHomeworkArrow } from "./homework-arrow";
import { loadWritingHomework } from "./homework-writing-server";
import { writingLiveKey } from "./homework-writing";
import {
  archiveDiscussionNote, discussionUnread, homeworkDiscussionRow, priorDiscussionNote, type DiscussionThread,
} from "./homework-discussion";

const selection = z.object({ taskId: z.string().min(1).max(100), row: z.string().min(1).max(50) });
const rowAnswer = selection.extend({ answer: z.string().min(1) });
export const discussionSelection = selection;
export const discussionCommand = z.discriminatedUnion("type", [
  selection.extend({ type: z.literal("send"), id: z.string().uuid(), text: z.string().trim(), correction: z.string().trim().optional(), answer: z.string().optional() }),
  rowAnswer.extend({ type: z.literal("accept") }),
  rowAnswer.extend({ type: z.literal("undo-accept") }),
  selection.extend({ type: z.literal("read"), id: z.string().uuid() }),
]);

type Selection = z.infer<typeof discussionSelection>;
type Command = z.infer<typeof discussionCommand>;
type Owner = Pick<User, "id" | "role" | "name" | "lastName">;

async function discussionFor(client: Prisma.TransactionClient, lessonId: string, user: Owner, { taskId, row }: Selection) {
  const data = await loadWritingHomework(client, lessonId, user);
  const task = data?.assigned.find(({ id }) => id === taskId);
  if (!data || !task || !homeworkDiscussionRow(task, row)) return null;
  const { work, answerById } = data;
  const role = user.role === "TEACHER" ? "teacher" as const : "student" as const;
  function thread(): DiscussionThread {
    const discussions = work.discussions ??= {};
    archiveDiscussionNote(discussions, taskId, row,
      priorDiscussionNote(answerById.get(taskId)?.payload, row, work.exercises[taskId]?.comment));
    const rows = discussions[taskId] ??= {};
    return rows[row] ??= { messages: [] };
  }
  return { data, task, thread, role };
}

export async function readHomeworkDiscussion(lessonId: string, user: Owner, target: Selection) {
  const result = await discussionFor(db, lessonId, user, target);
  if (!result) return null;
  const { role } = result;
  const thread = result.thread();
  return { messages: thread.messages, unread: discussionUnread(thread, role).length };
}

export async function changeHomeworkDiscussion(lessonId: string, user: Owner, command: Command) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lessonId} FOR UPDATE`;
    const result = await discussionFor(tx, lessonId, user, command);
    if (!result) return { status: 404 } as const;
    const { data: { lesson, work, answerById }, task, role } = result;
    const answer = answerById.get(task.id);
    const values = (answer?.payload as { val?: Record<string, string> } | null)?.val;
    const state = work.exercises[task.id]?.state;
    let reviewed = false;
    const refreshGrade = async () => {
      if (!answer || answer.teacherReview || state === "accepted" || state === "returned" || answer.status === "DRAFT") return;
      const status = reviewedArrowStatus(task, answer.payload, work);
      reviewed = status === "REVIEWED" && answer.status !== status;
      if (status && status !== answer.status) await tx.answer.update({ where: { id: answer.id }, data: { status } });
    };
    if (command.type === "accept" || command.type === "undo-accept") {
      if (role !== "teacher") return { status: 403 } as const;
      if (!answer || !isHomeworkArrow(task.type) || command.row === "exercise" || values?.[command.row] !== command.answer ||
        (command.type === "accept" && state === "returned")) return { status: 409 } as const;
      if (command.type === "undo-accept") {
        const accepted = work.acceptedRows?.[task.id];
        if (accepted?.[command.row] !== command.answer) return { status: 409 } as const;
        // Publishing the exercise must not silently reinstate a withdrawn mark.
        if (state === "returned" || currentCorrection(work.discussions?.[task.id]?.[command.row])) delete accepted[command.row];
        else accepted[command.row] = null;
      } else {
        const rows = work.acceptedRows ??= {};
        (rows[task.id] ??= {})[command.row] = command.answer;
      }
      await refreshGrade();
      const acceptedThread = command.type === "accept" ? result.thread() : undefined;
      await tx.lessonInstance.update({
        where: { id: lesson.id },
        data: { live: JSON.parse(JSON.stringify({ ...(lesson.live as object ?? {}), [writingLiveKey]: work })) as Prisma.InputJsonValue },
      });
      if (reviewed) await recordHomeworkActions(tx, lesson.id, [{ exerciseId: task.id, action: "accepted" }]);
      const thread = acceptedThread ?? result.thread();
      return { status: 200, messages: thread.messages, unread: discussionUnread(thread, role).length, sent: true, graded: true } as const;
    }
    const thread = result.thread();
    let sent = false;
    let graded = false;
    const index = thread.messages.findIndex(({ id }) => id === command.id);
    if (command.type === "send") {
      if (!command.text && !command.correction) return { status: 400 } as const;
      if (command.correction && role !== "teacher") return { status: 403 } as const;
      if (index >= 0) {
        const previous = thread.messages[index];
        if (previous.author !== role || previous.text !== command.text || previous.correction !== command.correction) return { status: 409 } as const;
      } else {
        if (role === "student" && !thread.messages.some(({ author }) => author === "teacher")) return { status: 403 } as const;
        if (command.correction && isHomeworkArrow(task.type) && command.row !== "exercise") {
          const value = values?.[command.row];
          if (typeof value !== "string" || !value.trim() || state === "returned" ||
              (command.answer !== undefined && value !== command.answer)) return { status: 409 } as const;
          // A new correction supersedes the mark in the same locked write.
          delete work.acceptedRows?.[task.id]?.[command.row];
          graded = true;
        }
        thread.messages.push({ id: command.id, author: role, text: command.text, correction: command.correction, at: new Date().toISOString() });
        if (graded) await refreshGrade();
        sent = true;
      }
    } else {
      if (index < 0) return { status: 404 } as const;
      thread.seen ??= {};
      thread.seen[role] = Math.max(thread.seen[role] ?? 0, index + 1);
    }
    await tx.lessonInstance.update({
      where: { id: lesson.id },
      data: { live: JSON.parse(JSON.stringify({ ...(lesson.live as object ?? {}), [writingLiveKey]: work })) as Prisma.InputJsonValue },
    });
    if (reviewed) await recordHomeworkActions(tx, lesson.id, [{ exerciseId: task.id, action: "accepted" }]);
    return { status: 200, messages: thread.messages, unread: discussionUnread(thread, role).length, sent, graded } as const;
  });
}
