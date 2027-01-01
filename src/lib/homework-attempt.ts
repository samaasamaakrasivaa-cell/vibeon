import { lessonWriting } from "./class/lesson-writing";
import { writingLock } from "./class/writing-lock";
import { materialWriting } from "@/lib/tasks/image-answer";
import { syncHomeworkSeries, recordHomeworkActions, type HomeworkSignal } from "./homework-evidence";
import "server-only";
import { priorityState, priorityKey, isPriority, appendPriority } from "./homework-priority";
import { examInProgress, lockedAssignments, priorityEnabled } from "./homework-priority-server";
import { Prisma, type User } from "@prisma/client";
import { db } from "./db";
import { homeworkBatchKey, readHomeworkBatches, recordHomeworkIssue, removeTaskFromBatches } from "./class/homework-batches";
import { markActivity, milestonesKey } from "./homework-milestones";
import { aiDialogue, hasTurn } from "./tasks/homework-shape";
import { homeworkTaskDone, isHomeworkDraft, speechSubmissionValue, submissionRequired } from "./homework-review";
import { currentWritingPublication, loadWritingHomework, savedHomeworkDone } from "./homework-writing-server";
import { currentSpeaking4Publication, currentSpeaking4Publications } from "./speaking4-review-server";
import { clearCriteriaForTask, criteriaExamSnapshot } from "./homework-writing-publication";
import { writingLiveKey } from "./homework-writing";
import { isDeepStrictEqual } from "node:util";

type Action = { type: "hwSubmit" | "hwAgain" | "hwBookmark"; taskId: string; generation: number; priority?:unknown; version?:number; on?: boolean; value?: unknown };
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
    const signals: HomeworkSignal[] = [];
    let issued: Date | undefined;
    if (action.type === "hwBookmark") {
      if (typeof action.on !== "boolean") return false;
      const bookmarks = new Set(work.bookmarks);
      if (action.on) bookmarks.add(id);
      else bookmarks.delete(id);
      work.bookmarks = [...bookmarks];
      if (action.on) live[milestonesKey] = markActivity(live,[id],["help"]);
    } else if (action.type === "hwSubmit") {
      if (!answer || !submissionRequired(task.type, task.options) || work.exercises[id]?.state === "returned" ||
          (answer.teacherReview as {ok?: boolean} | null)?.ok === false) return false;
      if (aiDialogue(task)) {
        const payload = answer.payload as Prisma.JsonObject;
        if (!hasTurn(payload.talk) || !isDeepStrictEqual(action.value, payload.talk)) return false;
        if (payload.talkFinished === true) return true;
        await tx.answer.update({ where: { id: answer.id }, data: {
          payload: json({ ...payload, talkFinished: true, hwDraft: false }), status: "AUTO_CHECKED" } });
        live[milestonesKey] = markActivity(live,[id],["started","completed","lastAction"],lesson.homework?.dueAt);
        await tx.lessonInstance.update({ where: { id: lessonId }, data: { live: json(live) } });
        await recordHomeworkActions(tx, lessonId, [{ exerciseId: id, action: "submitted" },
          { exerciseId: id, action: "completed", filled: 1, skipped: 0 }]);
        return true;
      }
      const { hwDraft: _, ...payload } = answer.payload as Prisma.JsonObject;
      const value = task.type === "essay" ? payload.text : materialWriting(task) || task.type === "open" || task.type === "image" ? payload.val : speechSubmissionValue(payload);
      if (value == null || !isDeepStrictEqual(value, action.value) || homeworkTaskDone(task, payload) !== true) return false;
      if (!isHomeworkDraft(answer.payload)) return false;
      if (answer.status !== "DRAFT") return false;
      await tx.answer.update({ where: { id: answer.id }, data: { payload, status: "NEEDS_REVIEW" } });
      const prior = work.previousRecordings?.[id]?.at(-1);
      const boundary = work.history?.[id]?.at(-1)?.at;
      const resubmitted = (task.type === "record" || task.type === "speak") && prior && prior.recording !== value &&
        (prior.review as { ok?: boolean } | null)?.ok === false && (!boundary || Date.parse(prior.at) > Date.parse(boundary));
      const at = Date.now();
      live[milestonesKey] = markActivity(live,[id],["started","completed","lastAction",
        ...(resubmitted ? ["resubmitted" as const] : [])],lesson.homework?.dueAt,at);
      signals.push({ exerciseId: id, action: resubmitted ? "resubmitted" : "submitted", at },
        { exerciseId: id, action: "completed", filled: 1, skipped: 0, at });
      work.version++;
    } else {
      const exercise = work.exercises[id];
      const annotation = answer && lessonWriting(task) ? await writingLock(tx, user.id,
        { lessonInstanceId: lessonId, studentId: answer.studentId, taskId: id }, task, answer, true, generation, exercise?.attempts?.length ?? 0) : null;
      if (!answer || exercise?.revision || exercise?.state === "returned" ||
          (savedHomeworkDone(data, task) !== true && !annotation?.locked.length) ||
          (answer.teacherReview as { ok?: boolean } | null)?.ok === false ||
          !isDeepStrictEqual(answer.payload, action.value)) return false;
      const now = new Date();
      issued = now;
      const at = now.toISOString();
      const current=priorityState(live,id,generation);
      const priority=action.priority ?? current.priority;
      if (!isPriority(priority) || current.version !== (action.version ?? 0)) return false;
      if (priority!==current.priority && (!priorityEnabled() || examInProgress(live,id) || (await lockedAssignments(tx,[id])).size)) return false;
      const history = (work.history ??= {})[id] ??= [];
      // Keep the entire private snapshot. Only the public projection is sent to the classroom.
      history.push({ at, answer, exercise, lessonReviewId: annotation?.locked.length ? annotation.id : undefined, acceptedRows: work.acceptedRows?.[id],
        ...criteriaExamSnapshot(work, id),
        publication: currentWritingPublication(work, task, answer),
        speaking4: currentSpeaking4Publication(work, task, answer) ?? currentSpeaking4Publications(work, task, answer) });
      live[milestonesKey] = markActivity({ ...live, [writingLiveKey]: work },[id],["issued"],lesson.homework?.dueAt);
      delete work.exercises[id];
      clearCriteriaForTask(work, id);
      delete work.acceptedRows?.[id];
      for (const thread of Object.values(work.discussions?.[id] ?? {})) thread.attemptStart = thread.messages.length;
      const earlier = removeTaskFromBatches(readHomeworkBatches(live), id);
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: user.timezone }).format(now);
      live[homeworkBatchKey] = json(recordHomeworkIssue(earlier, data.batches.flatMap((b) => b.taskIds).filter((key) => key !== id), [id], now, day, true));
      live[priorityKey]=appendPriority(live,id,generation+1,at,priority,lesson.homework!.dueAt,+now);
      await tx.answer.update({ where: { id: answer.id }, data: {
        status: "DRAFT", payload: {}, attempts: { increment: 1 }, teacherReview: Prisma.DbNull,
        aiDraft: Prisma.DbNull, shownToStudent: false, hwMs: 0,
      } });
      const student = lesson.student?.user;
      if (student) await tx.notification.create({ data: {
        userId: student.id, kind: "homework", action: "open", link: `/class/${lessonId}?tab=homework&err=0&generation=${generation+1}#task-${id}`,
        title: student.lang === "EN" ? "Your teacher assigned another attempt." : "Преподаватель задал упражнение заново. Предыдущий ответ сохранён.",
      } });
      work.version++;
    }
    await tx.lessonInstance.update({ where: { id: lessonId }, data: { live: json({ ...live, [writingLiveKey]: work }) } });
    if (issued) await syncHomeworkSeries(tx, lessonId, issued);
    await recordHomeworkActions(tx, lessonId, signals);
    return true;
  });
}
