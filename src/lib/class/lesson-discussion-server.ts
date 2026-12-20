import "server-only";
import { randomUUID } from "node:crypto";
import { Prisma, type User } from "@prisma/client";
import { z } from "zod";
import { db } from "../db";
import { archiveDiscussionNote, priorDiscussionNote } from "../homework-discussion";
import { markActivity, milestonesKey } from "../homework-milestones";
import { isAssignedHomeworkTask } from "../homework-review";
import { readWritingWork, writingLiveKey } from "../homework-writing";
import { homeworkBatchesForTasks, readHomeworkBatches } from "./homework-batches";
import { classroomHomework, homeworkTaskIds } from "./homework-template";
import { lessonLinks, sameLessonScope, type LessonContext, type LessonTopic, type SavedTopic, type TopicWork } from "./lesson-discussion";
import { discussionContext } from "./lesson-discussion-context";

const taskId = z.string().regex(/^[\w-]{1,100}$/);
const generation = z.number().int().nonnegative();
const id = z.string().uuid();
const phrase = z.string().trim().max(240).transform(s => s.replace(/\s+/gu, " ")).refine(s => !s.includes("\0"));
export const topicCommand = z.discriminatedUnion("type", [
  z.object({ type: z.literal("help"), id, taskId, generation, text: phrase.optional(), item: z.number().int().positive().optional() }).strict(),
  z.object({ type: z.literal("goal"), id, taskIds: z.array(taskId).min(1).max(100),
    generations: z.record(taskId, generation), goalVersions: z.record(taskId, generation), text: phrase.refine(s => !!s) }).strict(),
  z.object({ type: z.literal("resolve"), id }).strict(),
]);
type Command = z.infer<typeof topicCommand>;
type Owner = Pick<User, "id" | "role">;
const selectSource = {
  id: true, teacherId: true, studentId: true, groupId: true, startsAt: true, slotId: true, live: true,
  homework: true, templateId: true, student: { select: { name: true, lastName: true, teacherId: true } },
} as const;
const course = { select: { unit: { select: { courseId: true } }, title: true } } as const;

async function source(tx: Prisma.TransactionClient, lessonId: string, user: Owner) {
  if (user.role !== "STUDENT" && user.role !== "TEACHER") return null;
  const lesson = await tx.lessonInstance.findFirst({
    where: { id: lessonId, status: { in: ["PLANNED", "DONE"] },
      ...(user.role === "TEACHER" && { teacherId: user.id }),
      student: { status: { not: "ARCHIVED" }, ...(user.role === "STUDENT" && { userId: user.id }) } },
    select: selectSource,
  });
  if (!lesson?.student || !lesson.teacherId || lesson.teacherId !== lesson.student.teacherId) return null;
  const hw = classroomHomework(lesson.homework, lesson.live, lesson.templateId);
  const ids = homeworkTaskIds(hw);
  const tasks = lesson.homework ? await tx.task.findMany({ where: {
    template: { unit: { course: { teacherId: lesson.teacherId } } },
    OR: [{ id: { in: ids } }, ...(lesson.templateId && !hw.manual ? [{ templateId: lesson.templateId }] : [])],
  }, include: { template: course } }) : [];
  const visible = new Map(tasks.filter(task => isAssignedHomeworkTask(task, hw)).map(t => [t.id, t]));
  const work: TopicWork = readWritingWork(lesson.live);
  return { lesson, visible, work };
}

export async function assignmentTopics(lessonId: string, user: Owner) {
  return db.$transaction(async tx => {
    const data = await source(tx, lessonId, user);
    return data && lessonLinks(data.work, new Set(data.visible.keys()), data.lesson);
  }, { isolationLevel: "RepeatableRead" });
}

type Source = NonNullable<Awaited<ReturnType<typeof source>>>["lesson"];
function summary(lesson: Source, topic: SavedTopic): LessonTopic {
  return { id: topic.id, lessonId: lesson.id, taskId: topic.taskId, title: topic.title, source: topic.source,
    studentId: lesson.studentId!, student: [lesson.student?.name, lesson.student?.lastName].filter(Boolean).join(" "),
    date: lesson.startsAt.toISOString(), reason: topic.reason, text: topic.text, item: topic.item };
}

// No scheduling mutation. A cancelled, missed or moved lesson is never a
// permanent destination. Unresolved items stay at their source until closed.
export async function lessonQueue(lessonId: string, user: Owner) {
  if (user.role !== "TEACHER") return null;
  return db.$transaction(async tx => {
    const meta = { id: true, studentId: true, groupId: true, slotId: true, startsAt: true, template: course } as const;
    const eligible = { teacherId: user.id, student: { teacherId: user.id, status: { not: "ARCHIVED" } },
      status: { in: ["PLANNED", "DONE"] } } satisfies Prisma.LessonInstanceWhereInput;
    const target = await tx.lessonInstance.findFirst({ where: { ...eligible, id: lessonId }, select: meta });
    if (!target) return null;
    const members = target.slotId ? await tx.lessonInstance.findMany({ where: {
      ...eligible, slotId: target.slotId, groupId: target.groupId,
    }, select: meta }) : [target];
    const scope = { ...eligible, groupId: target.groupId, studentId: { in: members.map(m => m.studentId!) },
      slotId: target.groupId ? { not: null } : null, ...(target.slotId && { NOT: { slotId: target.slotId } }) };
    const previous = await tx.lessonInstance.findMany({
      where: { ...scope, startsAt: { lt: target.startsAt }, homework: { isNot: null },
        live: { path: [writingLiveKey, "lessonDiscussionV1"], not: Prisma.AnyNull } },
      select: selectSource, orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    });
    const topics = previous.flatMap(lesson => {
      const work: TopicWork = readWritingWork(lesson.live);
      return (work.lessonDiscussionV1 ?? []).filter(t => !t.resolved && !t.replaced && sameLessonScope(t, lesson) &&
        (!target.template || target.template.unit.courseId === t.courseId)).map(t => ({ lesson, t }));
    });
    if (!topics.length) return { items: [] };
    const tasks = await tx.task.findMany({ where: { id: { in: topics.map(({ t }) => t.taskId) },
      template: { unit: { course: { teacherId: user.id } } } }, include: { template: course } });
    const byId = new Map(tasks.map(t => [t.id, t]));
    const earlier = await tx.lessonInstance.findMany({ where: { ...scope, status: "PLANNED",
      startsAt: { gt: new Date(), lt: target.startsAt } }, select: meta });
    const items = topics.flatMap(({ lesson, t }) => {
      const task = byId.get(t.taskId);
      if (!task || task.template.unit.courseId !== t.courseId ||
        !isAssignedHomeworkTask(task, classroomHomework(lesson.homework, lesson.live, lesson.templateId))) return [];
      if (earlier.some(e => e.studentId === lesson.studentId && e.startsAt > lesson.startsAt &&
          (!e.template || e.template.unit.courseId === t.courseId))) return [];
      return [summary(lesson, t)];
    });
    return { items };
  }, { isolationLevel: "RepeatableRead" });
}

const answerFor = (tx: Prisma.TransactionClient, lesson: Source, taskId: string) => tx.answer.findUnique({
  where: { lessonInstanceId_taskId_studentId: { lessonInstanceId: lesson.id, taskId, studentId: lesson.studentId! } },
});

export async function lessonTopic(lessonId: string, user: Owner, topicId: string) {
  if (user.role !== "TEACHER") return null;
  return db.$transaction(async tx => {
    const data = await source(tx, lessonId, user);
    const topic = data?.work.lessonDiscussionV1?.find(t => t.id === topicId && !t.resolved && !t.replaced);
    const task = topic && data?.visible.get(topic.taskId);
    if (!data || !topic?.context || !task || !sameLessonScope(topic, data.lesson) ||
        task.template.unit.courseId !== topic.courseId) return null;
    const { lesson, work } = data;
    const snapshot = topic.context;
    // A goal often precedes the answer. Follow only the original assignment
    // and its first submission; a question always points to the exact snapshot.
    const followFirst = topic.reason === "goal" && !snapshot.answer && !snapshot.file;
    const answer = await answerFor(tx, lesson, task.id);
    const latest = discussionContext(lesson.id, task, work, answer ?? undefined, topic.generation, topic.item, followFirst);
    const matches = latest && snapshot.prompt === latest.prompt &&
      (followFirst || (snapshot.answer === latest.answer && snapshot.file === latest.file));
    const { prompt, answer: value, file, comment, generation } = matches ? latest : snapshot;
    const context: LessonContext = { prompt, answer: value, generation, comment: comment || snapshot.comment,
      audio: file ? `/api/class/${lessonId}/lesson-discussion?audio=${topic.id}` : undefined };
    return { topic: summary(lesson, topic), context, file };
  }, { isolationLevel: "RepeatableRead" });
}

export async function changeLessonDiscussion(lessonId: string, user: Owner, cmd: Command) {
  if (user.role !== (cmd.type === "help" ? "STUDENT" : "TEACHER")) return { status: 403 };
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lessonId} FOR UPDATE`;
    const data = await source(tx, lessonId, user);
    if (!data) return { status: 404 };
    const { lesson, visible, work } = data;
    const { studentId, teacherId, groupId } = lesson;
    const topics = work.lessonDiscussionV1 ??= [];
    const live = { ...lesson.live as Prisma.JsonObject };
    if (cmd.type === "resolve") {
      const current = topics.find(t => t.id === cmd.id && sameLessonScope(t, lesson));
      if (!current || visible.get(current.taskId)?.template.unit.courseId !== current.courseId) return { status: 404 };
      if (current.resolved || current.replaced) return { status: 200 };
      current.resolved = true;
      current.resolvedAt = Date.now();
      delete current.context;
    } else {
      const text = cmd.text ?? "";
      const ids = cmd.type === "goal" ? [...new Set(cmd.taskIds)] : [cmd.taskId];
      const item = cmd.type === "help" ? cmd.item : undefined;
      const attempt = (key: string) => cmd.type === "goal" ? cmd.generations[key] : cmd.generation;
      if (ids.some(key => !visible.has(key))) return { status: 404 };
      if (ids.some(key => (work.history?.[key]?.length ?? 0) !== attempt(key))) return { status: 409 };
      const prior = topics.filter(t => t.request === cmd.id);
      if (prior.length) return { status: prior.length === ids.length && prior.every(t =>
        sameLessonScope(t, lesson) && ids.includes(t.taskId) && t.generation === attempt(t.taskId) &&
        t.reason === cmd.type && t.item === item && t.text === text) ? 200 : 409 };
      if (cmd.type === "goal") {
        const { goalVersions } = lessonLinks(work, new Set(ids), lesson);
        if (ids.some(key => cmd.goalVersions[key] !== (goalVersions[key] ?? 0))) return { status: 409 };
      }
      const answers = await tx.answer.findMany({ where: {
        lessonInstanceId: lesson.id, studentId: studentId!, taskId: { in: ids },
      } });
      const batches = homeworkBatchesForTasks(readHomeworkBatches(lesson.live), ids);
      for (const key of ids) {
        const task = visible.get(key)!;
        const generation = attempt(key);
        const answer = answers.find(a => a.taskId === key);
        const context = discussionContext(lesson.id, task, work, answer, generation, item);
        if (!context) return { status: 400 };
        const current = topics.filter(t => sameLessonScope(t, lesson) && t.taskId === key &&
          t.reason === cmd.type && t.generation === generation && !t.replaced);
        if (cmd.type === "goal") {
          for (const t of current) { t.replaced = true; delete t.context; }
        } else {
          if (current.some(t => !t.resolved && t.item === item && t.text === text)) return { status: 200 };
          if (text) {
            // Start the existing private discussion even if the answer is
            // empty. No Answer row, submission, review or reward is created.
            const discussions = work.discussions ??= {};
            archiveDiscussionNote(discussions, key, context.row,
              priorDiscussionNote(answer?.payload, context.row, work.exercises[key]?.comment));
            const thread = (discussions[key] ??= {})[context.row] ??= { messages: [] };
            if (thread.messages.some(m => m.id === cmd.id)) return { status: 409 };
            thread.messages.push({ id: cmd.id, author: "student", text, at: new Date().toISOString() });
          }
          live[milestonesKey] = markActivity(live, [key], ["help"]);
        }
        topics.push({ id: randomUUID(), request: cmd.id, studentId, teacherId, groupId,
          courseId: task.template.unit.courseId, source: task.template.title, title: task.title,
          taskId: key, generation, batch: batches.find(b => b.taskIds.includes(key))?.id, reason: cmd.type, text, item, context });
      }
    }
    await tx.lessonInstance.update({ where: { id: lesson.id }, data: {
      live: JSON.parse(JSON.stringify({ ...live, [writingLiveKey]: work })) as Prisma.InputJsonValue,
    } });
    return { status: 200, changed: true };
  });
}
