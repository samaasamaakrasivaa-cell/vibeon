"use server";

import { exactRecommendation, keepCurrent } from "./revisions";
import { newAssessmentVersion, frozenCheckpoint } from "../assessment-profiles";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireUser } from "../auth/session";
import { publish } from "../live/bus";
import { db } from "../db";
import { getT } from "../i18n/server";
import { isoDay } from "../time";
import { checkpointAssignmentSettings, checkpointPassPercent, type CheckpointAssignmentSettings } from "./settings";
import { completeNotes, notify } from "../notify";
import { checkpointCards, checkpointResult, checkpointKind, checkpointStatus, checkpointRemovedStatus, checkpointTemplateSubject, maxImportBytes, pointMark, validateDefinition, type Marks } from "./definition";
import { crosswordCells, validCrosswordAnswer } from "./extra";
import { sentenceOrder } from "./sentence";
import { multipleChoiceRescoreEnabled, multipleChoiceScoringModes } from "./multiple-choice";
import { adjusted, checkpointFeedback, feedbackRequest, feedbackRequests, needsManualReason } from "./feedback";
import { checkpointVerdicts, maxCheckpointCardTime } from "./report";
import { checkpointStarted, progress, snapshot, summary } from "./data";
import { reviewNoticeKey, syncRevisionNotice } from "./review-queue";
import { improvementTarget, refreshRevision, submitAttempt, submitImprovement } from "./revision-server";
import { activeRevision, reviewState, theoryDraftSchema, verifiedPoints, type Revision, type RevisionDraft } from "./revisions";
import type { Stage } from "../roadmap/cefr";

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const answerInput = z.record(z.string().regex(/^\d+:\d+:\d+$/), z.object({ value: z.string().max(8000), unknown: z.boolean() }));
const token = z.string().uuid();
const reviewLink = (id: string) => `/teacher/placement/checkpoints/${id}`;
// Enable writes after a released reader can open and score the new persisted type.
const multipleChoiceWritesEnabled = true;
// Enable recording of the new metadata after the compatible reader is live.
const explanationWritesEnabled = true;
// Release a compatible reader first. Never enroll new assignments until this profile is approved.


export async function checkpointDefaultDueDate(studentId: string) {
  const teacher = await requireUser("TEACHER");
  const student = await db.student.findFirst({
    where: { id: studentId, teacherId: teacher.id, archivedAt: null },
    select: { lessons: {
      where: { teacherId: teacher.id, status: "PLANNED", startsAt: { gt: new Date() } },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }], take: 1, select: { startsAt: true },
    } },
  });
  const next = student?.lessons[0]?.startsAt;
  return student ? { dueDate: next ? isoDay(next, teacher.timezone) : null } : { error: true };
}

export async function saveCheckpointDraft(raw: unknown, rawTopic: string, operationId: string, studentId?: string,
  stage?: number, roadmapId?: string, assignment?: CheckpointAssignmentSettings) {
  const teacher = await requireUser("TEACHER");
  const topic = typeof rawTopic === "string" ? rawTopic.trim() : "";
  if (!topic || topic.length > 200 || !token.safeParse(operationId).success) return { error: "Укажите тему среза." };
  let definition;
  try {
    definition = validateDefinition(raw);
    // A template cannot select a scoring version, even if it came from a newer client.
    delete definition.assessmentVersion;
  }
  catch (error) { return { error: (error as Error).message }; }

  if (!multipleChoiceWritesEnabled && definition.stages.some(stage => stage.tasks.some(task => task.type === "test-multi")))
    return { error: "Сохранение тестов с множественным выбором станет доступно после обновления." };

  if (!explanationWritesEnabled && definition.stages.some(stage => stage.tasks.some(task => task.explanation || task.explanations?.some(Boolean))))
    return { error: "Сохранение пояснений станет доступно после обновления." };

  if (!studentId) {
    await db.note.upsert({
      where: { id: operationId, userId: teacher.id, subject: checkpointTemplateSubject },
      create: { id: operationId, userId: teacher.id, subject: checkpointTemplateSubject, text: JSON.stringify({ definition, topic }) },
      update: {},
    });
    revalidatePath("/teacher/placement/templates");
    return { ok: true };
  }

  const settings = checkpointAssignmentSettings.safeParse(assignment);
  if (!settings.success) return { error: "Проверьте срок и процент для зачёта." };

  const result = await db.$transaction(async tx => {
    const [student] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Student" WHERE id = ${studentId} AND "teacherId" = ${teacher.id} AND "archivedAt" IS NULL FOR UPDATE`;
    if (!student) return { error: "Ученик недоступен." };
    const previous = await tx.checkpoint.findFirst({
      where: { id: operationId, studentId, kind: checkpointKind }, select: { results: true },
    });
    if (previous) {
      const saved = snapshot(previous.results)?.assignment;
      return saved?.dueDate === settings.data.dueDate && saved?.passPercent === settings.data.passPercent
        ? { ok: true } : { error: "Срез уже назначен с другими условиями. Откройте историю назначений." };
    }
    const route = stage === undefined ? null : await tx.roadmap.findFirst({
      where: { studentId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, stages: true },
    });
    if (stage !== undefined && (!roadmapId || route?.id !== roadmapId || !Number.isInteger(stage) || stage < 0 || !(route?.stages as Stage[] | undefined)?.[stage]))
      return { error: "Маршрут изменился. Обновите страницу и выберите точку заново." };
    await tx.checkpoint.create({ data: {
      id: operationId, studentId, kind: checkpointKind, source: checkpointKind, status: checkpointStatus.assigned,
      results: json({ definition: { ...definition, assessmentVersion: newAssessmentVersion("checkpoints") }, topic, assignment: settings.data, ...(route ? { routePoint: { roadmapId: route.id, stage } } : {}) }),
    } });
    return { ok: true };
  });
  revalidatePath("/teacher/placement/templates");
  revalidatePath(`/teacher/students/${studentId}`);
  revalidatePath("/student");
  revalidatePath("/student/tests");
  return result;
}

export async function updateCheckpointAttempt(id: string, index: number, inputs: unknown, mode: "save" | "submit", next: number, timingMs?: number) {
  const user = await requireUser("STUDENT");
  if (JSON.stringify(inputs)?.length > maxImportBytes) return { error: "Слишком длинный ответ." };
  const incoming = answerInput.safeParse(inputs);
  if (!incoming.success || !["save", "submit"].includes(mode) || !Number.isInteger(index) || !Number.isInteger(next))
    return { error: "Проверьте ответы и попробуйте снова." };

  const result = await db.$transaction(async tx => {
    const [locked] = await tx.$queryRaw<{ teacherId: string; name: string; lastName: string | null }[]>`
      SELECT s."teacherId", s.name, s."lastName" FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
      WHERE c.id = ${id} AND c.kind = ${checkpointKind} AND s."userId" = ${user.id} FOR UPDATE OF c`;
    if (!locked) return { error: "Срез недоступен." };
    const cp = await tx.checkpoint.findUniqueOrThrow({ where: { id } });
    const data = snapshot(cp.results);
    if (frozenCheckpoint(data)) return { error: "Эта версия среза временно доступна только для чтения." };
    if (!data) return { error: "Не удалось открыть срез." };
    const submission = {
      studentId: cp.studentId, teacherId: locked.teacherId, topic: data.topic,
      studentName: [locked.name, locked.lastName].filter(Boolean).join(" "),
    };
    if (cp.status === checkpointRemovedStatus) return { error: "Срез недоступен." };
    if (cp.status !== checkpointStatus.assigned) return mode === "submit"
      ? { ok: true, submission: cp.status === checkpointStatus.review && !reviewState(data, {}).waiting ? submission : undefined }
      : { error: "Срез уже отправлен." };
    const cards = checkpointCards(data.definition);
    const card = cards[index];
    if (!card || next < 0 || next >= cards.length || Math.abs(index - next) > 1 ||
      (mode === "submit" && index !== cards.length - 1)) return { error: "Неверный номер задания." };
    const state = progress(cp.answers);
    if (state.cursor !== index) return { error: "Срез открыт в другой вкладке. Обновите страницу." };
    for (const [key, answer] of Object.entries(incoming.data)) {
      const item = card.items.find(item => item.id === key);
      if (!item || card.type === "record") return { error: "Ответ не соответствует заданию." };
      const value = answer.unknown ? "" : answer.value;
      const count = (card.type === "test-multi" ? item.options?.length : undefined) ?? item.sentence?.length ?? item.mark?.flat().filter(token => token.t === "w").length;
      const order = count === undefined ? undefined : sentenceOrder(value, count);
      if ((card.choiceMode === "one" && (order?.length ?? 0)>1) || order === null || (item.order && value && (order?.length !== count || item.fixed?.some(index => order?.[index] !== index))) ||
        (item.crossword && !validCrosswordAnswer(value, item.crossword)) ||
        (card.type === "drag" && value && !card.items.some(row => row.accepted?.includes(value))) ||
        (card.type !== "errors" && card.type !== "test-multi" && item.options && value && !item.options.includes(value)))
        return { error: "Ответ не соответствует заданию." };
      state.answers[key] = { value, unknown: answer.unknown, first: state.answers[key]?.first ?? (value.trim() || undefined) };
    }
    if (card.type === "crossword") {
      const cells = new Map<string, string>();
      for (const item of card.items) {
        if (!item.crossword) continue;
        const value = state.answers[item.id]?.value.toUpperCase() ?? "";
        for (const [index, cell] of crosswordCells(item.crossword).entries()) {
          const character = value[index] ?? ".";
          if (cells.has(cell) && cells.get(cell) !== character) return { error: "Проверьте буквы на пересечениях кроссворда." };
          cells.set(cell, character);
        }
      }
    }
    if (timingMs !== undefined && (!Number.isSafeInteger(timingMs) || timingMs < 0 || timingMs > maxCheckpointCardTime))
      return { error: "Не удалось сохранить время задания." };
    // The snapshot is spread by publication and note writers, including on the rollback image.
    // Cumulative times prevent retries or overlapping tabs from adding an interval twice.
    const times = timingMs === undefined ? undefined :
      { ...data.times, [card.id]: Math.max(data.times?.[card.id] ?? 0, timingMs) };
    await tx.checkpoint.update({ where: { id }, data: {
      answers: json({ ...state, cursor: next }),
      ...(times ? { results: json({ ...data, times }) } : {}),
      ...(mode === "submit" ? { status: checkpointStatus.review, takenAt: new Date() } : {}),
    } });
    return { ok: true, started: !checkpointStarted(cp.answers), submission: mode === "submit" ? submission : undefined };
  });
  if (!result.ok) return result;
  revalidatePath("/student");
  revalidatePath("/student/tests");
  if (result.started || result.submission) {
    revalidatePath("/teacher/placement/templates");
    revalidatePath(reviewLink(id));
  }
  if (result.submission) {
    const { studentId, teacherId, studentName, topic } = result.submission;
    publish(`homework-review:${teacherId}`, "change", {});
    try {
      const notice = await notify({ userId: teacherId, kind: "test", title: `Срез на проверку · ${studentName} · ${topic}`,
        action: "review", link: reviewLink(id), dedupe: reviewNoticeKey(id) });
      if (notice && !(await db.checkpoint.count({ where: { id, status: checkpointStatus.review } }))) {
        await completeNotes(teacherId, { link: reviewLink(id), kind: ["test"] });
      }
    } catch (error) {
      console.error("[checkpoint submission notification]", error);
    }
    revalidatePath("/teacher");
    revalidatePath("/teacher/homework");
    revalidatePath(`/teacher/students/${studentId}`);
    revalidatePath("/student/progress");
  }
  return { ok: true };
}

async function lockCheckpointReview(tx: Prisma.TransactionClient, id: string, teacherId: string) {
  const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
      WHERE c.id = ${id} AND c.kind = ${checkpointKind} AND s."teacherId" = ${teacherId} FOR UPDATE OF c`;
  return Boolean(locked);
}

const keySchema = z.string().regex(/^\d+:\d+:\d+$/);
// Keep theory private until confirmCheckpoint. In particular, never replace an open response
// or a teacher's revision draft with the snapshot held by an older browser tab.
export async function saveCheckpointTheory(id: string, version: string, revisionVersion: string,
  expected: string, input: unknown): Promise<{ saved: string } | { error: "conflict" | "invalid" }> {
  const teacher = await requireUser("TEACHER");
  const parsed = theoryDraftSchema.safeParse(input);
  if (!parsed.success) return { error: "invalid" };
  const { decisions, mode } = parsed.data;
  const result = await db.$transaction(async tx => {
    if (!await lockCheckpointReview(tx, id, teacher.id)) return { error: "invalid" } as const;
    const cp = await tx.checkpoint.findUniqueOrThrow({ where: { id } });
    const data = snapshot(cp.results);
    if (frozenCheckpoint(data)) return { error: "conflict" } as const;
    if (!data || (cp.status !== checkpointStatus.review && cp.status !== checkpointStatus.done) ||
      (data.publicationVersion ?? "") !== version || (data.revisionVersion ?? "") !== revisionVersion)
      return { error: "conflict" } as const;
    const { rows } = checkpointResult(data.definition, progress(cp.answers).answers, data.marks, data.multiMode);
    const allowed = new Set(rows.filter(row => row.answered && !row.manual && (row.type !== "test-multi" || row.automaticScore!==undefined)).map(row => row.id));
    if (Object.keys(decisions).some(key => !allowed.has(key)) ||
      (mode && (!multipleChoiceRescoreEnabled || cp.status !== checkpointStatus.review || !rows.some(row => row.graded && row.multiScores))))
      return { error: "invalid" } as const;
    const draft = data.revisionDraft ?? { decisions: {}, points: {}, selections: {} };
    const current = draft.theoryVersion ?? "";
    // A refresh may retry the same write before its acknowledgement reached the browser.
    if (mode === draft.mode && Object.keys(decisions).length === Object.keys(draft.decisions).length &&
      Object.entries(decisions).every(([key, value]) => draft.decisions[key] === value)) return { saved: current };
    if (current !== expected) return { error: "conflict" } as const;
    const saved = randomUUID();
    data.revisionDraft = { ...draft, decisions, mode, theoryVersion: saved };
    await tx.checkpoint.update({ where: { id }, data: { results: json(data) } });
    return { saved };
  });
  if ("saved" in result) revalidatePath(reviewLink(id));
  return result;
}

const returnInput = z.object({
  share: feedbackRequest.optional(),
  decision: z.enum(["accept", "reopen"]).optional(),
  withdraw: token.optional(), message: z.string().trim().max(2000), attach: z.boolean(),
  draft: z.object({
    points: z.record(keySchema, z.object({ max: z.string().max(30), score: z.string().max(30), suggested: z.boolean().optional() })),
    decisions: z.record(keySchema, z.boolean().nullable()), selections: feedbackRequests,
    verdict: z.enum(checkpointVerdicts).optional(), mode: z.enum(multipleChoiceScoringModes).optional(),
  }),
});
export async function requestCheckpointRevision(id: string, key: string, version: string, revisionVersion: string,
  languageVersion: string, input: unknown, theoryVersion = "") {
  const teacher = await requireUser("TEACHER");
  const parsed = returnInput.safeParse(input);
  if (!parsed.success || !keySchema.safeParse(key).success) return { error: "Укажите, что нужно доработать." };
  const { message, attach, draft, withdraw, decision } = parsed.data;
  if ((!message && !withdraw && !decision) || (decision && (withdraw || attach || message))) return { error: "Укажите, что нужно доработать." };
  const result = await db.$transaction(async tx => {
    if (!await lockCheckpointReview(tx, id, teacher.id)) return { error: "Срез недоступен." };
    const cp = await tx.checkpoint.findUniqueOrThrow({ where: { id } });
    const data = snapshot(cp.results);
    if (frozenCheckpoint(data)) return { error: "Эта версия среза временно доступна только для чтения." };
    if (!data || (cp.status !== checkpointStatus.review && cp.status !== checkpointStatus.done) ||
      (data.publicationVersion ?? "") !== version || (data.revisionVersion ?? "") !== revisionVersion ||
      (data.revisionDraft?.theoryVersion ?? "") !== theoryVersion ||
      ((activeRevision(data, key)?.language ?? data.language?.[key])?.version ?? "") !== languageVersion)
      return { error: "Состояние задания изменилось. Обновите страницу." };
    const previous = data.revisionDraft;
    const retained: RevisionDraft = previous?.theoryVersion ? { ...draft, decisions: previous.decisions, mode: previous.mode,
      theoryVersion: previous.theoryVersion } : draft;
    retained.accepted = { ...previous?.accepted };
    const working = reviewState(data, progress(cp.answers).answers);
    const answers = working.answers;
    const rows = checkpointResult(data.definition, answers, data.interim?.marks ?? data.marks).rows;
    const row = rows.find(r => r.id === key);
    if (!row?.manual || !["open", "essay", "record"].includes(row.type) ||
        [draft.points, draft.decisions, draft.selections].some(map => Object.keys(map).some(k => !rows.some(r => r.id === k))))
      return { error: "Выберите открытое задание." };
    const active = activeRevision(data, key);
    delete retained.accepted[key];
    if (decision) {
      if (active?.phase === "open" || !row.answered) return { error: "Дождитесь ответа ученика." };
      if (decision === "accept") {
        const fields = verifiedPoints(draft.points[key], working.language[key], row);
        const mark = pointMark.safeParse({ max: Number(fields?.max), score: Number(fields?.score) });
        if (!fields?.score.trim() || !mark.success || (row.assessmentVersion && mark.data.max!==20)) return { error: "Укажите балл и максимум для этого задания." };
        const selection = parsed.data.share ?? draft.selections[key];
        if (selection) {
          const preview = checkpointFeedback(selection, working.language[key], row.value, row.type === "record", working.publishedFeedback[key]);
          if (!preview || needsManualReason(mark.data, preview)) return { error: "Проверьте разбор и обоснование балла." };
        }
        retained.accepted[key] = { ...mark.data, attempt: active?.id ?? "", languageVersion };
      }
      data.revisionDraft = retained;
      data.revisionVersion = randomUUID();
      await tx.checkpoint.update({ where: { id }, data: { results: json(data) } });
      return { ok: true };
    }
    if (withdraw) {
      if (active?.phase !== "open" || active.id !== withdraw) return { error: "Запрос уже закрыт." };
      if (active.recording) return { error: "Ученик уже записал ответ. Дождитесь отправки или попросите удалить черновую запись." };
      data.revisions![key].pop();
      data.revisionVersion = randomUUID();
      data.revisionDraft = retained;
      await tx.checkpoint.update({ where: { id }, data: { results: json(data) } });
      await syncRevisionNotice(tx, id);
      return { ok: true };
    }
    if (active) return { error: "Задание уже возвращено." };
    const selected = parsed.data.share ?? draft.selections[key];
    const feedback = attach && selected ? checkpointFeedback(selected, data.language?.[key],
      row.value, row.type === "record", data.publishedFeedback?.[key]) : undefined;
    if (attach && (!row.answered || !feedback)) return { error: "Сначала утвердите разбор и проверьте повторы." };
    const revision: Revision = { id: randomUUID(), requestedAt: new Date().toISOString(), phase: "open",
      message, answer: answers[key], feedback: feedback || data.interim?.feedback[key],
      mark: (cp.status === checkpointStatus.done || data.interim) && row.score !== null && row.answered ? { score: row.score, max: row.max } : undefined };
    if (revision.mark && revision.feedback && needsManualReason(revision.mark, revision.feedback)) delete revision.mark;
    data.revisions ??= {};
    (data.revisions[key] ??= []).push(revision);
    data.revisionVersion = randomUUID();
    data.revisionDraft = retained;
    await tx.checkpoint.update({ where: { id }, data: { results: json(data) } });
    await syncRevisionNotice(tx, id);
    return { ok: true };
  });
  if (result.ok) refreshRevision(id, decision ? undefined : teacher.id);
  return result;
}

export async function submitCheckpointRevision(id: string, key: string, revisionId: string, value: string, recording?: string) {
  const user = await requireUser("STUDENT");
  if (!keySchema.safeParse(key).success || !token.safeParse(revisionId).success || typeof value !== "string" || value.length > 8000)
    return { error: "Проверьте ответ." };
  const result = await db.$transaction(async tx => {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
      WHERE c.id = ${id} AND c.kind = ${checkpointKind} AND s."userId" = ${user.id}
        AND c.status IN (${checkpointStatus.review}, ${checkpointStatus.done}) FOR UPDATE OF c`;
    if (!locked) return { error: "Срез недоступен." };
    const cp = await tx.checkpoint.findUniqueOrThrow({ where: { id } });
    const data = snapshot(cp.results);
    if (frozenCheckpoint(data)) return { error: "Эта версия среза временно доступна только для чтения." };
    const revision = data && activeRevision(data, key);
    if (!data || revision?.phase !== "open" || revision.id !== revisionId) return { error: "Задание уже закрыто. Обновите страницу." };
    const voice = checkpointCards(data.definition).some(c => c.type === "record" && c.items.some(i => i.id === key));
    if (voice ? !revision.recording || recording !== revision.recording : !value.trim() || recording !== undefined)
      return { error: "Добавьте новый ответ и проверьте, что он сохранился." };
    submitAttempt(data, key, revision, voice ? { value: "", recording: revision.recording, unknown: false } :
      { value: value.trim(), unknown: false });
    await tx.checkpoint.update({ where: { id }, data: { results: json(data) } });
    return { ok: true, teacherId: await syncRevisionNotice(tx, id) };
  });
  if (!result.ok) return result;
  refreshRevision(id, result.teacherId);
  return { ok: true };
}

export async function improveCheckpointText(id: string, key: string, published: string, value: string, mode: "best" | "latest" = "best") {
  if (mode !== "best" && mode !== "latest") return { error: "Выберите режим пересдачи." };
  const user = await requireUser("STUDENT");
  if (!keySchema.safeParse(key).success || typeof value !== "string" || !value.trim() || value.length > 8000)
    return { error: "Проверьте ответ." };
  const saved = await db.$transaction(async tx => {
    const [cp] = await tx.$queryRaw<{ status: string; results: unknown; answers: unknown }[]>`
      SELECT c.status, c.results, c.answers FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
      WHERE c.id = ${id} AND c.kind = ${checkpointKind} AND s."userId" = ${user.id}
        AND c.status IN (${checkpointStatus.review}, ${checkpointStatus.done}) FOR UPDATE OF c`;
    const target = cp && improvementTarget(cp, key, published, false);
    if (!target) return false;
    const updated = submitImprovement(target, { value: value.trim(), unknown: false }, mode);
    await tx.checkpoint.update({ where: { id }, data: { results: json(updated) } });
    return syncRevisionNotice(tx, id);
  });
  if (!saved) return { error: "Задание изменилось или уже отправлено. Скопируйте ответ и обновите страницу." };
  refreshRevision(id, saved);
  return { ok: true };
}

export async function confirmCheckpoint(id: string, input: unknown, version: string, itemVersions: Record<string, string>, rawVerdict?: unknown, rawMultiMode?: unknown, rawFeedback: unknown = {}, revisionVersion = "", theoryVersion = "", interimDraft?: unknown) {
  const teacher = await requireUser("TEACHER");
  const interim = interimDraft !== undefined;
  const draft = interim && returnInput.shape.draft.safeParse(interimDraft);
  if (draft && !draft.success) return { error: "Проверьте черновик." };
  const parsed = z.record(z.string().regex(/^\d+:\d+:\d+$/), z.union([z.boolean(), pointMark.and(z.object({suggested:z.boolean().optional()})), z.null()])).safeParse(input);
  if (!parsed.success) return { error: "Проверьте оценки." };
  const feedback = feedbackRequests.safeParse(rawFeedback);
  if (!feedback.success) return { error: "Проверьте комментарии для ученика." };
  const verdict = z.enum(checkpointVerdicts).optional().safeParse(rawVerdict);
  if (!verdict.success) return { error: "Проверьте решение по срезу." };
  const multiMode = z.enum(multipleChoiceScoringModes).optional().safeParse(rawMultiMode);
  if (!multiMode.success || (!multipleChoiceRescoreEnabled && multiMode.data))
    return { error: "Режим пересчёта недоступен." };
  const outcome = await db.$transaction(async tx => {
    if (!await lockCheckpointReview(tx, id, teacher.id)) return { error: "Срез недоступен." };
    const cp = await tx.checkpoint.findUniqueOrThrow({ where: { id } });
    const data = snapshot(cp.results);
    if (frozenCheckpoint(data)) return { error: "Эта версия среза временно доступна только для чтения." };
    if (!data || (cp.status !== checkpointStatus.done && cp.status !== checkpointStatus.review)) return { error: "Ученик ещё не отправил ответы." };
    const state = progress(cp.answers);
    const working = reviewState(data, state.answers);
    if ((data.revisionDraft?.theoryVersion ?? "") !== theoryVersion)
      return { error: "Теория изменилась в другой вкладке. Обновите страницу и сверьте оценки." };
    if (interim && cp.status !== checkpointStatus.review) return { error: "Срез уже опубликован." };
    if (revisionVersion !== (data.revisionVersion ?? "") || (!interim && (working.waiting ||
        working.submitted.some(key => !parsed.data[key] || typeof parsed.data[key] !== "object"))))
      return { error: "Дождитесь доработки и оцените новые ответы. Если ответ уже отправлен, обновите страницу." };
    if (version !== (data.publicationVersion ?? "") || [...Object.keys(parsed.data), ...Object.keys(feedback.data)].some(key =>
      (itemVersions?.[key] ?? null) !== (working.language[key]?.version ?? "")))
      return { error: "Оценка или разбор уже изменились. Обновите страницу и сверьте баллы." };
    const threshold = data.assignment ? data.assignment.passPercent : checkpointPassPercent;
    const manual = threshold === null ? verdict.data ?? data.verdict : undefined;
    if (!interim && threshold === null && !manual) return { error: "Выберите, зачесть срез или отправить на доработку." };
    if (threshold !== null && verdict.data) return { error: "Для этого среза решение определяется порогом зачёта." };
    const answers = working.answers;
    const existing = checkpointResult(data.definition, answers);
    if (multiMode.data && (cp.status !== checkpointStatus.review || !existing.rows.some(row => row.graded && row.multiScores)))
      return { error: "Пересчёт доступен до публикации для срезов с несколькими верными вариантами." };
    const mode = multiMode.data ?? data.multiMode;
    const marks: Marks = working.marks;
    for (const [key, value] of Object.entries(parsed.data)) {
      const row = existing.rows.find(row => row.id === key);
      if (!row || (row.type === "test-multi" && row.automaticScore===undefined) || (value === null && row.manual) ||
        (typeof value === "boolean" && (!row.answered || row.manual)) ||
        (value !== null && typeof value === "object" && (!row.manual || (!row.answered && value.score !== 0))))
        return { error: "Проверьте балл и максимум для этого ответа." };
      if (value === null) delete marks[key];
      else if (typeof value === "object") {
        const {suggested, ...mark} = value;
        if (row.assessmentVersion && mark.max !== 20) return { error:"В этой версии максимум за практику — 20." };
        if (row.assessmentVersion && suggested) {
          const exact=exactRecommendation(mark,working.language[key],row);
          if (!exact) return {error:"Рекомендация изменилась. Проверьте балл."};
          marks[key]={...mark,exact};
        } else marks[key]=mark;
      } else marks[key] = value;
    }
    const result = checkpointResult(data.definition, answers, marks, mode);
    if (!interim && result.pending) return { error: "Оцените все открытые ответы перед публикацией." };
    const publishedFeedback = working.publishedFeedback;
    for (const [key, request] of Object.entries(feedback.data)) {
      const row = result.rows.find(r => r.id === key);
      if (!row?.answered || (!interim && row.score === null) || !["open", "essay", "record"].includes(row.type))
        return { error: "Разбор доступен только для открытых ответов." };
      const next = checkpointFeedback(request, working.language[key], row.value, row.type === "record", publishedFeedback[key]);
      if (!next) return { error: "Утвердите языковой разбор и уточните возможные повторы перед публикацией." };
      if (row.score !== null && needsManualReason({ score: row.score, max: row.max }, next))
        return { error: "Поясните ученику, почему итоговая оценка отличается от расчёта." };
      publishedFeedback[key] = next;
    }
    for (const key of Object.keys(parsed.data)) {
      if (!publishedFeedback[key] || feedback.data[key]) continue;
      const row = result.rows.find(r => r.id === key);
      if (row && row.score !== null && adjusted({ score: row.score, max: row.max }, publishedFeedback[key]))
        return { error: "Проверьте комментарий к изменённому баллу." };
    }
    for (const key of working.submitted) {
      const current = activeRevision(data, key)!;
      const next = marks[key];
      delete current.retained;
      if (typeof next !== "object") continue;
      const keep = keepCurrent(current, next);
      if (keep === null) return { error: "Для улучшения сохраните прежний максимум задания." };
      if (!keep || !current.answer || !current.mark) continue;
      current.retained = { mark: next, feedback: publishedFeedback[key] };
      answers[key] = current.answer;
      marks[key] = current.mark;
      if (current.feedback) publishedFeedback[key] = current.feedback;
      else delete publishedFeedback[key];
      if (!draft) working.language[key] = current.previousLanguage ?? {};
    }
    if (draft) {
      // Only explicitly selected, student-safe feedback goes into the shared snapshot.
      // Keep teacher edits separate and invalidate other tabs, without closing the review.
      const keys = new Set(result.rows.map(row => row.id));
      const fields = draft.data;
      if ([fields.points, fields.decisions, fields.selections].some(map => Object.keys(map).some(k => !keys.has(k))))
        return { error: "Проверьте черновик." };
      data.interim = { version: randomUUID(), marks, multiMode: mode, feedback: publishedFeedback,
        attempts: Object.fromEntries(working.submitted.map(key => [key, activeRevision(data, key)!.id])) };
      data.revisionVersion = randomUUID();
      const prior = data.revisionDraft;
      data.revisionDraft = prior?.theoryVersion ? { ...fields, decisions: prior.decisions, mode: prior.mode,
        theoryVersion: prior.theoryVersion } : fields;
      data.revisionDraft.accepted = prior?.accepted;
      data.interim.acceptedAttempts = {};
      for (const row of result.rows) {
        const approval = prior?.accepted?.[row.id];
        const attempt = data.interim.attempts[row.id];
        if (attempt && approval?.attempt === attempt && approval.languageVersion === (working.language[row.id]?.version ?? "") &&
            approval.score === row.score && approval.max === row.max) data.interim.acceptedAttempts[row.id] = attempt;
        const open = activeRevision(data, row.id);
        if (open?.phase !== "open") continue;
        // An unexplained private override stays in the draft until the answer is regraded.
        if (row.score !== null && open.feedback && needsManualReason({ score: row.score, max: row.max }, open.feedback)) {
          delete marks[row.id];
          delete open.mark;
        } else if (row.answered && row.score !== null) open.mark = { score: row.score, max: row.max };
        // An open item has no visible editor. Reuse only feedback already shared on return.
        if (open.feedback) publishedFeedback[row.id] = open.feedback;
        else delete publishedFeedback[row.id];
      }
      await tx.checkpoint.update({ where: { id }, data: { results: json(data) } });
      return { ok: true };
    }
    if (data.publicationVersion && data.scores) {
      (data.pastResults ??= []).push({version:data.publicationVersion, supersededAt:new Date().toISOString(),
        teacherId:teacher.id,scores:data.scores,marks:data.marks,feedback:data.publishedFeedback,verdict:data.verdict});
    }
    delete data.interim;
    for (const key of working.submitted) {
      const current = activeRevision(data, key)!;
      current.phase = "published";
      delete current.language;
    }
    delete data.revisionDraft;
    if (working.submitted.length) data.language = working.language;
    await tx.checkpoint.update({ where: { id }, data: { status: checkpointStatus.done,
      ...(working.submitted.length && { answers: json({ ...state, answers }) }), results: json({ ...data, publishedFeedback, publicationVersion: randomUUID(), verdict: manual, multiMode: mode, marks, scores: summary(checkpointResult(data.definition, answers, marks, mode)) }) } });
    const now = new Date();
    await tx.notification.updateMany({ where: { userId: teacher.id, dedupe: reviewNoticeKey(id), doneAt: null },
      data: { doneAt: now, readAt: now } });
    revalidatePath("/teacher");
    revalidatePath("/teacher/homework");
    revalidatePath(`/teacher/students/${cp.studentId}`);
    revalidatePath("/teacher/placement/templates");
    revalidatePath("/student");
    revalidatePath(reviewLink(id));
    revalidatePath(`/student/checkpoints/${id}`);
    revalidatePath("/student/tests");
    revalidatePath("/student/progress");
    return { ok: true };
  });
  if (outcome.ok) {
    if (interim) refreshRevision(id, teacher.id);
    else publish(`homework-review:${teacher.id}`, "change", {});
  }
  return outcome;
}

export async function removeCheckpointAssignment(id: string, expectedStatus: string) {
  const teacher = await requireUser("TEACHER");
  const { t } = await getT();
  const result = await db.$transaction(async tx => {
    const [checkpoint] = await tx.$queryRaw<{ studentId: string; status: string; results: unknown }[]>`
      SELECT c."studentId", c.status, c.results FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
      WHERE c.id = ${id} AND c.kind = ${checkpointKind} AND s."teacherId" = ${teacher.id} FOR UPDATE OF c`;
    if (!checkpoint) return { ok: false as const, error: t("pl.checkpointUnavailable") };
    if (frozenCheckpoint(snapshot(checkpoint.results))) return { ok: false as const, error: t("pl.err.assessmentReadOnly") };
    if (checkpoint.status === checkpointRemovedStatus) return { ok: true as const };
    if (checkpoint.status !== expectedStatus || !(Object.values(checkpointStatus) as string[]).includes(checkpoint.status))
      return { ok: false as const, error: t("pl.checkpointStatusChanged") };

    await tx.checkpoint.update({ where: { id }, data: { status: checkpointRemovedStatus } });
    const now = new Date();
    await tx.notification.updateMany({ where: { userId: teacher.id, dedupe: reviewNoticeKey(id), doneAt: null },
      data: { doneAt: now, readAt: now } });
    return { ok: true as const, studentId: checkpoint.studentId };
  });
  if (result.ok && result.studentId) {
    publish(`homework-review:${teacher.id}`, "change", {});
    revalidatePath("/teacher/placement/templates");
    revalidatePath(reviewLink(id));
    revalidatePath("/teacher");
    revalidatePath("/teacher/homework");
    revalidatePath(`/teacher/students/${result.studentId}`);
    revalidatePath("/student");
    revalidatePath("/student/tests");
    revalidatePath("/student/progress");
    revalidatePath(`/student/checkpoints/${id}`);
  }
  return result.ok ? { ok: true as const } : result;
}

export async function saveCheckpointQuestionNote(id: string, itemId: string, input: unknown) {
  const teacher = await requireUser("TEACHER");
  const parsed = z.string().trim().min(1).max(1000).nullable().safeParse(input);
  if (!parsed.success) return { error: true };
  const saved = await db.$transaction(async tx => {
    if (!await lockCheckpointReview(tx, id, teacher.id)) return false;
    const checkpoint = await tx.checkpoint.findFirst({
      where: { id, status: { in: [checkpointStatus.review, checkpointStatus.done] } }, select: { results: true },
    });
    const data = snapshot(checkpoint?.results);
    if (!data || frozenCheckpoint(data) || !checkpointCards(data.definition).some(card => card.items.some(item => item.id === itemId))) return false;
    const questionNotes = { ...data.questionNotes };
    if (parsed.data === null) delete questionNotes[itemId];
    else questionNotes[itemId] = parsed.data;
    await tx.checkpoint.update({ where: { id }, data: { results: json({ ...data, questionNotes }) } });
    return true;
  });
  if (!saved) return { error: true };
  revalidatePath(reviewLink(id));
  return { ok: true };
}
