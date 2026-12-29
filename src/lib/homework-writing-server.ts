import { materialWriting } from "@/lib/tasks/image-answer";
import { recordHomeworkActions, type HomeworkSignal } from "./homework-evidence";
import { decisionIssue, languageChoices, groupCounts } from "./ege-language-groups";
import "server-only";
import { linkedPolicy } from "./linked-runtime";
import { createHash, randomUUID } from "node:crypto";
import { Prisma, type User } from "@prisma/client";
import { z } from "zod";
import { priorityState } from "./homework-priority";
import { db } from "./db";
import { adjacentRepeats, exceedsSourceLimit, readyForWriting, writingDecision, ege38Language, ege38AssessmentMethod, ege38Comments, ege38Condition, ege38ManualComments, ege38Marks, ege38Overview, ege38Result, ege38Rows, ege38Rules, ege38Volume,
  inspectEge38Condition } from "./ege-writing-38";
import { assessHomeworkEge38, Ege38AssessmentError, ege38ZeroComments } from "./homework-ege-assessment";
import { currentSpeaking4Publication } from "./speaking4-review-server";
import { clearCriteriaForTask, criteriaStoreKey, currentEge38Publication, currentEge38Publications, ege38Source, languageForCriteria, mergedCriteriaLanguage, slotLanguageField, writingLanguageRevision, type WritingAnswer } from "./homework-writing-publication";
import { aiDialogue } from "./tasks/homework-shape";
import { milestonesKey, markActivity } from "./homework-milestones";
import { checkEgeConditionBinding, egeConditionScope } from "./ege-condition-server";
import { classroomHomework, homeworkTaskIds } from "./class/homework-template";
import { closeHomeworkBatch, homeworkBatchKey, homeworkBatchesForTasks, readHomeworkBatches } from "./class/homework-batches";
import { isHomeworkDraft, canReviewHomeworkTask, homeworkTaskDone, isAssignedHomeworkTask } from "./homework-review";
import { arrowHomeworkStatus, arrowKeyMatches, arrowKeyTexts, isHomeworkArrow } from "./homework-arrow";
import { archiveDiscussionNote, exerciseDiscussion, priorDiscussionNote, summarizeDiscussions } from "./homework-discussion";
import {
  legacyWritingReturn, maxWritingText, readWritingWork, unfinishedReview, writingComplete, writingFeedback, writingHasFeedback, writingLiveKey,
  criteriaSlot, criteriaSlots, criteriaWriting, writingPrompts, writingValues, writtenExercise, teacherCanGradeWriting, withoutHomeworkDraft, type WritingFeedback, type WritingValues, type WritingWork,
} from "./homework-writing";

const taskId = z.string().min(1).max(100);
const valuesSchema = z.record(z.string().max(maxWritingText));
export const writingCommand = z.discriminatedUnion("type", [
  z.object({ type: z.literal("save"), taskId, feedback: writingFeedback }),
  z.object({ type: z.literal("comment"), taskId, comment: z.string().trim().min(1).max(1200) }),
  z.object({ type: z.literal("accept"), only: taskId.optional(), feedback: z.record(writingFeedback) }),
  z.object({ type: z.literal("finish") }),
  z.object({ type: z.literal("return"), only: taskId.optional(), feedback: z.record(writingFeedback), allowMissing: z.boolean() }),
  z.object({ type: z.literal("revision"), taskId, values: valuesSchema, submit: z.boolean() }),
  z.object({ type: z.literal("ai"), taskId, speaking4: z.boolean().optional() }),
  z.object({ type: z.literal("publishLanguage"), taskId, slot: z.string().min(1).max(20).optional(), attemptKey: z.string().regex(/^[a-f0-9]{64}$/u), feedback: writingFeedback }),
  z.object({ type: z.literal("assessEge38"), taskId, slot: z.string().min(1).max(20).optional(), repeats:z.array(z.number().int().nonnegative()).max(400).optional(), condition: ege38Condition, conditionBinding: z.string().uuid().optional() }),
  z.object({ type: z.literal("publishEge38"), taskId, slot: z.string().min(1).max(20).optional(), assessmentId: z.string().uuid(), decision: writingDecision.optional(), choices: languageChoices.optional(), marks: ege38Marks, comments: ege38Comments, overview: ege38Overview.optional() }),
  z.object({ type: z.literal("publishManualEge38"), taskId, slot: z.string().min(1).max(20).optional(), attemptKey: z.string().regex(/^[a-f0-9]{64}$/u),
    marks: ege38Marks, comments: ege38ManualComments.default({}) }),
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
  const writtenIds = new Set(allAssigned.filter((task) => writtenExercise(task) && writingPrompts(task).length > 0).map(({ id }) => id));
  const batch = selection?.batchId ? batches.find(({ id }) => id === selection.batchId)
    : selection?.taskId ? batches.find(({ taskIds }) => taskIds.includes(selection.taskId!))
    : selection?.latestWriting ? batches.find(({ taskIds }) => taskIds.some((id) => writtenIds.has(id))) : undefined;
  if ((selection?.batchId || selection?.taskId) && !batch) return null;
  const assigned = batch ? allAssigned.filter(({ id }) => batch.taskIds.includes(id)) : allAssigned;
  const tasks = assigned.filter((task) => writtenExercise(task) && writingPrompts(task).length > 0);
  const hasOtherReview = assigned.some((task) => !aiDialogue(task) && canReviewHomeworkTask(task.type, task.options) && !tasks.includes(task));
  const order = new Map((homework.taskOrder.length ? homework.taskOrder : ids).map((id, index) => [id, index]));
  tasks.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  const answerById = new Map(answers.map((answer) => [answer.taskId, answer]));
  const sources = Object.fromEntries(tasks.map((task) => [task.id, writingSourceKey(writingValues(task, answerById.get(task.id)?.payload))]));
  const work = readWritingWork(lesson.live);
  for (const task of tasks) {
    const restored = legacyWritingReturn(task, work.exercises[task.id], answerById.get(task.id));
    if (restored) work.exercises[task.id] = restored;
  }
  return { linked: user.role === "TEACHER" ? await linkedPolicy(client) : undefined, lesson, homework, assigned, tasks, answerById, hasOtherReview, sources, answerKey: writingSourceKey(sources),
    work, batch, batches };
}

export async function writingEgeConditionScope(client: Prisma.TransactionClient,
  data: NonNullable<Awaited<ReturnType<typeof loadWritingHomework>>>, taskId: string, slot?: string) {
  const essay = data.tasks.find((task) => task.id === taskId && criteriaWriting(task));
  return essay && data.lesson.teacherId
    ? egeConditionScope(client, data.lesson.teacherId, essay, data.homework, data.batch?.taskIds, false, slot, data.linked) : null;
}

export function writingSourceKey(source: WritingValues) {
  return createHash("sha256").update(JSON.stringify(source)).digest("hex");
}

type WritingTask = { id: string; type: string; content: string; options?: unknown };

// Server-owned continuation for one lesson, attempt and carousel slot.
// ege38Source includes the field and answer, but not the image options.
function partialSnapshot(lessonId: string, task: WritingTask, source: string) {
  return createHash("sha256").update(JSON.stringify([lessonId, task.id, task.options, source])).digest("hex");
}

export function hasPartialReview(lessonId: string, work: WritingWork, task: WritingTask, answer?: WritingAnswer) {
  return task.type === "image" && criteriaSlots(task).some(slot => {
    const saved = work.ege38ByTask?.[criteriaStoreKey(task, slot)];
    return !!saved?.partialSnapshot && saved.source === ege38Source(work, task, answer, slot) &&
      saved.partialSnapshot === partialSnapshot(lessonId, task, saved.source);
  });
}

export function currentWritingPublication(work: WritingWork, task: WritingTask,
  answer: (WritingAnswer & { shownToStudent: boolean }) | undefined) {
  if (!answer || !writtenExercise(task)) return;
  const publications = currentEge38Publications(work, task, answer);
  const exam = task.type === "essay" ? publications.text : undefined;
  const exercise = work.exercises[task.id];
  const values = writingValues(task, answer.payload);
  const reviewed = answer.status === "REVIEWED" && answer.shownToStudent &&
    (exercise?.state === "accepted" || exercise?.state === "returned");
  const feedback = mergedCriteriaLanguage(work, task, answer) ?? (reviewed ? exercise.published : undefined);
  const reports = Object.fromEntries(Object.entries(publications).flatMap(([slot, publication]) =>
    publication.report ? [[slot, publication.report] as const] : []));
  if (!feedback || (!Object.keys(publications).length && !writingHasFeedback(feedback, values))) return;
  return { values, feedback, report: exam?.report ?? reports.text, reports: Object.keys(reports).length ? reports : undefined };
}

function feedbackFor(source: WritingValues, value?: WritingFeedback): WritingFeedback {
  if (value) return value;
  return { correct: false, fields: Object.fromEntries(Object.entries(source).map(([key, text]) => [key, { text, spans: [] }])) };
}

export function savedHomeworkDone(data: NonNullable<Awaited<ReturnType<typeof loadWritingHomework>>>, task: WritingTask & { options: unknown }) {
  const answer = data.answerById.get(task.id);
  return homeworkTaskDone(task, answer?.payload, answer?.status === "REVIEWED" || !!data.work.exercises[task.id]?.state);
}

export function writingView(data: NonNullable<Awaited<ReturnType<typeof loadWritingHomework>>>, teacher: boolean) {
  const { lesson, tasks, answerById, hasOtherReview, work, sources, answerKey, batch } = data;
  return {
    linkedCriteria: teacher && !!data.linked?.enabled, id: lesson.id, title: lesson.template?.title ?? null, learner: teacher ? [lesson.student?.name, lesson.student?.lastName].filter(Boolean).join(" ") : null,
    version: work.version, hasOtherReview, answerKey, batchId: batch?.id,
    outstanding: data.assigned.filter((task) => priorityState(lesson.live,task.id,work.history?.[task.id]?.length??0).priority==="essential" && (savedHomeworkDone(data, task) === false ||
      work.exercises[task.id]?.state === "returned")).map(({ id }) => id),
    discussion: summarizeDiscussions(work.discussions, teacher ? "teacher" : "student", new Set(tasks.map(({ id }) => id))),
    tasks: tasks.map((task) => {
      const current = answerById.get(task.id);
      const values = writingValues(task, current?.payload);
      const resumed = unfinishedReview(task, work.exercises[task.id], current);
      const saved = resumed ?? work.exercises[task.id];
      const publications = currentEge38Publications(work, task, current);
      const slotView = (slot: string) => {
        const publication = publications[slot];
        const attemptKey = teacher ? ege38Source(work, task, current, slot) : null;
        const storeKey = criteriaStoreKey(task, slot);
        return (teacher || publication) ? {
          resumePartial: !!attemptKey && task.type === "image" &&
            work.ege38ByTask?.[storeKey]?.partialSnapshot === partialSnapshot(lesson.id, task, attemptKey),
          languageReady: !!publication?.language,
          // Bind the very first language save to the material seen in this tab.
          // Keep the stored publication and speaking revision keys compatible.
          attemptKey: attemptKey && task.type === "image" && isHomeworkDraft(current?.payload) && !writingComplete(values)
            ? partialSnapshot(lesson.id, task, attemptKey) : attemptKey ?? undefined,
          languageRevision: writingLanguageRevision(attemptKey, slotLanguageField(publication?.language, slot)),
          draft: teacher && publication ? work.ege38ByTask?.[storeKey]?.draft : undefined,
          published: publication?.report,
          publishedDraftId: teacher && publication ? work.ege38ByTask?.[storeKey]?.publishedDraftId : undefined,
        } : undefined;
      };
      const ege38 = task.type === "essay" ? slotView("text") : undefined;
      const ege38Slots = task.type === "image" && criteriaWriting(task)
        ? Object.fromEntries(criteriaSlots(task).flatMap((slot) => {
          const view = slotView(slot);
          return view ? [[slot, view] as const] : [];
        })) : undefined;
      const speaking4Slots = task.type === "image" && criteriaWriting(task)
        ? Object.fromEntries(criteriaSlots(task).flatMap((slot) => {
          const report = currentSpeaking4Publication(work, task, current, slot);
          return report ? [[slot, report] as const] : [];
        })) : undefined;
      const legacy = (teacher || current?.shownToStudent ? current?.teacherReview : undefined) as { ok?: boolean; comment?: string } | null | undefined;
      return {
        id: task.id, type: task.type, title: task.title, ege38, ege38Slots, prompts: writingPrompts(task), values,
        speaking4Published: task.type === "essay" ? currentSpeaking4Publication(work, task, current) : undefined,
        speaking4Slots: speaking4Slots && Object.keys(speaking4Slots).length ? speaking4Slots : undefined,
        hasRevision: teacher && !!saved?.revision,
        checkedWithSkips: isHomeworkArrow(task.type) && !writingComplete(values) && savedHomeworkDone(data, task) === true,
        awaitingSubmission: (isHomeworkDraft(current?.payload) && (!teacher || !teacherCanGradeWriting(task, current?.payload))) ||
          (isHomeworkArrow(task.type) && !writingComplete(values) && !savedHomeworkDone(data, task)),
        studentDraft: teacher && isHomeworkDraft(current?.payload) && teacherCanGradeWriting(task, current?.payload),
        revisionKey: (saved?.state === "returned" || saved?.state === "accepted") && saved.published ? writingSourceKey({ id: current?.id ?? "", at: saved.returnedAt ?? sources[task.id], source: sources[task.id], n: String(saved.attempts?.length ?? 0) }) : undefined,
        state: saved?.state ?? (!resumed && legacy?.ok === true ? "accepted" as const : undefined),
        acceptedRows: work.acceptedRows?.[task.id], keyMatches: arrowKeyMatches(task, values), keyTexts: arrowKeyTexts(task),
        draft: teacher && saved?.draftSource === sources[task.id] ? saved?.draft : undefined, published: mergedCriteriaLanguage(work, task, current) ?? saved?.published,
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

export async function changeWritingHomework(lessonId: string, user: Owner, command: Exclude<Command, { type: "ai" | "assessEge38" }>) {
  try {
    return await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lessonId} FOR UPDATE`;
      const data = await loadWritingHomework(tx, lessonId, user, { batchId: command.batchId });
      if (!data) return { status: 404 } as const;
      const { lesson, assigned, tasks, answerById, work, sources, answerKey } = data;
      const answerFor = (id: string) => ({ lessonInstanceId: lesson.id, studentId: lesson.student!.id, taskId: id });
      if (command.version !== work.version || (command.answerKey && command.answerKey !== answerKey))
        return { status: 409 } as const;
      const teacher = user.role === "TEACHER";
      if ((command.type === "revision") === teacher) return { status: 403 } as const;
      if (!data.batch && data.batches.length > 1 && (command.type === "accept" || command.type === "return" || command.type === "finish"))
        return { status: 409 } as const;
      if (command.type === "publishLanguage" || command.type === "publishEge38" || command.type === "publishManualEge38") {
        const task = tasks.find(({ id }) => id === command.taskId);
        const slot = task && criteriaSlot(task, command.slot);
        if (!task || !criteriaWriting(task) || !slot) return { status: 404 } as const;
        const early = answerById.get(task.id);
        const storeKey = criteriaStoreKey(task, slot);
        const review = work.ege38ByTask?.[storeKey];
        const partialSlot = isHomeworkDraft(early?.payload) && task.type === "image" &&
          !work.exercises[task.id]?.revision && work.exercises[task.id]?.state !== "returned" &&
          !writingComplete(writingValues(task, early?.payload)) && !!ege38Source(work, task, early, slot);
        if (isHomeworkDraft(early?.payload) && !teacherCanGradeWriting(task, early?.payload) && !partialSlot) return { status: 409 } as const;
        const key = answerFor(task.id);
        const lockReview = partialSlot || !!review?.partialSnapshot;
        if (lockReview) {
          const [locked] = await tx.$queryRaw<Array<WritingTask>>`SELECT id, options, content, type FROM "Task" WHERE id = ${task.id} FOR SHARE`;
          if (!locked || locked.type !== task.type || locked.content !== task.content ||
              JSON.stringify(locked.options) !== JSON.stringify(task.options)) return { status: 409 } as const;
        }
        if (command.type === "publishLanguage" || lockReview)
          await tx.$queryRaw`SELECT id FROM "Answer" WHERE "lessonInstanceId" = ${key.lessonInstanceId}
            AND "studentId" = ${key.studentId} AND "taskId" = ${key.taskId} FOR UPDATE`;
        const answer = command.type === "publishLanguage" || lockReview
          ? await tx.answer.findUnique({ where: { lessonInstanceId_taskId_studentId: key } }) ?? undefined
          : answerById.get(task.id);
        const source = ege38Source(work, task, answer, slot);
        if (!source || !answer || (lockReview && source !== ege38Source(work, task, early, slot))) return { status: 409 } as const;
        const reviews = work.ege38ByTask ??= {};
        const existing = review?.source === source ? review : undefined;
        const snapshot = partialSlot || existing?.partialSnapshot ? partialSnapshot(lesson.id, task, source) : undefined;
        if (existing?.partialSnapshot && existing.partialSnapshot !== snapshot) return { status: 409 } as const;
        if (partialSlot && (!data.linked?.enabled || command.type !== "publishLanguage") &&
            (!existing?.partialSnapshot || existing.partialSnapshot !== snapshot)) return { status: 409 } as const;
        if (command.type === "publishLanguage") {
          if (command.attemptKey !== (partialSlot ? snapshot : source)) return { status: 409 } as const;
          const values = writingValues(task, answer.payload);
          const field = command.feedback.fields[slot];
          if (!sameKeys(values, command.feedback.fields) || !field || field.text !== values[slot])
            return { status: 422 } as const;
          const language = { correct: false, fields: task.type === "essay" ? command.feedback.fields : { [slot]: field } };
          if (existing && JSON.stringify(existing.language) === JSON.stringify(language)) return { status: 200, version: work.version } as const;
          reviews[storeKey] = { source, language, partialSnapshot: snapshot, published: existing?.published, publishedDraftId: existing?.publishedDraftId };
          const previous = work.exercises[task.id];
          if (task.type === "essay" && previous?.draft) work.exercises[task.id] = { ...previous, draft: undefined, draftSource: undefined };
        } else if (command.type === "publishManualEge38") {
          if (!existing || command.attemptKey !== (partialSlot ? snapshot : source)) return { status: 409 } as const;
          const original = writingValues(task, answer.payload)[slot];
          const { volume, words, evaluatedWords, uncertainBoundary } = ege38Volume(original);
          if (!evaluatedWords && command.marks.k1 > 0) return { status: 422 } as const;
          const { marks, total } = ege38Result(command.marks);
          const comments = marks.k1 > 0 ? command.comments : { k1: command.comments.k1, k2: "", k3: "", k4: "", k5: "" };
          const published = { marks, total, comments, words, evaluatedWords, volume, uncertainBoundary,
            publishedAt: new Date().toISOString(), manual: true };
          reviews[storeKey] = { ...existing, published, publishedDraftId: undefined, pending: undefined };
          const approvals = work.ege38Approvals ??= {};
          approvals[`${storeKey}:${source}:manual:${randomUUID()}`] = { source, author: user.id, rules: ege38Rules, final: published };
        } else {
          const draft = existing?.draft;
          if (!existing || !draft || draft.id !== command.assessmentId) return { status: 409 } as const;
          if (draft.conditionBinding && !await checkEgeConditionBinding(tx, await writingEgeConditionScope(tx, data, task.id, slot),
              draft.conditionBinding, draft.condition)) return { status: 409 } as const;
          const matched = command.decision?.matchedWords;
          if (matched && (matched > draft.words || (exceedsSourceLimit(draft.words,matched) && command.marks.k1 !== 0))) return { status: 422 } as const;
          if (!readyForWriting(draft.evidence, command.decision)) return { status: 422 } as const;
          if (draft.evidence && command.decision) draft.evidence.confirmed = command.decision;
          let ambiguity = draft.ambiguity;
          if (command.choices) {
            const review = draft.review;
            const c = review && groupCounts(review, command.choices);
            if (!review || !c || decisionIssue(review,command.choices,false)) return { status: 422 } as const;
            ambiguity = ege38Language(c.grammar, c.vocabulary, c.spelling, c.punctuation, review.ranges).ambiguity;
            draft.review = { ...review, confirmed: command.choices };
          }
          if (draft.evaluatedWords === 0 && command.marks.k1 > 0) return { status: 422 } as const;
          const { marks, total } = ege38Result(command.marks);
          const published = {
            marks, total, comments: marks.k1 === 0 ? { ...command.comments, ...ege38ZeroComments } : command.comments,
            overview: command.overview || undefined,
            words: draft.words, evaluatedWords: draft.evaluatedWords,
            volume: draft.volume, uncertainBoundary: draft.uncertainBoundary, ambiguity: marks.k1 > 0 ? ambiguity : undefined, publishedAt: new Date().toISOString(),
          };
          reviews[storeKey] = { ...existing, publishedDraftId: draft.id, published };
          const approvals = work.ege38Approvals ??= {};
          approvals[`${storeKey}:${source}:${draft.id}:${randomUUID()}`] = { source, author: user.id, rules: ege38Rules, draft, final: published };
        }
        work.version++;
        await tx.lessonInstance.update({ where: { id: lesson.id },
          data: { live: json({ ...(lesson.live as object ?? {}), [writingLiveKey]: work }) } });
        return { status: 200, version: work.version } as const;
      }
      const exercises = work.exercises;
      let batches = readHomeworkBatches(lesson.live);
      let returnedIds: string[] = [];
      const signals: HomeworkSignal[] = [];
      const inReview = (id:string) => priorityState(lesson.live,id,work.history?.[id]?.length??0).priority==="essential" ||
        (answerById.get(id)?.status==="NEEDS_REVIEW" && exercises[id]?.state!=="returned");
      const answerable = assigned.filter((task) => savedHomeworkDone(data, task) !== null &&
        (inReview(task.id) || savedHomeworkDone(data,task) && exercises[task.id]?.state!=="returned"));
      const complete = answerable.length > 0 && answerable.every((task) => savedHomeworkDone(data, task) === true);
      const requiresRevision = (id: string) => exercises[id]?.state === "returned" ||
        (answerById.get(id)?.teacherReview as { ok?: boolean } | null)?.ok === false;
      if (command.type === "finish" && (!complete || answerable.some(({ id }) => requiresRevision(id)))) return { status: 422 } as const;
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
          const payload = answerById.get(task.id)?.payload;
          if (requiresRevision(task.id) || (!teacherCanGradeWriting(task, payload) &&
            (isHomeworkDraft(payload) || command.feedback.correct))) return { status: 422 } as const;
          if (!sameKeys(values, command.feedback.fields)) return { status: 400 } as const;
          exercises[task.id] = { ...saved, draft: command.feedback, draftSource: sources[task.id] };
        } else {
          if ((saved.state !== "returned" && saved.state !== "accepted") || !saved.published) return { status: 409 } as const;
          if (!sameKeys(values, command.values)) return { status: 400 } as const;
          if (!command.submit) {
            exercises[task.id] = { ...saved, revision: command.values };
            if (Object.values(command.values).some(v => v.trim())) signals.push({ exerciseId: task.id, action: "saved" });
          } else {
            if (!writingComplete(command.values)) return { status: 422 } as const;
            const oldAnswer = answerById.get(task.id);
            const legacyComment = oldAnswer?.shownToStudent ? (oldAnswer.teacherReview as { comment?: string } | null)?.comment : undefined;
            const discussions = work.discussions ??= {};
            for (const { key } of writingPrompts(task)) archiveDiscussionNote(discussions, task.id, key, priorDiscussionNote(oldAnswer?.payload, key));
            archiveDiscussionNote(discussions, task.id, exerciseDiscussion, saved.comment);
            for (const thread of Object.values(discussions[task.id] ?? {})) thread.attemptStart = thread.messages.length;
            const publications = currentEge38Publications(work, task, oldAnswer);
            const exam = task.type === "essay" ? publications.text : undefined;
            const ege38Slots = task.type === "image" ? Object.fromEntries(Object.entries(publications).flatMap(([slot, publication]) =>
              publication.report ? [[slot, publication.report] as const] : [])) : undefined;
            const speaking4Slots = task.type === "image" ? Object.fromEntries(criteriaSlots(task).flatMap((slot) => {
              const report = currentSpeaking4Publication(work, task, oldAnswer, slot);
              return report ? [[slot, report] as const] : [];
            })) : undefined;
            const attempts = [...(saved.attempts ?? []), {
              values, feedback: mergedCriteriaLanguage(work, task, oldAnswer) ?? saved.published, ege38: exam?.report,
              ege38Slots: ege38Slots && Object.keys(ege38Slots).length ? ege38Slots : undefined,
              speaking4: task.type === "essay" ? currentSpeaking4Publication(work, task, oldAnswer) : undefined,
              speaking4Slots: speaking4Slots && Object.keys(speaking4Slots).length ? speaking4Slots : undefined,
              legacyComment, comment: saved.comment, returnedAt: saved.returnedAt ?? new Date().toISOString(),
            }];
            clearCriteriaForTask(work, task.id);
            const extras = materialWriting(task) ? Object.fromEntries(Object.entries(oldAnswer?.payload ?? {})
              .filter(([k]) => k === "sel" || k.startsWith("wordExample:"))) : {};
            const payload = task.type === "essay" ? { text: command.values.text } : { ...extras, val: command.values };
            const auto = isHomeworkArrow(task.type) && arrowHomeworkStatus(task, payload) === "AUTO_CHECKED";
            if (work.acceptedRows) delete work.acceptedRows[task.id];
            await writeAnswer(task.id, { status: auto ? "AUTO_CHECKED" : "NEEDS_REVIEW", teacherReview: Prisma.DbNull, shownToStudent: false, aiDraft: Prisma.DbNull }, json(payload));
            signals.push({ exerciseId: task.id, action: "resubmitted" },
              { exerciseId: task.id, action: "completed", filled: Object.keys(command.values).length, skipped: 0 });
            exercises[task.id] = { state: auto ? "accepted" : "submitted", attempts };
          }
        }
      } else {
        const supplied = command.type === "finish" ? {} : command.feedback;
        if ((command.type !== "finish" && !tasks.length) || Object.keys(supplied).some((id) => !tasks.some((task) => task.id === id))) return { status: 400 } as const;
        // Grade only what the learner has finished, even for an older client.
        // Never silently drop feedback submitted against an incomplete answer.
        const only = command.type === "finish" ? undefined : command.only;
        const ready = tasks.filter((task) => {
          if (only && task.id !== only) return false;
          const payload = answerById.get(task.id)?.payload;
          if (requiresRevision(task.id) || exercises[task.id]?.revision || !writingComplete(writingValues(task, payload))) return false;
          // A batch decision must never submit an editable draft on the learner’s behalf.
          if (isHomeworkDraft(payload)) return only === task.id && teacherCanGradeWriting(task, payload);
          return !!savedHomeworkDone(data, task);
        });
        if ((command.type !== "finish" && !ready.length) ||
            Object.keys(supplied).some((id) => !ready.some((task) => task.id === id))) return { status: 422 } as const;
        const items = ready.map((task) => {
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
          thread.messages.slice(thread.attemptStart ?? 0).some(({ author }) => author === "teacher")));
        if (command.type === "return" && withoutComment.length && !command.allowMissing)
          return { status: 422, missing: withoutComment.map(({ task }) => task.id) } as const;
        const now = new Date().toISOString();
        for (const { task, saved, feedback, correct, unchanged } of items) {
          if (unchanged) continue;
          signals.push({ exerciseId: task.id, action: correct ? "accepted" : "returned", at: Date.parse(now) });
          exercises[task.id] = { state: correct ? "accepted" : "returned", published: { ...feedback, correct },
            attempts: saved.attempts, comment: saved.comment, revision: !correct ? saved.revision : undefined, returnedAt: correct ? undefined : now };
          const cleared = withoutHomeworkDraft(answerById.get(task.id)?.payload);
          await writeAnswer(task.id, {
            status: "REVIEWED", shownToStudent: true, aiDraft: Prisma.DbNull,
            teacherReview: json({ ...(answerById.get(task.id)?.teacherReview as object ?? {}), ok: correct, at: now }),
          }, cleared ? json(cleared) : undefined);
        }

        const changes = items.filter((item) => !item.unchanged);
        const returned = changes.filter((item) => !item.correct);
        returnedIds = returned.map(({ task }) => task.id);
        const student = lesson.student?.user;
        if (student && returned.length) {
          const n = returned.length;
          await tx.notification.create({ data: {
            userId: student.id, kind: "feedback", action: "open",
            title: student.lang === "EN" ? `Exercises to revise: ${n}. Open the feedback.` : `На доработку · ${n}. Посмотри замечания преподавателя.`,
            link: `/homework/${lesson.id}?task=${returned[0].task.id}#exercise-${returned[0].task.id}`,
          } });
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
        // The original answer can be complete while its revision is still in progress.
        // Check the post-decision state, including exercises skipped above.
        const writingDone = tasks.every(({ id }) => !inReview(id) || exercises[id]?.state === "accepted" && !exercises[id]?.revision);
        if (complete && writingDone && (command.type === "finish" || (command.type === "accept" && !remaining))) {
          const batch = data.batch ?? data.batches[0];
          if (batch) batches = closeHomeworkBatch(batches, batch);
          await notifyHomeworkReviewed(tx, data, answerable);
        } else if (student && changes.length && !returned.length) {
          await tx.notification.create({ data: {
            userId: student.id, kind: "feedback", action: "open",
            title: student.lang === "EN" ? `Exercises accepted: ${changes.length}. View homework.` : `Принято упражнений · ${changes.length}. Посмотри домашнюю работу.`,
            link: `/class/${lesson.id}?tab=homework&err=0#task-${changes[0].task.id}`,
          } });
        }
      }
      work.version++;
      await tx.lessonInstance.update({
        where: { id: lesson.id },
        data: { live: json({ ...(lesson.live as object ?? {}), [writingLiveKey]: work, [homeworkBatchKey]: batches,
          ...(command.type === "revision" && command.submit ? { [milestonesKey]: markActivity(lesson.live,[command.taskId],["resubmitted","lastAction"]) } :
            returnedIds.length ? { [milestonesKey]: markActivity(lesson.live, returnedIds, ["returned"]) } : {}) }) },
      });
      await recordHomeworkActions(tx, lessonId, signals);
      return { status: 200, version: work.version } as const;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return { status: 409 } as const;
    throw error;
  }
}

/** Reserve work under the same lesson lock as edits and recheck the exact attempt before saving. */
export async function startHomeworkEge38(lessonId: string, user: Owner, command: Extract<Command, { type: "assessEge38" }>) {
  if (user.role !== "TEACHER") return { status: 403 } as const;
  const underLock = <T>(fn: (data: NonNullable<Awaited<ReturnType<typeof loadWritingHomework>>>, tx: Prisma.TransactionClient) => Promise<T>) =>
    db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lessonId} FOR UPDATE`;
      const data = await loadWritingHomework(tx, lessonId, user, { batchId: command.batchId, taskId: command.taskId });
      return data ? fn(data, tx) : null;
    });
  const save = (data: NonNullable<Awaited<ReturnType<typeof loadWritingHomework>>>, tx: Prisma.TransactionClient) =>
    tx.lessonInstance.update({ where: { id: lessonId },
      data: { live: json({ ...(data.lesson.live as object ?? {}), [writingLiveKey]: data.work }) } });
  const id = randomUUID();
  const claim = await underLock(async (data, tx) => {
    const task = data.tasks.find(({ id }) => id === command.taskId);
    const slot = task && criteriaSlot(task, command.slot);
    if (!task || !criteriaWriting(task) || !slot) return { status: 404 } as const;
    if (data.work.version !== command.version || data.answerKey !== command.answerKey) return { status: 409 } as const;
    const answer = data.answerById.get(task.id);
    const storeKey = criteriaStoreKey(task, slot);
    const saved = data.work.ege38ByTask?.[storeKey];
    const source = ege38Source(data.work, task, answer, slot);
    if (!saved || !source || source !== saved.source || !answer) return { status: 409 } as const;
    if (saved.partialSnapshot && saved.partialSnapshot !== partialSnapshot(lessonId, task, source)) return { status: 409 } as const;
    if (command.conditionBinding && !await checkEgeConditionBinding(tx, await writingEgeConditionScope(tx, data, task.id, slot),
        command.conditionBinding, command.condition)) return { status: 409 } as const;
    const text = writingValues(task, answer.payload)[slot];
    if (text.length > 16_000) return { status: 413 } as const;
    const repeats = command.repeats ?? [];
    const candidates = new Set(adjacentRepeats(text).map(t=>t.index));
    if (repeats.some(i=>!candidates.has(i)) || new Set(repeats).size !== repeats.length) return {status:422} as const;
    if (!ege38Rows(command.condition) && ege38Volume(text,repeats).volume !== "short") return { status: 422 } as const;
    if (saved.pending && Date.now() - saved.pending.startedAt < 90_000) return { status: 409, reason: "busy" } as const;
    if (saved.draft?.method === ege38AssessmentMethod && saved.draft.conditionBinding === command.conditionBinding &&
        JSON.stringify(saved.draft.repeats ?? []) === JSON.stringify(repeats) &&
        JSON.stringify(saved.draft.condition) === JSON.stringify(command.condition)) return { status: 200 } as const;
    if (!command.conditionBinding && inspectEge38Condition(command.condition).variantIssue) return { status: 422 } as const;
    saved.pending = { id, startedAt: Date.now() };
    await save(data, tx);
    const language = languageForCriteria(saved.language, slot);
    if (!language) return { status: 409 } as const;
    return { status: 201, source, text, language, storeKey,
      names: [user.name, user.lastName, data.lesson.student?.name ?? null, data.lesson.student?.lastName ?? null] } as const;
  });
  if (!claim || claim.status !== 201) return claim ?? { status: 404 } as const;
  try {
    const result = await assessHomeworkEge38(claim.text, command.condition, claim.language, user.id, [...claim.names],command.repeats);
    const stored = await underLock(async (data, tx) => {
      const task = data.tasks.find(({ id }) => id === command.taskId);
      const slot = task && criteriaSlot(task, command.slot);
      const saved = slot ? data.work.ege38ByTask?.[criteriaStoreKey(task, slot)] : undefined;
      if (!task || !slot || !saved || saved.pending?.id !== id || saved.source !== claim.source ||
          ege38Source(data.work, task, data.answerById.get(task.id), slot) !== claim.source ||
          (saved.partialSnapshot && saved.partialSnapshot !== partialSnapshot(lessonId, task, claim.source))) return false;
      if (command.conditionBinding && !await checkEgeConditionBinding(tx, await writingEgeConditionScope(tx, data, task.id, slot),
          command.conditionBinding, command.condition)) return false;
      saved.draft = { ...result, id, repeats:command.repeats, condition: command.condition, conditionBinding: command.conditionBinding, method: ege38AssessmentMethod };
      delete saved.pending;
      data.work.version++;
      await save(data, tx);
      return true;
    });
    return { status: stored ? 200 : 409 } as const;
  } catch (error) {
    const reason = error instanceof Ege38AssessmentError ? error.reason : "internal";
    const criterion = error instanceof Ege38AssessmentError ? error.criterion : undefined;
    const status = reason === "timeout" ? 504 : reason === "limit" ? 429 : reason === "tariff" ? 403 : 503;
    console.warn("[homework:ege38]", reason, criterion ?? "");
    return { status, reason, ...(criterion ? { criterion } : {}) };
  } finally {
    await underLock(async (data, tx) => {
      const task = data.tasks.find(({ id }) => id === command.taskId);
      const slot = task && criteriaSlot(task, command.slot);
      const saved = task && slot ? data.work.ege38ByTask?.[criteriaStoreKey(task, slot)] : undefined;
      if (saved?.pending?.id !== id) return;
      delete saved.pending;
      await save(data, tx);
    }).catch(() => undefined);
  }
}

async function notifyHomeworkReviewed(
  tx: Prisma.TransactionClient,
  { lesson, answerById, work }: NonNullable<Awaited<ReturnType<typeof loadWritingHomework>>>,
  tasks: { id: string; type: string; content: string; options?: unknown }[],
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
      Object.values(work.discussions?.[task.id] ?? {}).some(({ messages, attemptStart }) => messages.slice(attemptStart ?? 0).some(({ author }) => author === "teacher")));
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
