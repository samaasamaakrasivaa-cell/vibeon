import "server-only";
import { createHash } from "node:crypto";
import { Prisma, type User } from "@prisma/client";
import { z } from "zod";
import { db } from "./db";
import { classroomHomework, homeworkTaskIds } from "./class/homework-template";
import { closeHomeworkBatch, homeworkBatchKey, homeworkBatchesForTasks, readHomeworkBatches } from "./class/homework-batches";
import { canReviewHomeworkTask, homeworkTaskDone, isAssignedHomeworkTask } from "./homework-review";
import { arrowHomeworkStatus, arrowKeyMatches, isHomeworkArrow } from "./homework-arrow";
import { archiveDiscussionNote, exerciseDiscussion, priorDiscussionNote, summarizeDiscussions } from "./homework-discussion";
import {
  maxWritingText, readWritingWork, writingComplete, writingFeedback, writingHasFeedback, writingLiveKey,
  writingPrompts, writingValues, writtenTask, type WritingFeedback, type WritingValues,
} from "./homework-writing";

const taskId = z.string().min(1).max(100);
const valuesSchema = z.record(z.string().max(maxWritingText));
export const writingCommand = z.discriminatedUnion("type", [
  z.object({ type: z.literal("save"), taskId, feedback: writingFeedback }),
  z.object({ type: z.literal("comment"), taskId, comment: z.string().trim().min(1).max(1200) }),
  z.object({ type: z.literal("accept"), feedback: z.record(writingFeedback) }),
  z.object({ type: z.literal("finish") }),
  z.object({ type: z.literal("return"), feedback: z.record(writingFeedback), allowMissing: z.boolean() }),
  z.object({ type: z.literal("revision"), taskId, values: valuesSchema, submit: z.boolean() }),
  z.object({ type: z.literal("ai"), taskId }),
]).and(z.object({ version: z.number().int().nonnegative(), answerKey: z.string().regex(/^[a-f0-9]{64}$/).optional(), batchId: z.string().min(1).max(80).optional() }));
type Command = z.infer<typeof writingCommand>;
type Owner = Pick<User, "id" | "role" | "name" | "lastName">;
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

export async function loadWritingHomework(client: Prisma.TransactionClient, lessonId: string, user: Owner, selection?: {
  batchId?: string; taskId?: string; latestWriting?: boolean;
}) {
  if (user.role !== "STUDENT" && user.role !== "TEACHER") return null;
  const lesson = await client.lessonInstance.findFirst({
    where: {
      id: lessonId, status: { in: ["DONE", "PLANNED"] }, homework: { isNot: null },
      ...(user.role === "TEACHER" ? { teacherId: user.id } : { student: { userId: user.id } }),
    },
    include: { homework: true, student: { select: { id: true, name: true, lastName: true, user: { select: { id: true, lang: true } } } }, template: { select: { title: true } } },
  });
  if (!lesson?.homework || !lesson.student || !lesson.teacherId) return null;
  const homework = classroomHomework(lesson.homework, lesson.live, lesson.templateId);
  const ids = homeworkTaskIds(homework);
  const [pool, answers] = await Promise.all([
    client.task.findMany({
      where: {
        template: { unit: { course: { teacherId: lesson.teacherId } } },
        OR: [{ id: { in: ids } }, ...(lesson.templateId ? [{ templateId: lesson.templateId }] : [])],
      }, orderBy: [{ order: "asc" }, { id: "asc" }],
    }),
    client.answer.findMany({ where: { lessonInstanceId: lesson.id, studentId: lesson.student.id } }),
  ]);
  const allAssigned = pool.filter((task) => (task.templateId === lesson.templateId || ids.includes(task.id)) && isAssignedHomeworkTask(task, homework));
  const batches = homeworkBatchesForTasks(homework.batches, allAssigned.map(({ id }) => id));
  const writtenIds = new Set(allAssigned.filter((task) => writtenTask(task.type) && writingPrompts(task).length > 0).map(({ id }) => id));
  const batch = selection?.batchId ? batches.find(({ id }) => id === selection.batchId)
    : selection?.taskId ? batches.find(({ taskIds }) => taskIds.includes(selection.taskId!))
    : selection?.latestWriting ? batches.find(({ taskIds }) => taskIds.some((id) => writtenIds.has(id))) : undefined;
  if ((selection?.batchId || selection?.taskId) && !batch) return null;
  const assigned = batch ? allAssigned.filter(({ id }) => batch.taskIds.includes(id)) : allAssigned;
  const tasks = assigned.filter((task) => writtenTask(task.type) && writingPrompts(task).length > 0);
  const hasOtherReview = assigned.some((task) => canReviewHomeworkTask(task.type) && !tasks.includes(task));
  const order = new Map((homework.taskOrder.length ? homework.taskOrder : ids).map((id, index) => [id, index]));
  tasks.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  const answerById = new Map(answers.map((answer) => [answer.taskId, answer]));
  const sources = Object.fromEntries(tasks.map((task) => [task.id, writingSourceKey(writingValues(task, answerById.get(task.id)?.payload))]));
  return { lesson, assigned, tasks, answerById, hasOtherReview, sources, answerKey: writingSourceKey(sources),
    work: readWritingWork(lesson.live), batch, batches };
}

export function writingSourceKey(source: WritingValues) {
  return createHash("sha256").update(JSON.stringify(source)).digest("hex");
}

function feedbackFor(source: WritingValues, value?: WritingFeedback): WritingFeedback {
  if (value) return value;
  return { correct: false, fields: Object.fromEntries(Object.entries(source).map(([key, text]) => [key, { text, spans: [] }])) };
}

export function writingView(data: NonNullable<Awaited<ReturnType<typeof loadWritingHomework>>>, teacher: boolean) {
  const { lesson, tasks, answerById, hasOtherReview, work, sources, answerKey, batch } = data;
  return {
    id: lesson.id, title: lesson.template?.title ?? null, learner: teacher ? [lesson.student?.name, lesson.student?.lastName].filter(Boolean).join(" ") : null,
    version: work.version, hasOtherReview, answerKey, batchId: batch?.id,
    discussion: summarizeDiscussions(work.discussions, teacher ? "teacher" : "student", new Set(tasks.map(({ id }) => id))),
    tasks: tasks.map((task) => {
      const current = answerById.get(task.id);
      const values = writingValues(task, current?.payload);
      const saved = work.exercises[task.id];
      const legacy = current?.teacherReview as { ok?: boolean; comment?: string } | null | undefined;
      return {
        id: task.id, title: task.title, prompts: writingPrompts(task), values,
        state: saved?.state ?? (legacy?.ok === true ? "accepted" as const : undefined),
        acceptedRows: work.acceptedRows?.[task.id], keyMatches: arrowKeyMatches(task, values),
        draft: teacher && saved?.draftSource === sources[task.id] ? saved?.draft : undefined, published: saved?.published,
        attempts: saved?.attempts ?? [], revision: teacher ? undefined : saved?.revision,
        legacyComment: legacy?.comment ?? null, comment: saved?.comment,
      };
    }),
  };
}
export type WritingView = ReturnType<typeof writingView>;

function sameKeys(expected: WritingValues, value: Record<string, unknown>) {
  return Object.keys(expected).length === Object.keys(value).length && Object.keys(expected).every((key) => Object.hasOwn(value, key));
}

export async function changeWritingHomework(lessonId: string, user: Owner, command: Exclude<Command, { type: "ai" }>) {
  try {
    return await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lessonId} FOR UPDATE`;
      const data = await loadWritingHomework(tx, lessonId, user, { batchId: command.batchId });
      if (!data) return { status: 404 } as const;
      const { lesson, assigned, tasks, answerById, work, sources, answerKey } = data;
      if (command.version !== work.version || (command.answerKey && command.answerKey !== answerKey))
        return { status: 409 } as const;
      const teacher = user.role === "TEACHER";
      if ((command.type === "revision") === teacher) return { status: 403 } as const;
      if (!data.batch && data.batches.length > 1 && (command.type === "accept" || command.type === "return" || command.type === "finish"))
        return { status: 409 } as const;
      const exercises = work.exercises;
      let batches = readHomeworkBatches(lesson.live);
      const answerable = assigned.filter((task) => homeworkTaskDone(task, answerById.get(task.id)?.payload) !== null);
      const complete = answerable.length > 0 && answerable.every((task) => homeworkTaskDone(task, answerById.get(task.id)?.payload) === true);
      const requiresRevision = (id: string) => exercises[id]?.state === "returned" ||
        (answerById.get(id)?.teacherReview as { ok?: boolean } | null)?.ok === false;
      if (command.type === "finish" && (!complete || answerable.some(({ id }) => requiresRevision(id)))) return { status: 422 } as const;
      const answerFor = (id: string) => ({ lessonInstanceId: lesson.id, studentId: lesson.student!.id, taskId: id });
      async function writeAnswer(id: string, flags: Prisma.AnswerUncheckedUpdateInput, payload?: Prisma.InputJsonValue) {
        const key = answerFor(id);
        await tx.answer.upsert({
          where: { lessonInstanceId_taskId_studentId: key },
          update: { ...flags, ...(payload === undefined ? {} : { payload }) },
          create: {
            ...key, payload: payload ?? {}, status: flags.status as "NEEDS_REVIEW" | "REVIEWED" | "AUTO_CHECKED",
            teacherReview: flags.teacherReview as Prisma.InputJsonValue | typeof Prisma.DbNull, shownToStudent: !!flags.shownToStudent,
          },
        });
      }
      if (command.type === "save" || command.type === "revision" || command.type === "comment") {
        const task = tasks.find(({ id }) => id === command.taskId);
        if (!task) return { status: 404 } as const;
        const values = writingValues(task, answerById.get(task.id)?.payload);
        const saved = exercises[task.id] ?? {};
        if (command.type === "comment") {
          exercises[task.id] = { ...saved, comment: command.comment };
        } else if (command.type === "save") {
          if (!sameKeys(values, command.feedback.fields)) return { status: 400 } as const;
          exercises[task.id] = { ...saved, draft: command.feedback, draftSource: sources[task.id] };
        } else {
          if (saved.state !== "returned" || !saved.published) return { status: 409 } as const;
          if (!sameKeys(values, command.values)) return { status: 400 } as const;
          if (!command.submit) {
            exercises[task.id] = { ...saved, revision: command.values };
          } else {
            if (!writingComplete(command.values)) return { status: 422 } as const;
            const oldAnswer = answerById.get(task.id);
            const legacyComment = (oldAnswer?.teacherReview as { comment?: string } | null)?.comment;
            const discussions = work.discussions ??= {};
            for (const { key } of writingPrompts(task)) archiveDiscussionNote(discussions, task.id, key, priorDiscussionNote(oldAnswer?.payload, key));
            archiveDiscussionNote(discussions, task.id, exerciseDiscussion, saved.comment);
            const attempts = [...(saved.attempts ?? []), {
              values, feedback: saved.published, legacyComment, comment: saved.comment, returnedAt: saved.returnedAt ?? new Date().toISOString(),
            }];
            const payload = task.type === "essay" ? { text: command.values.text } : { val: command.values };
            const auto = isHomeworkArrow(task.type) && arrowHomeworkStatus(task, payload) === "AUTO_CHECKED";
            if (work.acceptedRows) delete work.acceptedRows[task.id];
            await writeAnswer(task.id, { status: auto ? "AUTO_CHECKED" : "NEEDS_REVIEW", teacherReview: Prisma.DbNull, shownToStudent: false, aiDraft: Prisma.DbNull }, json(payload));
            exercises[task.id] = { state: auto ? "accepted" : "submitted", attempts };
          }
        }
      } else {
        const supplied = command.type === "finish" ? {} : command.feedback;
        if ((command.type !== "finish" && !tasks.length) || Object.keys(supplied).some((id) => !tasks.some((task) => task.id === id))) return { status: 400 } as const;
        const items = tasks.map((task) => {
          const values = writingValues(task, answerById.get(task.id)?.payload);
          const saved = exercises[task.id] ?? {};
          const previous = answerById.get(task.id)?.teacherReview as { ok?: boolean } | null;
          const draft = saved.draftSource === sources[task.id] ? saved.draft : undefined;
          const feedback = feedbackFor(values, supplied[task.id] ?? draft ?? saved.published);
          const unchanged = !supplied[task.id] && !draft &&
            (saved.state === "accepted" || (saved.state === "returned" && command.type === "return"));
          const correct = command.type !== "return" || feedback.correct ||
            (!supplied[task.id] && !draft && previous?.ok === true);
          return { task, values, saved, feedback, correct, unchanged };
        });
        if (items.some(({ values, feedback, unchanged }) => !unchanged && !sameKeys(values, feedback.fields))) return { status: 409 } as const;
        const missing = items.filter(({ correct, values, feedback, unchanged, saved }) => !unchanged && !correct && !saved.comment && !writingHasFeedback(feedback, values));
        const withoutComment = missing.filter(({ task }) => !Object.values(work.discussions?.[task.id] ?? {}).some((thread) =>
          thread.messages.some(({ author }) => author === "teacher")));
        if (command.type === "return" && withoutComment.length && !command.allowMissing)
          return { status: 422, missing: withoutComment.map(({ task }) => task.id) } as const;
        const now = new Date().toISOString();
        for (const { task, saved, feedback, correct, unchanged } of items) {
          if (unchanged) continue;
          exercises[task.id] = { state: correct ? "accepted" : "returned", published: { ...feedback, correct },
            attempts: saved.attempts, comment: saved.comment, revision: !correct ? saved.revision : undefined, returnedAt: correct ? undefined : now };
          await writeAnswer(task.id, {
            status: "REVIEWED", shownToStudent: true, aiDraft: Prisma.DbNull,
            teacherReview: json({ ...(answerById.get(task.id)?.teacherReview as object ?? {}), ok: correct, at: now }),
          });
        }

        if (command.type === "finish") {
          const pending = answerable.flatMap(({ id }) => {
            const answer = answerById.get(id);
            return answer?.status === "NEEDS_REVIEW" && !tasks.some((task) => task.id === id) ? [answer.id] : [];
          });
          if (pending.length) await tx.answer.updateMany({
            where: { id: { in: pending }, status: "NEEDS_REVIEW" },
            data: { status: "REVIEWED", shownToStudent: true },
          });
        }

        const remaining = answerable.some(({ id }) => !tasks.some((task) => task.id === id) &&
          (requiresRevision(id) || answerById.get(id)?.status === "NEEDS_REVIEW"));
        if (complete && (command.type === "finish" || (command.type === "accept" && !remaining))) {
          const batch = data.batch ?? data.batches[0];
          if (batch) batches = closeHomeworkBatch(batches, batch);
          await notifyHomeworkReviewed(tx, data, answerable);
        }
      }
      work.version++;
      await tx.lessonInstance.update({
        where: { id: lesson.id },
        data: { live: json({ ...(lesson.live as object ?? {}), [writingLiveKey]: work, [homeworkBatchKey]: batches }) },
      });
      return { status: 200, version: work.version } as const;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return { status: 409 } as const;
    throw error;
  }
}

async function notifyHomeworkReviewed(
  tx: Prisma.TransactionClient,
  { lesson, answerById, work }: NonNullable<Awaited<ReturnType<typeof loadWritingHomework>>>,
  tasks: { id: string; type: string; content: string }[],
) {
  const student = lesson.student?.user;
  if (!student) return;
  const hasComments = tasks.some((task) => {
    const answer = answerById.get(task.id);
    const payload = answer?.payload as { gnotes?: Record<string, string>; corrSent?: Record<string, string> } | null;
    const review = answer?.teacherReview as { comment?: string; ai?: unknown; ai2?: unknown } | null;
    const exercise = work.exercises[task.id];
    return !!(exercise?.comment?.trim() || exercise?.published?.note?.trim() || review?.comment?.trim() || review?.ai || review?.ai2 ||
      Object.values(payload?.gnotes ?? {}).some(Boolean) || Object.values(payload?.corrSent ?? {}).some(Boolean) ||
      writingHasFeedback(exercise?.published, writingValues(task, answer?.payload)) ||
      Object.values(exercise?.published?.fields ?? {}).some(({ spans }) => spans.length) ||
      Object.values(work.discussions?.[task.id] ?? {}).some(({ messages }) => messages.some(({ author }) => author === "teacher")));
  });
  const snapshots = tasks.map(({ id }) => {
    const payload = (answerById.get(id)?.payload ?? {}) as Prisma.JsonObject;
    return [id, work.exercises[id]?.attempts?.length ?? 0, Object.fromEntries(Object.entries(payload).filter(([key]) =>
      !["gnotes", "corr", "corrSent", "hist", "tries", "checked", "worked"].includes(key)))];
  }).sort(([a], [b]) => String(a).localeCompare(String(b)));
  const fingerprint = createHash("sha256").update(JSON.stringify(snapshots)).digest("hex");
  const dedupe = `homework-reviewed:${lesson.id}:${fingerprint}`;
  const title = student.lang === "EN"
    ? `Your teacher reviewed your homework.${hasComments ? " Take a look at the feedback." : ""}`
    : `Преподаватель проверил твою домашнюю работу.${hasComments ? " Посмотри комментарии." : ""}`;
  await tx.notification.upsert({
    where: { dedupe },
    create: { userId: student.id, kind: "feedback", title, action: "open", link: `/class/${lesson.id}?tab=homework`, dedupe },
    update: { title },
  });
}
