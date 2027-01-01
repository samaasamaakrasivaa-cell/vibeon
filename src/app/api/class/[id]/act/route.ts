import { checkedSnapshot, closedKeys, closedSnapshot } from "@/lib/tasks/closed-result";
import { progressOf } from "@/lib/tasks/progress";
import type { TaskType } from "@/lib/tasks/catalog";
import { lessonWriting } from "@/lib/class/lesson-writing";
import { writingLock } from "@/lib/class/writing-lock";
import { currentEge38Publications } from "@/lib/homework-writing-publication";
import { gapChange, typedGap } from "@/lib/tasks/gap-result";
import { announce } from "@/lib/live/delivery";
import { pinAccess } from "@/lib/materials/access";
import { resetDifficulty } from "@/lib/class/difficulty-store";
import { materialAnswerOn, materialWriting } from "@/lib/tasks/image-answer";
import { isArchivedMaterial } from "@/lib/tasks/archived-material";
import { publicLearnerAnswer } from "@/lib/class/lesson-answers";
import { savedPracticeStep } from "@/lib/study/practice-completion";
import { syncHomeworkSeries, learnerSignals, recordHomeworkActions } from "@/lib/homework-evidence";
import { lockShortAccount, type OpenedShort } from "@/lib/homework-short-evidence";
import { capturePlanAction } from "@/lib/study/plan-metrics";
import { changePriorities, priorityEnabled } from "@/lib/homework-priority-server";
import { changeHomeworkPriority, prioritySnapshot } from "@/lib/class/homework-priority-server";
import { assignmentOverrides, bindPreparedPriorities, recordAssignment } from "@/lib/class/homework-priority";
import { homeworkFor } from "@/lib/homework";
import { homeworkUrl } from "@/lib/homework-progress";
import { isDeepStrictEqual } from "node:util";
import { acceptsBuilderRevision } from "@/lib/tasks/builder-revision";
import { randomUUID } from "node:crypto";
import { milestonesKey, markActivity, batchAlreadyFinished } from "@/lib/homework-milestones";
import { describeHomework } from "@/lib/homework-progress";
import { classLocation, navigationTime } from "@/lib/class/navigation";
import { changeImageAnnotations, imageAnnotationRequest, taskPhotos, visibleImageLayer } from "@/lib/class/image-annotations";
import { parse } from "@/lib/tasks/parse";
import { readWordExample, wordExampleKey } from "@/lib/tasks/word-example";
import type { TaskOptions } from "@/lib/tasks/catalog";
import { homeworkAttempt } from "@/lib/homework-attempt";
import { checkedHomework } from "@/lib/homework-self-check";
import { isFreeSort, validSort } from "@/lib/tasks/free-columns";
import { buttonTest, testRecoveryFields, testRoundToken, validTestSelections } from "@/lib/tasks/test-result";
import { homeworkTaskDone, submissionRequired } from "@/lib/homework-review";
import { currentCorrection, reviewedArrowStatus, isHomeworkArrow } from "@/lib/homework-arrow";
import { acknowledgeChatReads } from "@/lib/chat/reads";
import { announceStudentMessage, refreshTeacherChat } from "@/lib/chat/teacher-notices";
import { writingValues, readWritingWork, unfinishedReview, writingLiveKey, writtenExercise } from "@/lib/homework-writing";
import { editPersonalMessage } from "@/lib/chat/edit-personal";
import { messageBody, messageRequestId, personalMessage } from "@/lib/chat/messages";
import { cleanFinal, compareEdits, editRevision, type CheckResult } from "@/lib/ai/check-core";
import { speechAnswerSource } from "@/lib/ai/speech-answer-source";
import { buildLessonSummary } from "@/lib/lessons/summary";
import { journal } from "@/lib/live/journal";
import { actionSignal } from "@/lib/class/room-signals";
import { NextResponse, type NextRequest } from "next/server";
import { carriedOne, isEmptyPayload } from "@/lib/class/carry";
import { classroomHomework, homeworkTaskIds } from "@/lib/class/homework-template";
import { homeworkBatchKey, readHomeworkBatches, recordHomeworkIssue, recordWordPracticeIssue } from "@/lib/class/homework-batches";
import { Prisma, type Task } from "@prisma/client";
import { getSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { classAccess, type LiveState } from "@/lib/live/access";
import { publish, withLock } from "@/lib/live/bus";
import { meetingAvailable, transitionMeeting } from "@/lib/live/meeting-server";
import { withLessonLifecycleLock, type LessonFinishedEvent } from "@/lib/live/lesson-session";
import { inLessonNow } from "@/lib/student/in-lesson";
import { saveDictionaryForStudents, type DictionaryConfirmation } from "@/lib/class/dictionary-audience";
import { savePersonalWord, withPersonalWordTransaction } from "@/lib/student/save-personal-word";
import { rateLimit } from "@/lib/rate-limit";
import { canUseAssignedTask, classTaskCanBeUsed, loadClassTaskAssignment, preserveHomeworkBeforeTemplateChange, restoreArchivedHomework } from "@/lib/class/apply-homework-template";
import { isAssignedHomeworkTask } from "@/lib/homework-review";
import { setHomeworkAssignment } from "@/lib/tasks/homework-selection";
import { completeNotes, notify, notifyPayer } from "@/lib/notify";

async function withLegacyAnswer(
  lessonId: string, task: { id: string; type: string; options?: unknown },
  run: (client: Prisma.TransactionClient, afterCommit: (effect: () => void | Promise<void>) => void) => Promise<NextResponse>,
  useTransaction = false,
  resume?: { studentId: string; task: Task },
  opened?: OpenedShort,
) {
  const effects: (() => void | Promise<void>)[] = [];
  const defer = (effect: () => void | Promise<void>) => { effects.push(effect); };
  const written = writtenExercise(task);
  const transaction = async (tx: Prisma.TransactionClient) => {
    if (opened) await lockShortAccount(tx, opened, lessonId, task.id);
    if (written) {
      const [row] = await tx.$queryRaw<{ live: Prisma.JsonValue }[]>`
        SELECT "live" FROM "LessonInstance" WHERE id = ${lessonId} FOR UPDATE
      `;
      const work = readWritingWork(row?.live);
      if (work.exercises[task.id]?.state) {
        const conflict = () => NextResponse.json({ ok: false, error: "homework revision" }, { status: 409 });
        if (!resume) return conflict();
        const lesson = await tx.lessonInstance.findUnique({ where: { id: lessonId },
          select: { studentId: true, templateId: true, homework: true } });
        if (!lesson?.homework || lesson.studentId !== resume.studentId || !isAssignedHomeworkTask(resume.task,
          classroomHomework(lesson.homework, row.live, lesson.templateId))) return conflict();
        const current = await tx.answer.findUnique({ where: { lessonInstanceId_taskId_studentId: {
          lessonInstanceId: lessonId, studentId: resume.studentId, taskId: task.id,
        } } });
        const resumed = unfinishedReview(resume.task, work.exercises[task.id], current ?? undefined);
        if (!current || !resumed) return conflict();
        // Archive the former review and save the first new answer under the same lesson lock.
        work.exercises[task.id] = resumed;
        work.version++;
        await tx.lessonInstance.update({ where: { id: lessonId }, data: {
          live: json({ ...(row.live as object), [writingLiveKey]: work }),
        } });
        await tx.answer.update({ where: { id: current.id },
          data: { teacherReview: Prisma.DbNull, shownToStudent: false, status: "DRAFT" } });
      }
    }
    const result = await run(tx, defer);
    // A rejected write must also roll back any provisional reopening of a partial legacy review.
    if (!result.ok) throw result;
    return result;
  };
  let response: NextResponse;
  try {
    response = written || useTransaction ? await db.$transaction(transaction) : await run(db, defer);
  } catch (error) {
    if (error instanceof NextResponse) return error;
    throw error;
  }
  for (const effect of effects) await effect();
  return response;
}

/** Builder locks Task rows exclusively before checking historical use. These
 * shared locks make answer/assignment creation win or observe the new card,
 * never create a new historical reference to an already removed card.
 * Existing classroom transactions take their LessonInstance locks first.
 */
async function lockClassTaskReferences(tx: Prisma.TransactionClient, ids: string[], teacherId: string) {
  const unique = [...new Set(ids)].sort();
  if (!unique.length) return false;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT t.id FROM "Task" t
    JOIN "LessonTemplate" l ON l.id = t."templateId"
    JOIN "Unit" u ON u.id = l."unitId"
    JOIN "Course" c ON c.id = u."courseId"
    WHERE t.id IN (${Prisma.join(unique)}) AND c."teacherId" = ${teacherId}
    ORDER BY t.id FOR SHARE OF t
  `;
  return rows.length === unique.length;
}

function sameClassTaskRevision(a: Task, b: Task) {
  const keyOptions = (options: unknown) => {
    const { tags: _tags, ...rest } = (options && typeof options === "object" ? options : {}) as Record<string, unknown>;
    return rest;
  };
  return a.id === b.id && a.type === b.type && a.title === b.title && a.content === b.content &&
    a.templateId === b.templateId && a.section === b.section && a.rubricId === b.rubricId &&
    a.hidden === b.hidden && isDeepStrictEqual(keyOptions(a.options), keyOptions(b.options));
}

type Board = { pages: Record<string, unknown>[][] };
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.slice(0, max) : "");
const bad = (m = "bad") => NextResponse.json({ ok: false, error: m }, { status: 400 });

function homeworkDay(at: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(at);
}

async function saveHomeworkIssues(
  tx: Prisma.TransactionClient, lesson: { id: string; live: Prisma.JsonValue; templateId: string | null },
  existing: string[], added: string[], at: Date, day: string, newBatch: boolean, dueAt: Date | null,
) {
  const before = readHomeworkBatches(lesson.live);
  // Do not blend today's second material with the previous material's issue.
  // Existing IDs are still authoritative, even if a teacher later switches
  // back to a previously used template.
  const latest = before[0];
  const differentMaterial = latest?.taskIds.length && added.length && lesson.templateId
    ? !!await tx.task.findFirst({ where: { id: { in: latest.taskIds }, templateId: { not: lesson.templateId } }, select: { id: true } })
    : false;
  const batches = recordHomeworkIssue(before, existing, added, at, day, newBatch || !!differentMaterial || batchAlreadyFinished(lesson.live));
  const fresh = added.filter(id => !existing.includes(id) && !before.some(b => b.taskIds.includes(id)));
  const live = batches === before ? json(lesson.live ?? {}) : json({ ...(lesson.live as object), [homeworkBatchKey]: batches,
    [milestonesKey]: markActivity(lesson.live, fresh, ["issued"], undefined, at.getTime()) });
  const bound = priorityEnabled() && added.length ? bindPreparedPriorities(live, added, dueAt) : live;
  if (batches !== before || bound !== live)
    await tx.lessonInstance.update({ where: { id: lesson.id }, data: { live: bound } });
  return batches;
}

/** Все действия в классе. Тело: { type, ...данные }. Изменения сразу рассылаются участникам. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  let record: ((status: number) => void) | undefined;
  try {
    const response = await act(req, params, handler => { record = handler; });
    record?.(response.status);
    return response;
  } catch (error) {
    record?.(500);
    throw error;
  }
}

async function act(req: NextRequest, params: Promise<{ id: string }>, observe: (record: (status: number) => void) => void) {
  const started = Date.now();
  const user = await getSessionUser();
  const { id } = await params;
  if (!user) return NextResponse.json({ ok: false }, { status: 401 });
  const acc = await classAccess(id, user);
  if (!acc) return NextResponse.json({ ok: false }, { status: 403 });
  if (!(await rateLimit(`act:${user.id}`, 600, 60))) return NextResponse.json({ ok: false, error: "rate" }, { status: 429 });
  const { lesson, role, host, slot, group } = acc;
  const teacher = role === "teacher";
  const ch = `class:${host.id}`; // у группового занятия класс общий
  const body = await req.json().catch(() => null);
  if (!body || typeof body.type !== "string") return bad();
  const metric = actionSignal(body.type, body.patch);
  if (metric) observe(status => journal(host.id, user.id, role, metric, Date.now() - started, status));
  const by = user.id;
  // чей урок: ученик — свой; учитель в группе — выбранный ученик (studentId), иначе — этот урок
  const tg = role === "student" ? acc.own! : group ? slot.find((x) => x.studentId && x.studentId === str(body.studentId, 60)) ?? null : lesson;
  const slotIds = slot.map((x) => x.id);

  switch (body.type) {
    // ── ответ ученика (или учителя за ученика) по заданию
    case "hwOpened": case "hwSeen": case "hwSaveError": {
      if (teacher || !tg?.studentId) return bad();
      return db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${tg.id} FOR UPDATE`;
        const row = await tx.lessonInstance.findUnique({ where: { id: tg.id }, include: { homework: true } });
        if (!row?.homework || row.studentId !== tg.studentId || !["PLANNED","DONE"].includes(row.status)) return bad();
        const hw = classroomHomework(row.homework, row.live, row.templateId);
        const ids = homeworkTaskIds(hw).filter(id => !hw.removedTaskIds.includes(id) && (body.type !== "hwSaveError" || body.taskId === id));
        const marks = markActivity(row.live, ids, [body.type === "hwSeen" ? "seen" : body.type === "hwOpened" ? "opened" : "saveError"], row.homework.dueAt);
        if (JSON.stringify(marks) !== JSON.stringify((row.live as Prisma.JsonObject | null)?.[milestonesKey]))
          await tx.lessonInstance.update({ where: { id: row.id }, data: { live: json({ ...(row.live as object), [milestonesKey]: marks }) } });
        return NextResponse.json({ ok: true });
      });
    }
    case "hwPriority": {
      if (!teacher || !tg || body.lessonId!==tg.id || !await changePriorities(tg.id,user,body.selection,body.priority))
        return NextResponse.json({ok:false,error:"stale priority"},{status:409});
      publish(ch,"reload",{});
      publish(`homework-review:${tg.teacherId}`,"change",{});
      return NextResponse.json({ok:true});
    }
    case "hwAgain": case "hwBookmark": case "hwSubmit": {
      if (!tg?.studentId || !await homeworkAttempt(tg.id, user, {
        type: body.type, taskId: str(body.taskId, 60), generation: body.generation, value: body.value, on: body.on, priority:body.priority, version:body.version,
      })) return NextResponse.json({ ok: false }, { status: 409 });
      if (body.type === "hwSubmit" && !teacher && !body.fromPractice)
        savedPracticeStep(user.id, tg.id, body.taskId, "submit");
      if (body.type !== "hwBookmark") {
        publish(ch, "reload", {});
        publish(`homework-review:${tg.teacherId}`, "change", {});
      }
      return NextResponse.json({ ok: true });
    }
    case "answer": {
      const sid = tg?.studentId;
      if (!tg || !sid) return bad("no student");
      const taskId = str(body.taskId, 60), key = str(body.key, 40);
      if (!taskId || !key || JSON.stringify(body.value ?? null).length > 20000) return bad();
      const task = await db.task.findUnique({ where: { id: taskId } });
      if (!task) return bad("task");
      if (materialAnswerOn(task) && key === "val" &&
          (!body.value || typeof body.value !== "object" || Array.isArray(body.value) ||
            Object.keys(body.value).length !== 1 || typeof body.value["0"] !== "string")) return bad("written answer");
      const plan = task.type === "speak" && materialAnswerOn(task) && key === "val";
      const wordExample = key.startsWith("wordExample:");
      if (wordExample) {
        const index = Number(key.slice("wordExample:".length));
        const parsed = task.type === "wordset" ? parse("wordset", task.content) : null;
        const entry = parsed?.kind === "wordset" && Number.isInteger(index) ? parsed.items[index] : undefined;
        if (teacher || task.hidden || (task.options as TaskOptions | null)?.teacherOnly || !entry || wordExampleKey(index) !== key || readWordExample(body.value, entry) === undefined) return bad("example");
      }
      if (!await classTaskCanBeUsed(task, tg.id, teacher)) return bad("homework");
      const where = { lessonInstanceId_taskId_studentId: { lessonInstanceId: tg.id, taskId, studentId: sid } };
      const opened = !teacher && body.shortExposure ? { userId: user.id, exposure: body.shortExposure } : undefined;
      return withLock(`answer:${tg.id}:${taskId}`, () => withLegacyAnswer(tg.id, task, async (client, afterCommit) => {
      if (wordExample) {
        // Different fields of the same word set share one JSON answer across replicas.
        await client.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${"wordset:" + tg.id + ":" + taskId}, 0))`;
      }
      await client.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${tg.id} FOR UPDATE`;
      const materialTeacherId = tg.teacherId ?? tg.student?.teacherId;
      if (!materialTeacherId || !await lockClassTaskReferences(client, [taskId], materialTeacherId))
        return NextResponse.json({ ok: false, error: "stale task" }, { status: 409 });
      const lockedTask = await client.task.findUnique({ where: { id: taskId } });
      if (!lockedTask || !sameClassTaskRevision(task, lockedTask) || !acceptsBuilderRevision(lockedTask.options, body.taskRevision))
        return NextResponse.json({ ok: false, error: "stale task" }, { status: 409 });
      const current = await client.lessonInstance.findUniqueOrThrow({ where: { id: tg.id },
        select: { homework: true, live: true, templateId: true } });
      const assigned = !!current.homework && isAssignedHomeworkTask(task, classroomHomework(current.homework, current.live, current.templateId));
      const generation = readWritingWork(current.live).history?.[taskId]?.length ?? 0;
      if ((!assigned && (body.homework || task.section === "homework")) ||
          (body.generation ?? 0) !== generation) return bad("stale assignment");
      const prev0 = await client.answer.findUnique({ where });
      // ответа здесь ещё нет, а на прошлом занятии того же урока был — продолжаем с него (копия в это занятие)
      const carried = !assigned && task.templateId === tg.templateId && (!prev0 || isEmptyPayload(prev0.payload)) ? await carriedOne(tg.id, sid, taskId) : null;
      const prev = carried ? { ...(prev0 ?? {}), payload: carried.payload, status: carried.status } as NonNullable<typeof prev0> : prev0;
      const previousPayload = (prev?.payload ?? {}) as Prisma.JsonObject;
      if (isFreeSort(task.type) && !(teacher && key === "worked")) {
        if (teacher || key !== "place" || !Object.hasOwn(body, "expected") || !validSort(task, body.value)) return bad("placement");
        const prior = previousPayload.place;
        if (body.testRound !== testRoundToken(previousPayload) || assigned !== (body.homework === true) ||
            prev?.status === "REVIEWED" || (validSort(task, prior) && prior.finished &&
            !isDeepStrictEqual(prior, body.value))) {
          return NextResponse.json({ ok: false, error: "stale field" }, { status: 409 });
        }
      }
      const gap = typedGap(task) && ["val", "checked", "tries", "hist"].includes(key);
      const written = lessonWriting(task) && ["val", "text"].includes(key);
      const rejected = () => NextResponse.json({ ok: false, error: "answer locked",
        recovery: teacher ? previousPayload : publicLearnerAnswer(previousPayload) }, { status: 409 });
      const keys = closedKeys(task);
      // Extras must not downgrade a committed status via a different payload key.
      if ((keys || buttonTest(task)) && previousPayload.checked === true &&
          !(keys ?? ["ans"]).includes(key) && !["checked", "hist", "tries", "gnotes", "corr", "corrSent", "worked",
            "testPass", "rounds", "recording", "hwDraft", "talkFinished"].includes(key)) return rejected();
      const closed = keys && (keys.includes(key) || ["checked", "hist", "tries"].includes(key));
      if ((closed || gap || written) && (body.testRound ?? "0") !== testRoundToken(previousPayload)) return rejected();
      if ((closed || gap || written) && (prev?.status === "REVIEWED" || prev?.teacherReview || prev0?.shownToStudent)) return rejected();
      if (closed) {
        if (previousPayload.checked === true) {
          const same = key === "checked" ? body.value === true && (body.closedAnswers === undefined ||
            isDeepStrictEqual(body.closedAnswers, closedSnapshot(task, previousPayload))) :
            keys.includes(key) && isDeepStrictEqual(previousPayload[key], body.value);
          if (same) return NextResponse.json({ ok: true, status: prev?.status });
          return rejected();
        }
        if (key === "hist" || key === "tries" || (key === "checked" && (teacher || body.value !== true))) return rejected();
      }
      const checking = closed && key === "checked";
      const closedResult = checking ? checkedSnapshot(task, previousPayload, body.closedAnswers ?? closedSnapshot(task, previousPayload)) : null;
      if (checking && !closedResult) return bad("closed answers");
      if (written && prev) {
        const work = readWritingWork(current.live);
        const saved = await writingLock(client, materialTeacherId,
          { lessonInstanceId: tg.id, studentId: sid, taskId }, task, prev, assigned, generation, work.exercises[taskId]?.attempts?.length ?? 0);
        const next = writingValues(task, { ...previousPayload, [key]: body.value });
        const criteria = Object.keys(currentEge38Publications(work, task, prev0 ?? undefined));
        if ([...saved.locked, ...criteria].some(k => saved.values[k] !== next[k])) return rejected();
        if (isDeepStrictEqual(previousPayload[key], body.value))
          return NextResponse.json({ ok: true, status: prev.status, hwDraft: !!previousPayload.hwDraft });
      }
      const checkedGap = gap && (key === "val" || key === "checked")
        ? gapChange(task, previousPayload, key, body.value, body, teacher) : null;
      if (gap && !checkedGap) return rejected();
      // A late duplicate Check or identical autosave must not replace a
      // pre-atomic snapshot with two empty attempt maps or change its status.
      if (checkedGap && previousPayload.checked === true && checkedGap.checked)
        return NextResponse.json({ ok: true, status: prev?.status });
      // Reject delayed autosaves and repeated Check requests across Reset mistakes.
      const gapResult = checkedGap && key === "checked" && body.value === false
        ? { ...checkedGap, testPass: randomUUID() } : checkedGap;
      // A checked multiple-choice test is a committed result, not a mutable draft.
      // Old clients may still send checked=true without a snapshot; our newer client
      // sends the exact selected options in the same transaction. The pass token
      // also prevents delayed autosaves crossing a deliberate full retry.
      const test = buttonTest(task);
      const testChoices = test && key === "checked" && body.value === true && Object.hasOwn(body, "testAnswers");
      if (test && ["ans", "checked", "tries", "hist"].includes(key)) {
        if (prev?.status === "REVIEWED" || prev?.teacherReview || prev0?.shownToStudent) return rejected();
        const conflict = (error: string) => NextResponse.json({ ok: false, error,
          testResult: testRecoveryFields(previousPayload, teacher) }, { status: 409 });
        if ((Object.hasOwn(body, "testRound") || typeof previousPayload.testPass === "string") && body.testRound !== testRoundToken(previousPayload)) return conflict("test attempt changed");
        if (testChoices && (!validTestSelections(task, body.testAnswers) || JSON.stringify(body.testAnswers).length > 20000)) return bad("test answers");
        if (previousPayload.checked === true) {
          const unchanged = key === "ans" ? isDeepStrictEqual(previousPayload.ans ?? {}, body.value) :
            key === "checked" && body.value === true && (!testChoices || isDeepStrictEqual(previousPayload.ans ?? {}, body.testAnswers));
          // Repeated network requests must not change the result or its review status.
          if (unchanged) return NextResponse.json({ ok: true, status: prev?.status, hwDraft: !!previousPayload.hwDraft });
          return conflict("test locked");
        }
        if (key === "ans" && !validTestSelections(task, body.value)) return bad("test answers");
        if (key === "checked" && body.value !== true) return bad("test check");
      }
      if ((assigned || isFreeSort(task.type)) && !teacher && Object.hasOwn(body,"expected") &&
          !isDeepStrictEqual(previousPayload[key] ?? null,body.expected) &&
          !isDeepStrictEqual(previousPayload[key] ?? null,body.value ?? null)) {
        return NextResponse.json({ok:false,error:"stale field"},{status:409});
      }
      if (key === "rec" && body.value && typeof body.value === "object" && !Array.isArray(body.value) &&
          typeof previousPayload.recording === "string") {
        const rec = body.value as { recording?: unknown };
        if (rec.recording == null || rec.recording === "") rec.recording = previousPayload.recording;
        else if (rec.recording !== previousPayload.recording) return bad("stale recording");
      }
      const payload: Prisma.JsonObject = { ...previousPayload, [key]: body.value ?? null,
        ...closedResult, ...gapResult, ...(testChoices ? { ans: body.testAnswers } : {}) };
      const teacherCheck = materialWriting(task) || ["essay", "open", "record", "transform", "translate"].includes(task.type)
        || (task.type === "image" && (task.options as TaskOptions | null)?.answer === true);
      // комментарии учителя к полям (gnotes) — не ответ ученика: статус не меняется
      // комментарии и исправленная версия от учителя (gnotes, corr, corrSent) — не ответ ученика; ученик их не пишет
      // «проработали» (worked) — отметка учителя в уроке, тоже не ответ ученика
      if (["gnotes", "corr", "corrSent", "worked"].includes(key) && !teacher) return bad("teacher only");
      if (key === "talkFinished" || key === "rounds" || key === "recording" || key === "hwDraft" || key === "testPass" || key === "gapRule") return bad(key);
      const teacherNote = ["gnotes", "corr", "corrSent", "worked"].includes(key);
      const explicit = assigned && submissionRequired(task.type, task.options) && !teacherNote && !teacher;
      const speechAnswerEdit = explicit && key === "rec" && (task.type === "record" || (task.type === "speak" && !(task.options as TaskOptions | null)?.aiTalk));
      const returned = (prev?.teacherReview as { ok?: boolean } | null)?.ok === false;
      if (explicit && previousPayload.talkFinished === true) return bad("reviewed");
      // A returned speaking answer can be replaced with typed text, the same way a new recording replaces it.
      if (explicit && prev?.status === "REVIEWED" && !(speechAnswerEdit && returned && payload.recording == null)) return bad("reviewed");
      const typedSpeech = speechAnswerEdit && payload.recording == null && !!speechAnswerSource(payload);
      if (explicit && !["record", "speak"].includes(task.type)) payload.hwDraft = true;
      if (typedSpeech) payload.hwDraft = true;
      const returnedSpeech = typedSpeech && returned;
      const writing = !teacherNote && !prev?.teacherReview && isHomeworkArrow(task.type) ? readWritingWork(current.live) : null;
      if (writing && key === "val") {
        // Keep the thread, but a correction for the previous wording cannot grade a new answer.
        let changed = false;
        for (const [row, thread] of Object.entries(writing.discussions?.[taskId] ?? {})) {
          if (row === "exercise" || !currentCorrection(thread) ||
              (previousPayload.val as Prisma.JsonObject | null)?.[row] === (payload.val as Prisma.JsonObject | null)?.[row]) continue;
          thread.attemptStart = thread.messages.length;
          changed = true;
        }
        if (changed) await client.lessonInstance.update({ where: { id: tg.id },
          data: { live: json({ ...(current.live as object), [writingLiveKey]: writing }) } });
      }
      const arrowStatus = writing ? reviewedArrowStatus(task, payload, writing) : null;
      const status = isFreeSort(task.type) && key === "place"
        ? (body.value.finished ? "SUBMITTED" : "DRAFT") : plan ? prev?.status ?? "DRAFT" : explicit && payload.hwDraft ? "DRAFT" :
        explicit && key === "rec" && prev?.status === "NEEDS_REVIEW" ? prev.status : arrowStatus ?? (teacherNote ? prev?.status ?? "DRAFT" : (assigned && checkedHomework(task, payload)) || (key === "checked" && body.value)
        ? (teacherCheck ? "NEEDS_REVIEW" : "AUTO_CHECKED") : prev?.status === "REVIEWED" ? "REVIEWED" : teacherCheck ? "NEEDS_REVIEW" : "SUBMITTED");
      await client.answer.upsert({ where, create: { lessonInstanceId: tg.id, taskId, studentId: sid, payload: json(payload), status }, update: {
        payload: json(payload), status, ...(returnedSpeech ? { teacherReview: Prisma.DbNull, shownToStudent: false } : {}),
      } });
      if (assigned && !teacher && ["val","found","fix","sel","ans","link","place","built","ord","cell","text","talk","checked"].includes(key)
          && (key !== "talk" || Array.isArray(body.value) && body.value.at(-1)?.role === "user")
          && !isDeepStrictEqual(previousPayload[key] ?? null, payload[key] ?? null)) {
        const s = describeHomework(task,payload);
        if (key === "checked" && body.value === false && previousPayload.checked === true) {
          await recordHomeworkActions(client, tg.id, [{ exerciseId: taskId, action: "saved", reopen: true }]);
        } else if (s.filled || s.phase === "completed" || s.phase === "incomplete" || s.phase === "ready") {
          const at = Date.now();
          const marks = markActivity(current.live, [taskId], ["started", "lastAction",
            ...(!s.missing.length ? ["filled" as const] : []),
            ...(s.phase === "completed" ? ["completed" as const] : [])], current.homework?.dueAt, at);
          if (s.phase === "completed" && !s.skipped && !body.fromPractice && !homeworkTaskDone(task, previousPayload))
            afterCommit(() => savedPracticeStep(user.id, tg.id, taskId, "autoSave", at));
          const batch = readHomeworkBatches(current.live).find(b => b.taskIds.includes(taskId))?.id;
          afterCommit(() => capturePlanAction(db, user, sid, tg.id, taskId, at, batch).catch(() => undefined));
          await recordHomeworkActions(client, tg.id, learnerSignals(s, key === "checked" && checkedHomework(task, payload), at, task, payload), opened);
          await client.$executeRaw`UPDATE "LessonInstance" SET live = jsonb_set(coalesce(nullif(live,'null'::jsonb),'{}'::jsonb), '{homeworkMilestonesV1}', ${JSON.stringify(marks)}::jsonb) WHERE id = ${tg.id}`;
        }
      }
      const writingChanged = writtenExercise(task) && (key === "text" || key === "val") &&
        JSON.stringify(previousPayload[key]) !== JSON.stringify(payload[key]);
      const transcriptChanged = key === "rec" && (task.type === "record" || (task.type === "speak" && !(task.options as TaskOptions | null)?.aiTalk)) &&
        speechAnswerSource(previousPayload)?.fingerprint !== speechAnswerSource(payload)?.fingerprint;
      afterCommit(() => publish(ch, "answer", { taskId, key, value: body.value ?? null, by, sid, hwDraft: !!payload.hwDraft,
        ...(test || isFreeSort(task.type) || closed || gap || written ? { testRound: testRoundToken(previousPayload) } : {}),
        ...(gapResult ? { gapResult } : {}),
        ...(closedResult ? { closedResult } : {}),
        ...(testChoices ? { testAnswers: payload.ans } : {}),
        ...(writingChanged || transcriptChanged ? { writingChangedAt: Date.now() } : {}) }));
      const reviewer = tg.teacherId;
      if (assigned && reviewer && (prev?.status !== status ||
        homeworkTaskDone(task, prev?.payload) !== homeworkTaskDone(task, payload))) {
        afterCommit(() => publish(`homework-review:${reviewer}`, "change", {}));
      }
      // учитель отправил исправленную версию — ученику уведомление (один раз на задание)
      const studentUserId = tg.student?.userId;
      if (key === "corrSent" && teacher && studentUserId) afterCommit(async () => {
        const su = await db.user.findUnique({ where: { id: studentUserId }, select: { lang: true } });
        await notify({ userId: studentUserId, kind: "feedback", title: su?.lang === "EN" ? "Your teacher has checked your work" : "Преподаватель проверил твою работу", action: "review", link: `/class/${tg.id}`, dedupe: `corr:${tg.id}:${taskId}` });
      });
      return NextResponse.json({ ok: true, status, hwDraft: !!payload.hwDraft, gapResult, closedResult });
      }, true, !teacher && (task.type === "essay" ? key === "text" && typeof body.value === "string"
        : key === "val" && body.value && typeof body.value === "object" && !Array.isArray(body.value) &&
          Object.values(body.value).every((v) => typeof v === "string")) ? { studentId: sid, task } : undefined, opened));
    }
    // ── общие заметки урока ученика: пишут и ученик, и учитель; у каждого ученика группы — свои
    case "snote":
    case "note": {
      // A new login in a second tab must not redirect a buffered write.
      if (body.actorId !== undefined && body.actorId !== by) return bad("session");
      const broadcast = teacher && body.type === "note";
      const target = broadcast ? host : tg;
      if (!target || (!broadcast && !target.studentId)) return bad("student");
      const text = str(body.text, body.type === "note" ? 4000 : 6000);
      const field = broadcast ? "note" : "studentNote";
      // Compare and write in ONE statement. A delayed retry must not replace
      // someone else's work. Older open clients can still omit the base.
      const base = typeof body.base === "string" ? body.base : undefined;
      const result = await db.$transaction(async tx => {
        const changed = await tx.lessonInstance.updateMany({
          where: { id: target.id, ...(base === undefined ? {} : base ? { [field]: base } : { OR: [{ [field]: null }, { [field]: "" }] }) },
          data: { [field]: text || null },
        });
        if (!changed.count) {
          const row = await tx.lessonInstance.findUniqueOrThrow({ where: { id: target.id }, select: { note: true, studentNote: true } });
          return { current: row[field] ?? "" };
        }
        if (broadcast && slotIds.length > 1)
          await tx.lessonInstance.updateMany({ where: { id: { in: slotIds, not: host.id } }, data: { note: text || null } });
        return null;
      });
      if (result && result.current !== text) return NextResponse.json({ ok: false, ...result }, { status: 409 });
      if (!result) {
        if (broadcast) publish(ch, "note", { who: role, text, by });
        else publish(ch, "snote", { sid: target.studentId, text, by });
      }
      return NextResponse.json({ ok: true });
    }
    // ── «Сбросить ответы» задания: одному ученику (studentId) или всем ученикам занятия
    case "reset": {
      if (!teacher) return bad("teacher only");
      const taskId = str(body.taskId, 60);
      if (!taskId) return bad();
      const who = str(body.studentId, 60) || null;
      const ids = who ? slot.filter((x) => x.studentId === who).map((x) => x.id) : slotIds;
      if (!ids.length) return bad("student");
      const reset = await db.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ live: Prisma.JsonValue }[]>`
          SELECT "live" FROM "LessonInstance" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE
        `;
        if (rows.some(({ live }) => readWritingWork(live).exercises[taskId]?.state)) return false;
        if (!await lockClassTaskReferences(tx, [taskId], user.id)) return false;
        const task = await tx.task.findUnique({ where: { id: taskId } });
        const lessons = await tx.lessonInstance.findMany({ where: { id: { in: ids } }, include: { homework: true } });
        if (!task || isArchivedMaterial(task.section) || lessons.some((item) => item.homework && (isAssignedHomeworkTask(task,
          classroomHomework(item.homework, item.live, item.templateId)) ||
          readHomeworkBatches(item.live).some((batch) => batch.taskIds.includes(taskId))))) return false;
        // The group-wide legacy reset deletes answers. Checked tests must use
        // the individual retry path, which keeps every previous pass intact.
        if ((buttonTest(task) || isFreeSort(task.type) || closedKeys(task) || typedGap(task) || lessonWriting(task)) && await tx.answer.count({ where: { lessonInstanceId: { in: ids }, taskId } })) return false;
        await tx.answer.deleteMany({ where: { lessonInstanceId: { in: ids }, taskId } });
        for (const id of ids) await resetDifficulty(tx, user.id, id, taskId);
        return true;
      });
      if (!reset) return NextResponse.json({ ok: false, error: "homework revision" }, { status: 409 });
      publish(ch, "reset", { taskId, sid: who ?? (group ? null : lesson.studentId), writingChangedAt: Date.now() });
      return NextResponse.json({ ok: true });
    }
    // ── активное время ученика над заданиями (клиент шлёт раз в минуту): во время урока по расписанию — lessonMs, иначе — hwMs
    case "tick": {
      if (teacher || !tg?.studentId) return NextResponse.json({ ok: true });
      const items = (body.items && typeof body.items === "object" ? body.items : {}) as Record<string, unknown>;
      const ids = Object.keys(items).slice(0, 30);
      if (!ids.length) return NextResponse.json({ ok: true });
      const [tasks, current] = await Promise.all([
        db.task.findMany({ where: { id: { in: ids }, template: { unit: { course: { teacherId: tg.teacherId ?? "" } } } } }),
        loadClassTaskAssignment(tg.id),
      ]);
      if (!current) return NextResponse.json({ ok: true });
      const allowed = await Promise.all(tasks.map(async (task) => await canUseAssignedTask(task, current, false) ? task.id : null));
      const ok = new Set(allowed);
      const lessonNow = await inLessonNow([tg.studentId]);
      for (const taskId of ids) {
        const ms = Math.round(Number(items[taskId]));
        if (!ok.has(taskId) || !(ms > 0)) continue;
        const add = Math.min(ms, 120_000); // не больше 2 минут за раз
        const where = { lessonInstanceId_taskId_studentId: { lessonInstanceId: tg.id, taskId, studentId: tg.studentId } };
        await db.answer.upsert({ where, create: { lessonInstanceId: tg.id, taskId, studentId: tg.studentId, payload: {}, status: "DRAFT", ...(lessonNow ? { lessonMs: add } : { hwMs: add }) }, update: lessonNow ? { lessonMs: { increment: add } } : { hwMs: { increment: add } } });
      }
      return NextResponse.json({ ok: true });
    }
    // ── «Решить заново»: ученик (или учитель за него) начинает задание с чистого листа; прошлые ответы не теряются —
    //    уходят в «попытки» (rounds), учитель видит, что было до сброса. Комментарии и исправления учителя остаются.
    case "retry": {
      const sid = tg?.studentId;
      if (!tg || !sid) return bad("no student");
      const taskId = str(body.taskId, 60);
      if (!taskId) return bad();
      const task = await db.task.findUnique({ where: { id: taskId } });
      if (!task || !await classTaskCanBeUsed(task, tg.id, teacher)) return bad("task");
      const where = { lessonInstanceId_taskId_studentId: { lessonInstanceId: tg.id, taskId, studentId: sid } };
      return withLock(`answer:${tg.id}:${taskId}`, () => withLegacyAnswer(tg.id, task, async (client, afterCommit) => {
        await client.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${tg.id} FOR UPDATE`;
        const materialTeacherId = tg.teacherId ?? tg.student?.teacherId;
        if (!materialTeacherId || !await lockClassTaskReferences(client, [taskId], materialTeacherId))
          return NextResponse.json({ ok: false, error: "stale task" }, { status: 409 });
        const lockedTask = await client.task.findUnique({ where: { id: taskId } });
        if (!lockedTask || !sameClassTaskRevision(task, lockedTask) || !acceptsBuilderRevision(lockedTask.options, body.taskRevision))
          return NextResponse.json({ ok: false, error: "stale task" }, { status: 409 });
        const current = await client.lessonInstance.findUniqueOrThrow({ where: { id: tg.id }, include: { homework: true } });
        if (current.homework && (isAssignedHomeworkTask(task, classroomHomework(current.homework, current.live, current.templateId)) ||
            readHomeworkBatches(current.live).some((batch) => batch.taskIds.includes(taskId)))) return bad("assigned");
        // A group displays the host's material, including legacy slots whose
        // individual member rows don't yet carry that same template. The
        // current member lock also excludes a concurrent group re-pin.
        const pinnedTemplate = group ? (await client.lessonInstance.findUnique({
          where: { id: host.id }, select: { templateId: true },
        }))?.templateId : current.templateId;
        if (pinnedTemplate !== task.templateId || (body.generation ?? 0) !== (readWritingWork(current.live).history?.[taskId]?.length ?? 0))
          return NextResponse.json({ ok: false, error: "stale task" }, { status: 409 });
        const prev0 = await client.answer.findUnique({ where });
        const carried = task.templateId === tg.templateId && (!prev0 || isEmptyPayload(prev0.payload)) ? await carriedOne(tg.id, sid, taskId) : null;
        const prev = carried ? { payload: carried.payload } : prev0;
        const p = ((prev?.payload as Record<string, unknown>) ?? {});
        const test = buttonTest(task);
        if (isFreeSort(task.type) && (body.testRound !== testRoundToken(p) ||
            (carried?.status ?? prev0?.status) === "REVIEWED" || prev0?.teacherReview || prev0?.aiDraft))
          return NextResponse.json({ ok: false, error: "stale field" }, { status: 409 });
        if (test && (Object.hasOwn(body, "testRound") || typeof p.testPass === "string") && body.testRound !== testRoundToken(p))
          return NextResponse.json({ ok: false, error: "test attempt changed", testResult: testRecoveryFields(p, teacher) }, { status: 409 });
        const protectedTask = test || !!closedKeys(task) || typedGap(task) || lessonWriting(task);
        if (lessonWriting(task) && !teacher) return bad("teacher only");
        if (protectedTask && !test && (body.testRound ?? "0") !== testRoundToken(p))
          return NextResponse.json({ ok: false, error: "attempt changed" }, { status: 409 });
        // A published review belongs to that historical work. Do not copy
        // private review metadata into student-visible rounds or clear it.
        if (protectedTask && ((carried?.status ?? prev0?.status) === "REVIEWED" || carried?.teacherReview || prev0?.teacherReview || prev0?.shownToStudent || prev0?.aiDraft))
          return NextResponse.json({ ok: false, error: "reviewed test" }, { status: 409 });
        const annotation = lessonWriting(task) ? await writingLock(client, materialTeacherId,
          { lessonInstanceId: tg.id, studentId: sid, taskId }, task, prev, false, body.generation ?? 0, 0) : null;
        const KEEP = protectedTask ? (test ? ["rounds", "testPass"] : ["rounds"]) : ["rounds", "gnotes", "corr", "corrSent"];
        const snap = Object.fromEntries(Object.entries(p).filter(([k]) => !KEEP.includes(k)));
        if (!prev || !Object.keys(snap).length) return NextResponse.json({ ok: true, ...(test ? { testResult: testRecoveryFields(p, teacher) } : {}) });
        const priorRounds = Array.isArray(p.rounds) ? p.rounds : [];
        const result = protectedTask && p.checked === true
          ? progressOf({ ...task, type: task.type as TaskType, options: (task.options ?? {}) as TaskOptions }, p) : undefined;
        const allRounds = [...priorRounds, { at: new Date().toISOString(), by: teacher ? "teacher" : "student", p: snap,
          ...(result ? { result, status: carried?.status ?? prev0?.status } : {}),
          ...(annotation?.locked.length ? { lessonReviewId: annotation.id } : {}) }];
        const rounds = protectedTask || isFreeSort(task.type) ? allRounds : allRounds.slice(-10);
        const payload = { ...Object.fromEntries(Object.entries(p).filter(([k]) => KEEP.includes(k) && k !== "rounds")), rounds,
          ...(protectedTask ? { testPass: randomUUID() } : {}) };
        await client.answer.upsert({ where, create: { lessonInstanceId: tg.id, taskId, studentId: sid, payload: json(payload), status: "DRAFT" }, update: { payload: json(payload), status: "DRAFT", ...(lessonWriting(task) ? { attempts: { increment: 1 } } : {}), teacherReview: Prisma.DbNull, shownToStudent: false } });
        afterCommit(() => publish(ch, "retry", { taskId, sid, payload, by, taskRevision: body.taskRevision, generation: body.generation ?? 0, writingChangedAt: Date.now() }));
        return NextResponse.json({ ok: true, retryResult: teacher ? payload : publicLearnerAnswer(payload),
          ...(test ? { testResult: testRecoveryFields(payload, teacher) } : {}) });
      }, true));
    }
    case "startLessonSession": case "endLessonSession": case "nextLessonSession": {
      if (!teacher || !meetingAvailable(lesson) || body.preview || req.nextUrl.searchParams.has("preview") ||
        (req.headers.get("referer")?.split("?")[1] && new URLSearchParams(req.headers.get("referer")!.split("?")[1]).get("preview") === "student"))
        return bad("teacher only");
      const action = body.type === "endLessonSession" ? "end" : body.type === "nextLessonSession" ? "next" : "start";
      const sequence = action === "start" && body.sequence === undefined ? 0 : body.sequence;
      if (!Number.isSafeInteger(sequence) || sequence < 0 || !Number.isSafeInteger(body.startsAt) ||
          (body.revision !== null && (typeof body.revision !== "string" || body.revision.length !== 36))) return bad("version");
      const meeting = await transitionMeeting(user, host, { startsAt:body.startsAt, revision:body.revision, sequence }, action);
      return meeting ? NextResponse.json({ ok:true, meeting }) : NextResponse.json({ ok:false }, { status:409 });
    }
    case "classPosition": {
      if (teacher) return bad();
      const position = classLocation(body.location);
      if (!position || body.templateId !== host.templateId) return bad();
      publish(ch, "classPosition", { ...position, by, templateId: host.templateId });
      return NextResponse.json({ ok: true });
    }
    case "classNavigate": {
      if (!teacher) return bad();
      const destination = classLocation(body.location);
      if (!destination) return bad();
      return withLock(`live:${host.id}`, async () => {
        const patch = await db.$transaction(async (tx) => {
          const [current] = await tx.$queryRaw<{ live: Prisma.JsonValue; templateId: string | null }[]>`
            SELECT "live", "templateId" FROM "LessonInstance" WHERE id = ${host.id} FOR UPDATE
          `;
          if (!current || body.templateId !== current.templateId) return null;
          if (destination.tab === "lesson") {
            if (!current.templateId) return null;
            const template = await tx.lessonTemplate.findUnique({ where: { id: current.templateId }, select: { sections: true } });
            const sections = Array.isArray(template?.sections) ? template.sections as { id?: string }[] : [];
            const ids = sections.flatMap((section) => section?.id ? [section.id] : []);
            if (destination.rubricId === null ? ids.length : !ids.includes(destination.rubricId)) return null;
          }
          const previous = (current.live ?? {}) as LiveState;
          if (body.pinnedAt !== undefined && body.pinnedAt !== (previous.templatePinnedAt ?? 0)) return null;
          const classNavigation = { ...destination, templateId: current.templateId, pinnedAt: previous.templatePinnedAt ?? 0,
            at: Math.max(Date.now(), navigationTime(previous) + 1, (previous.templatePinnedAt ?? 0) + 1) };
          // Keep the older live fields for browsers that predate the one-shot classroom command.
          const patch = { classNavigation, spotlight: null, tab: destination.tab,
            ...(destination.tab === "lesson" ? { rubricId: destination.rubricId } : {}) };
          await tx.lessonInstance.update({ where: { id: host.id }, data: { live: json({ ...previous, ...patch }) } });
          return patch;
        });
        if (!patch) return bad("stale destination");
        publish(ch, "live", patch);
        return NextResponse.json({ ok: true, delivery: announce(acc, patch.classNavigation.at, patch.classNavigation.templateId) });
      });
    }
    // ── состояние урока: рубрика, «показать ученику», скрытые, таймер, доска…
    case "live": {
      if (!teacher) return bad("teacher only");
      const patch = (body.patch ?? {}) as LiveState;
      const allowed: (keyof LiveState)[] = ["rubricId", "spotlight", "hidden", "follow", "lockBoard", "page", "timer", "tab", "scriptOpen", "marks", "marksShown", "hwErr", "contextTranslation"];
      const clean = Object.fromEntries(Object.entries(patch).filter(([k, v]) =>
        allowed.includes(k as keyof LiveState) && ((k !== "contextTranslation" && k !== "hwErr") || typeof v === "boolean")));
      if (JSON.stringify(clean).length > 60000) return bad("big");
      if ("spotlight" in clean && patch.spotlight !== null &&
        (typeof patch.spotlight?.taskId !== "string" || !/^[A-Za-z0-9_-]{1,60}$/.test(patch.spotlight.taskId))) return bad();
      return withLock(`live:${host.id}`, async () => {
        const saved = await db.$transaction(async (tx) => {
          const [fresh] = await tx.$queryRaw<{ live: Prisma.JsonValue; startedAt: Date | null; templateId: string | null }[]>`
            SELECT "live", "startedAt", "templateId" FROM "LessonInstance" WHERE "id" = ${host.id} FOR UPDATE
          `;
          if (!fresh) throw new Error("lesson not found");
          const previous = (fresh.live ?? {}) as LiveState;
          if (patch.spotlight) {
            if (body.pinnedAt !== undefined &&
                (body.pinnedAt !== (previous.templatePinnedAt ?? 0) || body.templateId !== fresh.templateId)) return false;
            const position = classLocation(patch);
            clean.spotlight = {
              taskId: patch.spotlight.taskId, templateId: fresh.templateId, pinnedAt: previous.templatePinnedAt ?? 0,
              at: Math.max(Date.now(), navigationTime(previous) + 1, (previous.templatePinnedAt ?? 0) + 1),
              ...(position?.tab === "lesson" || position?.tab === "homework" ? { tab: position.tab, rubricId: position.rubricId } : {}),
            };
          }
          if ("hwErr" in clean) clean.hwErrAt = Math.max(Date.now(), (previous.hwErrAt ?? 0) + 1);
          const live = { ...previous, ...clean };
          const startsLesson = Object.keys(clean).some((key) => key !== "hwErr" && key !== "hwErrAt");
          await tx.lessonInstance.update({
            where: { id: host.id },
            data: { live: json(live), ...(startsLesson ? { startedAt: fresh.startedAt ?? new Date() } : {}) },
          });
          return true;
        });
        if (!saved) return bad("stale spotlight");
        publish(ch, "live", clean);
        const spot = (clean as LiveState).spotlight;
        return NextResponse.json({ ok: true, delivery: spot ? announce(acc, spot.at, spot.templateId ?? null) : undefined });
      });
    }
    case "hwGroupPriority": {
      const result = await changeHomeworkPriority(id, user, body);
      if (result.status !== 200) return NextResponse.json({ ok: false }, { status: result.status });
      publish(ch, "reload", {});
      publish(`homework-review:${user.id}`, "change", {});
      return NextResponse.json({ ok: true });
    }
    // ── задание урока → в домашку (и обратно)
    case "hw": case "hwRemove": {
      if (!teacher) return bad("teacher only");
      const list = [...new Set((Array.isArray(body.ids) ? (body.ids as unknown[]).slice(0, 100).map((x) => str(x, 60)) : [str(body.taskId, 60)]).filter(Boolean))];
      if (!list.length || (body.type === "hw" && typeof body.on !== "boolean")) return bad();
      const on = body.type === "hw" && body.on === true;
      const recipients = body.recipient === undefined ? slotIds :
        group ? slot.filter((member) => member.studentId && member.studentId === body.recipient).map(({ id }) => id) : [];
      if (!recipients.length) return bad("recipient");
      return withLessonLifecycleLock(user.id, host, async () => {
        const assignment = await db.$transaction(async (tx) => {
          await restoreArchivedHomework(tx, slotIds);
          // restoreArchivedHomework has locked every member in id order.
          const fresh = await tx.lessonInstance.findFirst({
            where:{ id:host.id, teacherId:user.id }, select:{ templateId:true },
          });
          if (!fresh) return null;
          const [previous, participants] = await Promise.all([
            tx.homework.findMany({ where: { lessonInstanceId: { in: slotIds } } }),
            tx.lessonInstance.findMany({
              where: { teacherId: user.id, slotId: host.slotId, ...(host.slotId ? {} : {id: host.id}) },
              select: { id: true, live: true, studentId: true, templateId: true, status: true, student: { select: { teacherId:true, status:true, user: { select: { id: true, lang: true } } } } },
            }),
          ]);
          const versioned = participants.filter(p => p.studentId);
          if (participants.length !== slotIds.length || participants.some(p => !slotIds.includes(p.id)) ||
            (body.versions !== undefined && (!body.versions || typeof body.versions !== "object" ||
              Object.keys(body.versions).length !== versioned.length ||
              versioned.some(p => body.versions[p.id] !== prioritySnapshot(p.live,
                previous.find(h => h.lessonInstanceId === p.id) ?? null, p.templateId, p.studentId).version)))) return "stale";
          const targets = participants.filter(p => recipients.includes(p.id));
          if (targets.some(p => p.status === "CANCELLED" || !p.student || p.student.teacherId !== user.id ||
            p.student.status === "ARCHIVED" || (body.recipient && p.studentId !== body.recipient))) return "stale";
          const assigned = new Set(previous.flatMap((row) => [...row.taskIds, ...row.extraTaskIds]));
          // Unlike Answer, assignment arrays do not have foreign keys.
          // Lock the material before writing the new id references.
          if (!await lockClassTaskReferences(tx, list, user.id)) return null;
          const tasks = (await tx.task.findMany({
            where: { id: { in: list }, template: { unit: { course: { teacherId: user.id } } } },
          })).filter((task) => (!isArchivedMaterial(task.section) && task.templateId === fresh.templateId) || (!on && assigned.has(task.id)));
          const byId = new Map(tasks.map((task) => [task.id, task]));
          if (tasks.length !== list.length || (on && tasks.some((t) => t.hidden || (t.options as { teacherOnly?: boolean } | null)?.teacherOnly))) return null;
          const ordered = list.map((taskId) => byId.get(taskId)!);
          const at = new Date();
          const day = homeworkDay(at, user.timezone);
          const newBatch = targets.some((participant) => readHomeworkBatches(participant.live)[0]?.closed);
          let current = null;
          for (const participant of targets) {
            const lid = participant.id;
            const existing = previous.find(({ lessonInstanceId }) => lessonInstanceId === lid);
            const overrides = assignmentOverrides(participant.live, existing ?? null, participant.templateId);
            const changes = group && body.recipient === undefined && body.includePersonal !== true
              ? ordered.filter(t => overrides[t.id] === undefined) : ordered;
            if (!changes.length) continue;
            const ids = changes.map(t => t.id);
            const hw = existing ?? await tx.homework.create({ data: { lessonInstanceId: lid, taskIds: [] } });
            const data = setHomeworkAssignment(hw, changes, on);
            await tx.homework.update({ where: { id: hw.id }, data });
            const batches = await saveHomeworkIssues(tx, participant,
              [...homeworkTaskIds(hw), ...changes.filter((task) => isAssignedHomeworkTask(task, hw)).map(({ id }) => id)],
              on ? ids : [], at, day, newBatch, hw.dueAt);
            if (!on || group) {
              // Preserve any batch and milestone just written by saveHomeworkIssues.
              const currentLive = (await tx.lessonInstance.findUniqueOrThrow({ where:{id:lid}, select:{live:true} })).live;
              const live = on ? currentLive : { ...(currentLive as object), [homeworkBatchKey]: batches,
                [milestonesKey]: markActivity(currentLive, ids.filter(id => changes.some(task=>task.id===id && isAssignedHomeworkTask(task,hw))), ["withdrawn"]) };
              await tx.lessonInstance.update({where:{id:lid}, data:{live: group ?
                recordAssignment(live,ids,on,body.recipient !== undefined) : json(live)}});
            }
            await syncHomeworkSeries(tx, lid, on ? at : undefined);
            const student = participant.student?.user;
            if (on && student && participant.status === "DONE" && changes.some((task) => !isAssignedHomeworkTask(task, hw))) {
              const dedupe = `hw-issued:${lid}:${day}`;
              const title = student.lang === "EN" ? "Your teacher added homework." : "Преподаватель добавил домашнее задание.";
              await tx.notification.upsert({ where: { dedupe }, update: { readAt: null, createdAt: at },
                create: { userId: student.id, title, action: "open", kind: "homework", link: `/class/${lid}?tab=homework&err=0`, dedupe } });
            }
            if (lid === lesson.id || recipients.length === 1) current = { ...data, batches };
          }
          return current ?? { skipped: true };
        });
        if (assignment === "stale") return NextResponse.json({ ok:false, error:"stale assignment" }, {status:409});
        if (!assignment) return bad("task");
        // Каждый участник перечитывает своё назначение вместе с доступным содержимым заданий.
        publish(ch, "reload", {});
        publish(`homework-review:${user.id}`, "change", {});
        return NextResponse.json({ ok: true, assignment: "skipped" in assignment ? undefined : assignment });
      });
    }
    case "hwRestore": {
      if (!teacher) return bad("teacher only");
      await withLessonLifecycleLock(user.id, host, () => db.$transaction(async (tx) => {
        await restoreArchivedHomework(tx, slotIds);
        for (const lid of slotIds) {
          const hw = await tx.homework.upsert({ where: { lessonInstanceId: lid }, create: { lessonInstanceId: lid, taskIds: [] }, update: {} });
          const row = await tx.lessonInstance.findUniqueOrThrow({where:{id:lid},select:{live:true,templateId:true}});
          const overrides = assignmentOverrides(row.live, hw, row.templateId);
          const retained = group ? hw.removedTaskIds.filter(id=>overrides[id]===false) : [];
          const restored = hw.removedTaskIds.filter(id=>!retained.includes(id));
          await tx.homework.update({ where: { id: hw.id }, data: { removedTaskIds: retained,
            taskIds: hw.taskIds.length ? [...new Set([...hw.taskIds, ...restored])] : hw.taskIds } });
          await syncHomeworkSeries(tx, lid);
        }
      }));
      publish(ch, "reload", {});
      return NextResponse.json({ ok: true });
    }
    // ── порядок заданий домашки (учитель перетащил или нажал стрелку) — всем ученикам занятия
    case "hwOrder": {
      if (!teacher) return bad("teacher only");
      const order = Array.isArray(body.order) ? (body.order as unknown[]).map((x) => str(x, 60)).filter(Boolean).slice(0, 300) : [];
      for (const lid of slotIds) await db.homework.upsert({ where: { lessonInstanceId: lid }, create: { lessonInstanceId: lid, taskIds: [], taskOrder: order }, update: { taskOrder: order } });
      publish(ch, "hw", { taskOrder: order });
      return NextResponse.json({ ok: true });
    }
    case "training": {
      if (!teacher) return bad("teacher only");
      const kind = body.kind === "review" ? "review" : "new";
      const issuedAt = new Date();
      const day = homeworkDay(issuedAt, user.timezone);
      await withLessonLifecycleLock(user.id, host, () => db.$transaction(async (tx) => {
        await restoreArchivedHomework(tx, slotIds);
        for (const lid of slotIds) {
          const hw = await tx.homework.upsert({ where: { lessonInstanceId: lid }, create: { lessonInstanceId: lid, taskIds: [] }, update: {} });
          if (body.on && !hw.wordTraining.includes(kind)) {
            const [lesson] = await tx.$queryRaw<{ live: Prisma.JsonValue }[]>`
              SELECT live FROM "LessonInstance" WHERE id = ${lid} FOR UPDATE
            `;
            const batches = recordWordPracticeIssue(readHomeworkBatches(lesson.live), kind, issuedAt, day, batchAlreadyFinished(lesson.live));
            await tx.lessonInstance.update({ where: { id: lid }, data: {
              live: json({ ...(lesson.live as object), [homeworkBatchKey]: batches }),
            } });
          }
          const wordTraining = body.on ? [...new Set([...hw.wordTraining, kind])] : hw.wordTraining.filter((x) => x !== kind);
          await tx.homework.update({ where: { id: hw.id }, data: { wordTraining } });
        }
      }));
      publish(ch, "reload", {});
      return NextResponse.json({ ok: true });
    }
    case "hwComment": {
      if (!teacher) return bad("teacher only");
      const text = str(body.text, 3000);
      for (const lid of slotIds) await db.homework.upsert({ where: { lessonInstanceId: lid }, create: { lessonInstanceId: lid, taskIds: [], teacherComment: text || null }, update: { teacherComment: text || null } });
      publish(ch, "hw", { teacherComment: text || null });
      return NextResponse.json({ ok: true });
    }
    case "imageAnnotation": {
      const parsed = imageAnnotationRequest.safeParse(body);
      const teacherId = host.teacherId;
      if (!parsed.success || !teacherId) return bad();
      const { taskId, src, edit } = parsed.data;
      const actor = { id: user.id, teacher };
      return withLock(`board:${host.id}`, async () => {
        const result = await db.$transaction(async (tx) => {
          const [current] = await tx.$queryRaw<{ board: Prisma.JsonValue; live: Prisma.JsonValue; templateId: string | null }[]>`
            SELECT "board", "live", "templateId" FROM "LessonInstance" WHERE id = ${host.id} FOR UPDATE
          `;
          if (!current?.templateId) return null;
          const live = (current.live ?? {}) as LiveState;
          if (!teacher && (live.lockBoard || live.hidden?.includes(taskId))) return null;
          if (!await lockClassTaskReferences(tx, [taskId], teacherId)) return null;
          const task = await tx.task.findFirst({
            where: { id: taskId, templateId: current.templateId, section: "lesson", hidden: false,
              template: { unit: { course: { teacherId } } } },
            select: { type: true, options: true },
          });
          const options = (task?.options ?? {}) as TaskOptions;
          if (!task || (!teacher && options.teacherOnly) || !taskPhotos({ type: task.type, options }).some((photo) => photo.src === src))
            return null;
          const changed = changeImageAnnotations(current.board, taskId, src, edit, actor);
          if (changed?.changed)
            await tx.lessonInstance.update({ where: { id: host.id }, data: {
              board: json({ ...((current.board as Board | null) ?? { pages: [[]] }), imageAnnotations: changed.annotations,
                imageAnnotationOwners: changed.owners }),
            } });
          return changed;
        });
        if (!result) return bad("image annotation");
        if (result.changed) publish(ch, "imageAnnotationsChanged", {});
        return NextResponse.json({ ok: true, layer: visibleImageLayer(result.layer, result.owners, taskId, actor) });
      });
    }
    // ── доска
    case "board": {
      if (!teacher && (host.live as LiveState)?.lockBoard) return bad("locked");
      if (body.op === "laser") { publish(ch, "board", { op: "laser", page: Number(body.page) || 0, obj: body.obj, by }); return NextResponse.json({ ok: true }); }
      return withLock(`board:${host.id}`, async () => {
      const fresh = await db.lessonInstance.findUnique({ where: { id: host.id }, select: { board: true } });
      const board = ((fresh?.board as Board) ?? { pages: [[]] });
      if (!Array.isArray(board.pages) || !board.pages.length) board.pages = [[]];
      const page = Math.max(0, Math.min(Number(body.page) || 0, 30));
      while (board.pages.length <= page) board.pages.push([]);
      const op = body.op;
      const obj = body.obj as { id?: string } | undefined;
      if (op === "add" && obj?.id) { if (JSON.stringify(obj).length > 200000) return bad("big"); board.pages[page].push(obj); }
      else if (op === "update" && obj?.id) board.pages[page] = board.pages[page].map((o) => ((o as { id: string }).id === obj.id ? { ...o, ...obj } : o));
      else if (op === "del" && obj?.id) board.pages[page] = board.pages[page].filter((o) => (o as { id: string }).id !== obj.id);
      else if (op === "clear") board.pages[page] = [];
      else if (op === "newpage") board.pages.push([]);
      else if (op !== "laser") return bad("op");
      if (op !== "laser") await db.lessonInstance.update({ where: { id: host.id }, data: { board: json(board) } });
      publish(ch, "board", { op, page, obj, by, pages: op === "newpage" ? board.pages.length : undefined });
      return NextResponse.json({ ok: true });
      });
    }
    // ── чат урока (это переписка учителя и ученика)
    case "chatRead": {
      const gid = host.groupId ?? lesson.groupId;
      if (!group || !gid) return bad("group");
      await acknowledgeChatReads(`group:${gid}`, user.id, body.ids, (sender, ids) => {
        publish(`group-chat-read:${gid}`, "chatRead", { sender, ids });
      });
      return NextResponse.json({ ok: true });
    }
    case "chat": case "chatEdit": case "chatDel": {
      // групповой урок — общий чат группы (учитель и все ученики); иначе — переписка учителя и ученика.
      // Ответ на сообщение (replyTo), правка и удаление — только своих сообщений.
      const gid = group ? host.groupId ?? lesson.groupId : null;
      if (group && !gid) return bad("no group");
      if (!group && !lesson.studentId) return bad("no student");
      const channel = group ? ch : `chat:${lesson.studentId}`;
      const out = (row: Parameters<typeof personalMessage>[0], publishChange = true) => {
        const message = personalMessage(row);
        if (publishChange) {
          publish(channel, "chat", message);
          if (!group && lesson.studentId && lesson.teacherId) {
            if (!teacher && body.type === "chat") announceStudentMessage(lesson.teacherId, lesson.studentId, lesson.student?.name ?? user.name, message.id);
            else refreshTeacherChat(lesson.teacherId);
          }
        }
        return NextResponse.json({ ok: true, message });
      };
      if (body.type === "chat") {
        const value = messageBody(body.text);
        if (!value.ok) return bad(value.error);
        const rid = str(body.replyTo, 40);
        const target = rid ? (group
          ? await db.groupMessage.findFirst({ where: { id: rid, groupId: gid! } })
          : await db.message.findFirst({ where: { id: rid, studentId: lesson.studentId! } })) : null;
        const id = messageRequestId(body.requestId);
        const common = { senderId: user.id, text: value.text, replyTo: target?.id, ...(id ? { id } : {}) };
        if (group) {
          const data = { ...common, groupId: gid! };
          if (!id) return out(await db.groupMessage.create({ data }));
          const { count } = await db.groupMessage.createMany({ data, skipDuplicates: true });
          const message = await db.groupMessage.findFirst({ where: { id, groupId: gid!, senderId: user.id } });
          return message ? out(message, count > 0) : bad("message");
        }
        const data = { ...common, studentId: lesson.studentId! };
        if (!id) return out(await db.message.create({ data }));
        const { count } = await db.message.createMany({ data, skipDuplicates: true });
        const message = await db.message.findFirst({ where: { id, studentId: lesson.studentId!, senderId: user.id } });
        return message ? out(message, count > 0) : bad("message");
      }
      const id = str(body.id, 40);
      const where = { id, senderId: user.id, deletedAt: null };
      const value = messageBody(body.text);
      if (body.type === "chatEdit" && !value.ok) return bad(value.error);
      const data = body.type === "chatDel" ? { deletedAt: new Date() }
        : value.ok ? { text: value.text, editedAt: new Date() } : {};
      if (group) {
        const scope = { id, senderId: user.id, groupId: gid! };
        await db.groupMessage.updateMany({ where: { ...where, groupId: gid! }, data });
        const row = await db.groupMessage.findFirst({ where: scope });
        return row && (body.type === "chatDel" || !row.deletedAt) ? out(row) : bad("message");
      }
      if (body.type === "chatEdit") {
        const result = await editPersonalMessage(lesson.studentId!, user.id, body.id, body.text);
        return result.ok ? out(result.row) : bad(result.error);
      }
      const scope = { id, senderId: user.id, studentId: lesson.studentId! };
      await db.message.updateMany({ where: { ...where, studentId: lesson.studentId! }, data });
      const row = await db.message.findFirst({ where: scope });
      return row && (body.type === "chatDel" || !row.deletedAt) ? out(row) : bad("message");
    }
    // ── «Мне непонятно» → вопрос учителю
    // ученик указывает учителю на задание («посмотрите сюда»): у учителя задание мигает, сверху — кто указал
    // учитель показывает на заметки урока: всем (sid пусто) или одному ученику группы — увидит только он
    case "notepoint": {
      if (!teacher) return bad();
      publish(ch, "notepoint", { sid: str(body.studentId, 60) || null });
      return NextResponse.json({ ok: true });
    }
    case "goto": {
      // учитель ведёт ученика в другой класс (разбор ошибок домашки прошлого урока и обратно); доступ проверит страница
      if (!teacher) return bad();
      const url = str(body.url, 200);
      if (!/^\/class\/[A-Za-z0-9_-]+(\?[A-Za-z0-9_=&-]*)?$/.test(url)) return bad();
      publish(ch, "goto", { url });
      return NextResponse.json({ ok: true });
    }
    case "point": {
      const taskId = str(body.taskId, 60);
      if (!taskId) return bad();
      publish(ch, "point", { taskId, by, name: user.name, where: str(body.where, 20) });
      return NextResponse.json({ ok: true });
    }
    case "question": {
      if (teacher || !lesson.studentId) return bad();
      const value = messageBody(body.text, 2000);
      if (!value.ok) return bad(value.error);
      const text = value.text;
      const taskId = str(body.taskId, 60) || null;
      const qid = str(body.qid, 60);
      const prev = qid ? await db.question.findFirst({ where: { id: qid, studentId: lesson.studentId } }) : null;
      const reqId = messageRequestId(body.requestId);
      const data = { studentId: lesson.studentId, taskId, text, askedTeacher: true, context: str(body.context, 300) || null };
      let questionId: string;
      if (prev) {
        const { count } = await db.question.updateMany({ where: { id: prev.id, askedTeacher: false }, data: { askedTeacher: true } });
        if (!count) return NextResponse.json({ ok: true });
        questionId = prev.id;
      } else if (reqId) {
        const { count } = await db.question.createMany({ data: { id: reqId, ...data }, skipDuplicates: true });
        if (!count) {
          const exists = await db.question.findFirst({ where: { id: reqId, studentId: lesson.studentId, askedTeacher: true } });
          return exists ? NextResponse.json({ ok: true }) : bad("question");
        }
        questionId = reqId;
      } else {
        questionId = (await db.question.create({ data })).id;
      }
      if (lesson.teacherId) {
        await notify({ userId: lesson.teacherId, kind: "question", title: `${user.name}: ${text.slice(0, 120)}`, action: "reply", link: `/class/${id}` }).catch(() => undefined);
      }
      publish(ch, "question", { id: questionId, taskId, text, by });
      return NextResponse.json({ ok: true });
    }
    // ── проверка учителем
    case "review": {
      const sid = tg?.studentId;
      if (!teacher || !tg || !sid) return bad();
      const taskId = str(body.taskId, 60);
      const task = await db.task.findUnique({ where: { id: taskId } });
      if (!task || !await classTaskCanBeUsed(task, tg.id, true)) return bad("task");
      if (isFreeSort(task.type)) return bad("ungraded");
      const rid = str(body.aiReviewId, 40);
      const speechReview = (task.type === "record" || task.type === "speak") && body.aiReviewId !== undefined;
      if (speechReview && (!rid || rid !== body.aiReviewId ||
          (task.type === "speak" && (task.options as { aiTalk?: unknown } | null)?.aiTalk))) return bad("review");
      return withLegacyAnswer(tg.id, task, async (client, afterCommit) => {
      const where = { lessonInstanceId_taskId_studentId: { lessonInstanceId: tg.id, taskId, studentId: sid } };
      const [current] = await client.$queryRaw<{ live: Prisma.JsonValue; templateId: string | null }[]>`
        SELECT live, "templateId" FROM "LessonInstance" WHERE id = ${tg.id} FOR UPDATE
      `;
      if (!current) return bad("lesson");
      // Do not publish a review for a task that was edited after this view
      // opened. The same lock order is used by answer writes and the Builder.
      const materialTeacherId = tg.teacherId ?? tg.student?.teacherId;
      if (!materialTeacherId || !await lockClassTaskReferences(client, [taskId], materialTeacherId))
        return NextResponse.json({ ok: false, error: "stale task" }, { status: 409 });
      const lockedTask = await client.task.findUnique({ where: { id: taskId } });
      if (!lockedTask || !sameClassTaskRevision(task, lockedTask) || !acceptsBuilderRevision(lockedTask.options, body.taskRevision))
        return NextResponse.json({ ok: false, error: "stale task" }, { status: 409 });
      const candidate = await client.answer.findUnique({ where });
      if ((candidate?.payload as { hwDraft?: boolean } | null)?.hwDraft) return bad("draft");
      if (task.type === "record" || task.type === "speak") {
        const recording = (candidate?.payload as { recording?: string } | null)?.recording ?? null;
        if ((body.generation ?? 0) !== (readWritingWork(current.live).history?.[taskId]?.length ?? 0) ||
            (body.recording !== undefined && body.recording !== recording)) return bad("stale recording");
      }
      // исправления ИИ (после правки учителем) показываются ученику вместе с отзывом
      const a = body.ai && typeof body.ai === "object" ? body.ai : null;
      const ai = a ? {
        source: str(a.source, 20000), corrected: str(a.corrected, 20000), summary: str(a.summary, 3000),
        notes: Array.isArray(a.notes) ? a.notes.slice(0, 40).map((n: Record<string, unknown>) => ({ from: str(n.from, 300), to: str(n.to, 300), why: str(n.why, 300) })) : [],
      } : null;
      // новая проверка ИИ (эссе, открытый ответ, запись): итог учителя → ученику; черновик и итог — в «Качество ИИ»
      let ai2: CheckResult | null = null, ai2src = "";
      let speechSource: string | undefined;
      if (rid) {
        let ar = await client.aiReview.findFirst({ where: {
          id: rid, teacherId: user.id, lessonInstanceId: tg.id, taskId,
          ...(speechReview ? { studentId: sid, taskType: "speech_transcript" } : {}),
        } });
        if (ar?.taskType === "lesson_writing" || ar?.taskType === "ege37" || (ar?.taskType === "speech_transcript" && !speechReview)) return bad("review");
        if (speechReview) {
          const [currentLesson] = await client.$queryRaw<{ live: Prisma.JsonValue; templateId: string | null }[]>`
            SELECT "live", "templateId" FROM "LessonInstance" WHERE "id" = ${tg.id} AND "teacherId" = ${user.id}
              AND "studentId" = ${sid} FOR UPDATE
          `;
          const homework = currentLesson && await client.homework.findUnique({ where: { lessonInstanceId: tg.id } });
          if (!currentLesson || !homework || !isAssignedHomeworkTask(task, classroomHomework(homework, currentLesson.live, currentLesson.templateId)))
            return bad("homework");
          const [current] = await client.$queryRaw<{ payload: Prisma.JsonValue }[]>`
            SELECT "payload" FROM "Answer" WHERE "lessonInstanceId" = ${tg.id} AND "taskId" = ${taskId}
              AND "studentId" = ${sid} FOR UPDATE
          `;
          const source = speechAnswerSource(current?.payload);
          if (!source || !ar || (ar.input as { speech_source?: string } | null)?.speech_source !== source.fingerprint)
            return NextResponse.json({ ok: false, error: "stale recording" }, { status: 409 });
          if ((ar.draft as CheckResult).speech?.mode === "grammar") {
            const latest = await client.aiReview.findFirst({ where: {
              lessonInstanceId: tg.id, taskId, studentId: sid, teacherId: user.id, taskType: "speech_transcript",
              input: { path: ["speech_source"], equals: source.fingerprint }, draft: { path: ["speech", "mode"], equals: "grammar" },
            }, orderBy: { createdAt: "desc" } });
            if (latest?.id !== rid) return NextResponse.json({ ok: false, error: "stale review" }, { status: 409 });
            ar = latest;
          }
          speechSource = source.fingerprint;
        }
        if (ar) {
          ai2src = (ar.input as { student_text: string }).student_text;
          const draft = ar.draft as unknown as CheckResult;
          ai2 = cleanFinal(body.ai2 ?? ar.final ?? ar.draft, ai2src, speechReview ? ((ar.final ?? ar.draft) as CheckResult).speech : undefined);
          if (speechReview && !ai2) return bad("review");
          if (speechReview && draft.speech?.mode === "grammar" && ai2) {
            const saved = (ar.final ?? ar.draft) as CheckResult;
            if ((saved.speech?.workflow && !saved.speech.confirmed) || editRevision(ai2.edits) !== editRevision(saved.edits))
              return NextResponse.json({ ok: false, error: "stale review" }, { status: 409 });
            ai2 = { ...saved, summary: ai2.summary };
          }
          if (ai2) {
            await client.aiReview.update({ where: { id: rid }, data: { final: ai2 as unknown as Prisma.InputJsonObject, status: "approved", approvedAt: new Date(), chosen: true, stats: compareEdits(draft, ai2) as unknown as Prisma.InputJsonObject } });
            if (ar.compareGroup) await client.aiReview.updateMany({ where: { compareGroup: ar.compareGroup, id: { not: rid } }, data: { chosen: false } });
          }
        }
      }
      const review = { ok: !!body.ok, comment: str(body.comment, 3000) || null, at: new Date().toISOString(), ...(ai ? { ai } : {}), ...(ai2 ? { ai2: { ...ai2, source: ai2src } } : {}), ...(speechSource ? { speechSource } : {}) };
      await client.answer.upsert({ where, create: { lessonInstanceId: tg.id, taskId, studentId: sid, payload: {}, status: "REVIEWED", teacherReview: review, shownToStudent: true }, update: { status: "REVIEWED", teacherReview: review, shownToStudent: true } });
      if (!review.ok && (candidate?.status !== "REVIEWED" || (candidate.teacherReview as { ok?: boolean } | null)?.ok !== false)) {
        const assignment = await client.homework.findUnique({ where: { lessonInstanceId: tg.id } });
        if (assignment && isAssignedHomeworkTask(task, classroomHomework(assignment, current.live, current.templateId))) {
          const marks = markActivity(current.live, [taskId], ["returned"]);
          await client.lessonInstance.update({ where: { id: tg.id }, data: { live: json({ ...(current.live as object), [milestonesKey]: marks }) } });
        }
      }
      if (candidate?.status === "NEEDS_REVIEW") {
        await recordHomeworkActions(client, tg.id, [{ exerciseId: taskId, action: review.ok ? "accepted" : "returned", at: Date.parse(review.at) }]);
      }
      afterCommit(() => publish(ch, "review", { taskId, review, sid }));
      if (tg.teacherId) afterCommit(() => publish(`homework-review:${tg.teacherId}`, "change", {}));
      // всё в домашке проверено — уведомления о ней у учителя сделаны
      const teacherId = lesson.teacherId;
      if (teacherId && !(await client.answer.count({ where: { lessonInstanceId: tg.id, status: "NEEDS_REVIEW", teacherReview: { equals: Prisma.AnyNull } } })))
        afterCommit(() => completeNotes(teacherId, { kind: ["homework"], linkStarts: `/class/${tg.id}` }).then(() => undefined));
      return NextResponse.json({ ok: true });
      }, true);
    }
    // ── слова урока у ученика
    case "word": {
      // В группе словарь по умолчанию пишет слово каждому ученику этого занятия, не тому, чьи ответы открыты.
      if (body.op === "add" && body.everyone === true) {
        if (!teacher || !group) return bad();
        const word = str(body.word, 120).trim();
        const inputTranslation = str(body.tr, 200).trim();
        if (!word || !inputTranslation) return bad();
        const raw = body.confirmations;
        if (raw !== undefined && !Array.isArray(raw)) return bad();
        const confirmations: DictionaryConfirmation[] = [];
        for (const item of (Array.isArray(raw) ? raw : []).slice(0, 40)) {
          if (!item || typeof item !== "object") return bad();
          const studentId = str((item as { studentId?: unknown }).studentId, 60);
          const id = str((item as { id?: unknown }).id, 100);
          const translation = (item as { translation?: unknown }).translation;
          if (!studentId || !id || (typeof translation !== "string" && translation !== null) || (typeof translation === "string" && translation.length > 4000)) return bad();
          if (!slot.some((lesson) => lesson.studentId === studentId)) return bad();
          confirmations.push({ studentId, id, translation: typeof translation === "string" ? translation : null });
        }
        const targets = slot.filter((lesson) => lesson.studentId).map((lesson) => ({ studentId: lesson.studentId!, lessonId: lesson.id }));
        const result = await saveDictionaryForStudents(targets, {
          word, translation: inputTranslation, example: str(body.ex, 400), confirmations,
        }, (studentId, input) => savePersonalWord(studentId, input), (studentId, saved) => {
          publish(ch, "word", { op: "add", word: saved, sid: studentId });
        });
        if (!result.ok) return bad("empty");
        return NextResponse.json(result);
      }
      if (!tg?.studentId) return bad();
      const studentId = tg.studentId;
      if (body.op === "add") {
        const word = str(body.word, 120).trim();
        if (!word) return bad();
        const inputTranslation = str(body.tr, 200);
        const source = body.wordSet;
        if (body.dictionary === true || source !== undefined) {
          if (!source && !inputTranslation.trim()) return bad();
          let structured: {definition:string;example:string}|undefined;
          let readOwnExample: ((tx: Prisma.TransactionClient) => Promise<string | undefined>) | undefined;
          if (source !== undefined) {
            if (!source || typeof source.taskId !== "string" || !Number.isInteger(source.index)) return bad("source");
            const task = await db.task.findUnique({ where: { id: source.taskId } });
            if (!task || task.type !== "wordset" || !await classTaskCanBeUsed(task, tg.id, teacher)) return bad("task");
            if (!teacher && (task.hidden || (task.options as TaskOptions | null)?.teacherOnly)) return bad("task");
            const parsed = parse("wordset", task.content);
            const entry = parsed.kind === "wordset" ? parsed.items[source.index] : undefined;
            if (!entry || entry.word !== body.word || entry.tr !== body.tr || entry.ex !== body.ex || entry.definition!==body.definition) return bad("entry");
            if (entry.definition!==undefined) structured={definition:entry.definition,example:entry.ex};
            const key = wordExampleKey(source.index);
            // The teacher's browser may be behind the student, so use the recipient's persisted answer.
            readOwnExample = async tx => {
              const answer = await tx.answer.findUnique({
                where: { lessonInstanceId_taskId_studentId: { lessonInstanceId: tg.id, taskId: task.id, studentId } },
                select: { payload: true },
              });
              const payload = task.templateId === tg.templateId && isEmptyPayload(answer?.payload)
                ? (await carriedOne(tg.id, studentId, task.id))?.payload : answer?.payload;
              return readWordExample((payload as Prisma.JsonObject | undefined)?.[key], entry);
            };
          }
          const confirmation = body.confirmation;
          if (confirmation !== undefined && (
            !confirmation || typeof confirmation.id !== "string" || confirmation.id.length > 100 ||
            (confirmation.translation !== null && typeof confirmation.translation !== "string")
          )) return bad();

          const result = await savePersonalWord(studentId, {
            word, translation: inputTranslation, example: str(body.ex, 400), sourceLessonId: tg.id, confirmation, readOwnExample, structured, fromWordSet: source !== undefined,
          });
          if (result.status === "confirm") return NextResponse.json({ ok: true, ...result });
          if (!("saved" in result)) return bad(result.status);

          publish(ch, "word", { op: "add", word: result.saved, sid: studentId });
          return NextResponse.json({
            ok: true, status: result.status, translation: result.saved.translation,
            ...(source ? { saved: result.saved } : {}),
            savedTranslation: "savedTranslation" in result ? result.savedTranslation : undefined,
          });
        }

        const translation = inputTranslation || null;
        const { saved, status } = await withPersonalWordTransaction(studentId, async (tx) => {
          const select = { id: true, word: true, translation: true, example: true, level: true };
          const existing = await tx.word.findFirst({
            where: { studentId, word: { equals: word, mode: "insensitive" } },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select,
          });
          if (existing) return { saved: existing, status: "existing" };
          const saved = await tx.word.create({
            data: { studentId, word, translation, example: str(body.ex, 400) || null, sourceLessonId: tg.id },
            select,
          });
          return { saved, status: "added" };
        });
        publish(ch, "word", { op: "add", word: saved, sid: studentId });
        return NextResponse.json({ ok: true, status, savedTranslation: status === "added" ? saved.translation : undefined });
      } else if (body.op === "del" && teacher) {
        const w = await db.word.findUnique({ where: { id: str(body.wid, 60) } });
        if (w?.studentId !== tg.studentId) return bad();
        await db.word.delete({ where: { id: w.id } });
        publish(ch, "word", { op: "del", id: w.id, sid: tg.studentId });
      } else return bad();
      return NextResponse.json({ ok: true });
    }
    case "feedback": {
      if (!teacher || !tg?.studentId) return bad();
      const text = str(body.text, 5000).trim();
      if (!text) return bad();
      await db.feedback.create({ data: { studentId: tg.studentId, lessonInstanceId: tg.id, text } });
      await notifyPayer(tg.studentId, `Отзыв преподавателя об уроке (${tg.student?.name ?? ""}):\n${text.slice(0, 1500)}`);
      if (tg.student?.userId) await notify({ userId: tg.student.userId, kind: "feedback", title: `${user.name}: ${text.slice(0, 120)}`, action: "open_profile", link: "/student/progress?tab=feedback" });
      return NextResponse.json({ ok: true });
    }
    // ── учитель подарил «приятность» — ученик сразу видит праздничное окно в классе
    case "cheer": {
      if (!teacher) return bad();
      const a = await db.award.findUnique({ where: { id: str(body.awardId, 60) } });
      if (!a || a.teacherId !== user.id || !slot.some((x) => x.studentId === a.studentId)) return bad();
      publish(ch, "cheer", { sid: a.studentId, award: { id: a.id, kind: a.kind, name: a.name, why: a.why, icon: a.icon, color: a.color, until: null } });
      return NextResponse.json({ ok: true });
    }
    // ── выбрать урок из курсов для этого занятия
    case "template": {
      if (!teacher) return bad();
      const t = await db.lessonTemplate.findUnique({ where: { id: str(body.templateId, 60) }, include: { unit: { include: { course: true } } } });
      if (!t || t.unit.course.teacherId !== user.id) return bad();
      // что с прежним уроком: «пройден» или «не закончен — вернёмся»; выбранный урок — снова в работе
      const owner = host.groupId ? `g:${host.groupId}` : host.studentId ? `s:${host.studentId}` : null;
      const prev = body.prev === "done" || body.prev === "paused" ? body.prev : null;
      const switched = await withLessonLifecycleLock(user.id, host, () => db.$transaction(async (tx) => {
        await restoreArchivedHomework(tx, slotIds);
        // preserveHomeworkBeforeTemplateChange holds the row locks until commit.
        const current = await tx.lessonInstance.findUniqueOrThrow({ where: { id: host.id }, select: { templateId: true, live: true } });
        if (body.previousId !== undefined && (body.previousId !== current.templateId ||
          body.previousPin !== ((current.live as LiveState)?.templatePinnedAt ?? 0))) return false;
        await preserveHomeworkBeforeTemplateChange(tx, slotIds, t.id, user.id);
        await pinAccess(tx, user.id, slotIds, t.id, current.templateId, prev);
        if (owner && prev && current.templateId && current.templateId !== t.id) {
          await tx.lessonProgress.upsert({ where: { owner_templateId: { owner, templateId: current.templateId } }, create: { owner, templateId: current.templateId, state: prev }, update: { state: prev } });
        }
        if (owner) await tx.lessonProgress.deleteMany({ where: { owner, templateId: t.id, state: "paused" } });
        if (current.templateId !== t.id) {
          const live = (current.live ?? {}) as LiveState;
          const templatePinnedAt = Math.max(Date.now(), navigationTime(live) + 1, (live.templatePinnedAt ?? 0) + 1);
          await tx.lessonInstance.update({ where: { id: host.id }, data: { live: json({ ...live, templatePinnedAt }) } });
        }
        await tx.lessonInstance.updateMany({ where: { id: { in: slotIds } }, data: { templateId: t.id } });
        return true;
      }));
      if (!switched) return NextResponse.json({ ok: false, error: "pin changed" }, { status: 409 });
      publish(ch, "reload", { templateChanged: true });
      return NextResponse.json({ ok: true });
    }
    case "reload": {
      if (!teacher) return bad();
      publish(ch, "reload", {});
      return NextResponse.json({ ok: true });
    }
    // ── завершить урок: статус «проведён» и назначенная домашка
    case "finish": {
      if (!teacher) return bad();
      const completed = await withLessonLifecycleLock(user.id, host, async () => {
        const participants = await db.lessonInstance.findMany({
          where: { ...(host.slotId ? { slotId: host.slotId } : { id: host.id }), teacherId: user.id, status: { not: "CANCELLED" } },
          include: { student: true },
          orderBy: { id: "asc" },
        });
        if (!participants.length || participants.some(l => l.status === "DONE" && l.finishedAt !== null)) return null;
        return db.$transaction(async (tx) => {
          const ids = participants.map(({ id }) => id);
          // A cancelled slot member can still own the pinned classroom template.
          // Lock that source too, but never restore or issue homework for them.
          if (!ids.includes(host.id)) {
            await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id IN (${Prisma.join([...ids,host.id])}) ORDER BY id FOR UPDATE`;
          }
          await restoreArchivedHomework(tx, ids);
          const roster = await tx.lessonInstance.findMany({
            where: { teacherId:user.id, ...(host.slotId ? {slotId:host.slotId} : {id:host.id,slotId:null}) },
            select: { id:true, studentId:true, templateId:true, live:true, homework:true, status:true, finishedAt:true },
          });
          const current = roster.find(p=>p.id===host.id);
          const fresh = roster.filter(p=>p.status!=="CANCELLED");
          if (!current || fresh.some(row => row.status === "DONE" && row.finishedAt !== null) || fresh.length !== ids.length ||
            fresh.some(row=>!participants.some(p=>p.id===row.id && p.studentId===row.studentId))) return null;
          const tpl = current.templateId ? await tx.lessonTemplate.findUnique({ where: { id: current.templateId }, include: { tasks: true } }) : null;
          const hwTasks = tpl?.tasks.filter((t) => t.section === "homework" && !t.hidden && !(t.options as { teacherOnly?: boolean } | null)?.teacherOnly).sort((a, b) => a.order - b.order).map((t) => t.id) ?? [];
          if (body.prepared && body.versions !== undefined) {
            const targets = fresh.filter(l=>l.studentId);
            if (body.templateId !== current.templateId || !Array.isArray(body.preparedIds) ||
              body.preparedIds.length !== hwTasks.length || hwTasks.some(id=>!body.preparedIds.includes(id)) ||
              !body.versions || typeof body.versions !== "object" || Object.keys(body.versions).length !== targets.length ||
              targets.some(row=>body.versions[row.id] !== prioritySnapshot(row.live,row.homework,row.templateId,row.studentId).version)) return null;
          }
          const at = new Date();
          const day = homeworkDay(at, user.timezone);
          const newBatch = fresh.some((participant) => readHomeworkBatches(participant.live)[0]?.closed);
          const outcomes: { lesson: (typeof participants)[number]; hasHw: boolean }[] = [];
          for (const l of participants) {
            const participant = fresh.find(({ id }) => id === l.id)!;
            const prev = participant.homework;
            const manual = prev?.manual !== false;
            const overrides = assignmentOverrides(participant.live,prev,current.templateId);
            const nextIds = (manual ? (body.prepared ? hwTasks.filter((id) => !prev?.removedTaskIds.includes(id)) : []) : hwTasks)
              .filter(id => !group || overrides[id] !== false);
            const data = manual ? { extraTaskIds: [...new Set([...(prev?.extraTaskIds ?? []), ...nextIds])] }
              : { taskIds: [...new Set([...(prev?.taskIds ?? []), ...nextIds])] };
            const hw = await tx.homework.upsert({
              where: { lessonInstanceId: l.id }, create: { lessonInstanceId: l.id, taskIds: [], ...data }, update: data,
            });
            if (manual && nextIds.length) await saveHomeworkIssues(tx, participant, prev ? homeworkTaskIds(prev) : [], nextIds, at, day, newBatch, hw.dueAt);
            await syncHomeworkSeries(tx, l.id, at);
            const hasHw = hw.taskIds.length + hw.extraTaskIds.length + hw.wordTraining.length > 0;
            await tx.lessonInstance.update({ where: { id: l.id }, data: { status: "DONE", finishedAt: at } });
            outcomes.push({ lesson: l, hasHw });
          }
          return outcomes;
        });
      });
      if (!completed) return NextResponse.json({ ok: false, error: "lesson cancelled" }, { status: 409 });
      for (const {lesson:l} of completed) {
        if (l.student?.userId) publish("practice:"+l.student.userId,"meeting",{endedId:l.id});
      }
      for (const { lesson: l, hasHw } of completed) {
        if (l.studentId) await notifyPayer(l.studentId, `Урок английского прошёл: ${l.student?.name ?? ""}, ${new Date().toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: user.timezone })}.${hasHw ? " Домашнее задание выдано." : ""}`);
        if (l.student?.userId) {
          const [work] = hasHw ? await homeworkFor({studentId:l.studentId},[l.id]) : [];
          const en = (await db.user.findUnique({where:{id:l.student.userId},select:{lang:true}}))?.lang === "EN";
          const title = work?.essential.remaining ? en ? "Lesson finished · Homework left: " + work.essential.remaining : "Урок окончен · Осталось упражнений " + work.essential.remaining :
            work?.optional.total ? en ? "Lesson finished · Optional practice" : "Урок окончен · Практика по желанию" :
            work && !work.total && !work.blocked.length ? work.words ? en ? "Lesson finished · Word practice" : "Урок окончен · Практика слов" :
            en ? "Lesson finished · Materials" : "Урок окончен · Материалы" : en ? "The lesson is over" : "Урок окончен";
          await notify({ userId: l.student.userId, kind: "lesson_done", title, action: "review", link: homeworkUrl(l.id,work?.actions[0]) });
        }
      }
      // итог урока по каждому ученику — в фоне (разметка тем, проверка сомнительных ответов ИИ), учитель увидит его в досье
      for (const { lesson: l } of completed) if (l.studentId) void buildLessonSummary(l.id, l.studentId).catch((e) => console.error("[summary]", (e as Error).message));
      const finished: LessonFinishedEvent = { lessons: completed.map(({ lesson, hasHw }) => ({ id: lesson.id, hasHw })) };
      publish(ch, "finished", finished);
      return NextResponse.json({ ok: true });
    }
    default:
      return bad("type");
  }
}
