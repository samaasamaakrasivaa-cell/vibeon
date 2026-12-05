import "server-only";
import { createHash } from "node:crypto";
import { Prisma, type User } from "@prisma/client";
import { z } from "zod";
import { db } from "./db";
import { classroomHomework, homeworkTaskIds } from "./class/homework-template";
import { canReviewHomeworkTask, isAssignedHomeworkTask } from "./homework-review";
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
  z.object({ type: z.literal("return"), feedback: z.record(writingFeedback), allowMissing: z.boolean() }),
  z.object({ type: z.literal("revision"), taskId, values: valuesSchema, submit: z.boolean() }),
  z.object({ type: z.literal("ai"), taskId }),
]).and(z.object({ version: z.number().int().nonnegative(), answerKey: z.string().regex(/^[a-f0-9]{64}$/).optional() }));
type Command = z.infer<typeof writingCommand>;
type Owner = Pick<User, "id" | "role" | "name" | "lastName">;
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

export async function loadWritingHomework(client: Prisma.TransactionClient, lessonId: string, user: Owner) {
  if (user.role !== "STUDENT" && user.role !== "TEACHER") return null;
  const lesson = await client.lessonInstance.findFirst({
    where: {
      id: lessonId, status: { in: ["DONE", "PLANNED"] }, homework: { isNot: null },
      ...(user.role === "TEACHER" ? { teacherId: user.id } : { student: { userId: user.id } }),
    },
    include: { homework: true, student: { select: { id: true, name: true, lastName: true } }, template: { select: { title: true } } },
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
  const assigned = pool.filter((task) => (task.templateId === lesson.templateId || ids.includes(task.id)) && isAssignedHomeworkTask(task, homework));
  const tasks = assigned.filter((task) => writtenTask(task.type) && writingPrompts(task).length > 0);
  const hasOtherReview = assigned.some((task) => canReviewHomeworkTask(task.type) && !tasks.includes(task));
  const order = new Map((homework.taskOrder.length ? homework.taskOrder : ids).map((id, index) => [id, index]));
  tasks.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  const answerById = new Map(answers.map((answer) => [answer.taskId, answer]));
  const sources = Object.fromEntries(tasks.map((task) => [task.id, writingSourceKey(writingValues(task, answerById.get(task.id)?.payload))]));
  return { lesson, tasks, answerById, hasOtherReview, sources, answerKey: writingSourceKey(sources), work: readWritingWork(lesson.live) };
}

export function writingSourceKey(source: WritingValues) {
  return createHash("sha256").update(JSON.stringify(source)).digest("hex");
}

function feedbackFor(source: WritingValues, value?: WritingFeedback): WritingFeedback {
  if (value) return value;
  return { correct: false, fields: Object.fromEntries(Object.entries(source).map(([key, text]) => [key, { text, spans: [] }])) };
}

export function writingView(data: NonNullable<Awaited<ReturnType<typeof loadWritingHomework>>>, teacher: boolean) {
  const { lesson, tasks, answerById, hasOtherReview, work, sources, answerKey } = data;
  return {
    id: lesson.id, title: lesson.template?.title ?? null, learner: teacher ? [lesson.student?.name, lesson.student?.lastName].filter(Boolean).join(" ") : null,
    version: work.version, hasOtherReview, answerKey,
    tasks: tasks.map((task) => {
      const current = answerById.get(task.id);
      const values = writingValues(task, current?.payload);
      const saved = work.exercises[task.id];
      const legacy = current?.teacherReview as { ok?: boolean; comment?: string } | null | undefined;
      return {
        id: task.id, title: task.title, prompts: writingPrompts(task), values,
        state: saved?.state ?? (legacy?.ok === true ? "accepted" as const : undefined),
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
      const data = await loadWritingHomework(tx, lessonId, user);
      if (!data) return { status: 404 } as const;
      const { lesson, tasks, answerById, work, sources, answerKey } = data;
      if (command.version !== work.version || (command.answerKey && command.answerKey !== answerKey))
        return { status: 409 } as const;
      const teacher = user.role === "TEACHER";
      if ((command.type === "revision") === teacher) return { status: 403 } as const;
      const exercises = work.exercises;
      const answerFor = (id: string) => ({ lessonInstanceId: lesson.id, studentId: lesson.student!.id, taskId: id });
      async function writeAnswer(id: string, flags: Prisma.AnswerUncheckedUpdateInput, payload?: Prisma.InputJsonValue) {
        const key = answerFor(id);
        await tx.answer.upsert({
          where: { lessonInstanceId_taskId_studentId: key },
          update: { ...flags, ...(payload === undefined ? {} : { payload }) },
          create: {
            ...key, payload: payload ?? {}, status: flags.status as "NEEDS_REVIEW" | "REVIEWED",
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
            const legacyComment = (answerById.get(task.id)?.teacherReview as { comment?: string } | null)?.comment;
            const attempts = [...(saved.attempts ?? []), {
              values, feedback: saved.published, legacyComment, comment: saved.comment, returnedAt: saved.returnedAt ?? new Date().toISOString(),
            }];
            const payload = task.type === "essay" ? { text: command.values.text } : { val: command.values };
            await writeAnswer(task.id, { status: "NEEDS_REVIEW", teacherReview: Prisma.DbNull, shownToStudent: false, aiDraft: Prisma.DbNull }, json(payload));
            exercises[task.id] = { state: "submitted", attempts };
          }
        }
      } else {
        const supplied = command.feedback;
        if (!tasks.length || Object.keys(supplied).some((id) => !tasks.some((task) => task.id === id))) return { status: 400 } as const;
        const items = tasks.map((task) => {
          const values = writingValues(task, answerById.get(task.id)?.payload);
          const saved = exercises[task.id] ?? {};
          const previous = answerById.get(task.id)?.teacherReview as { ok?: boolean } | null;
          const draft = saved.draftSource === sources[task.id] ? saved.draft : undefined;
          const feedback = feedbackFor(values, supplied[task.id] ?? draft ?? saved.published);
          const unchanged = !supplied[task.id] && !draft &&
            (saved.state === "accepted" || (saved.state === "returned" && command.type === "return"));
          const correct = command.type === "accept" || feedback.correct ||
            (!supplied[task.id] && !draft && previous?.ok === true);
          return { task, values, saved, feedback, correct, unchanged };
        });
        if (items.some(({ values, feedback, unchanged }) => !unchanged && !sameKeys(values, feedback.fields))) return { status: 409 } as const;
        const missing = items.filter(({ correct, values, feedback, unchanged, saved }) => !unchanged && !correct && !saved.comment && !writingHasFeedback(feedback, values));
        if (command.type === "return" && missing.length && !command.allowMissing) return { status: 422, missing: missing.map(({ task }) => task.id) } as const;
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
      }
      work.version++;
      await tx.lessonInstance.update({ where: { id: lesson.id }, data: { live: json({ ...(lesson.live as object ?? {}), [writingLiveKey]: work }) } });
      return { status: 200, version: work.version } as const;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return { status: 409 } as const;
    throw error;
  }
}
