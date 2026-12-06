"use server";

import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireUser } from "../auth/session";
import { db } from "../db";
import { checkpointCards, checkpointResult, checkpointKind, checkpointStatus, checkpointTemplateSubject, maxImportBytes, validateDefinition, type Marks } from "./definition";
import { progress, snapshot, summary } from "./data";
import type { Stage } from "../roadmap/cefr";

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const answerInput = z.record(z.string().regex(/^\d+:\d+:\d+$/), z.object({ value: z.string().max(8000), unknown: z.boolean() }));
const token = z.string().uuid();

export async function saveCheckpointDraft(raw: unknown, rawTopic: string, operationId: string, studentId?: string, stage?: number, roadmapId?: string) {
  const teacher = await requireUser("TEACHER");
  const topic = typeof rawTopic === "string" ? rawTopic.trim() : "";
  if (!topic || topic.length > 200 || !token.safeParse(operationId).success) return { error: "Укажите тему среза." };
  let definition;
  try { definition = validateDefinition(raw); }
  catch (error) { return { error: (error as Error).message }; }

  if (!studentId) {
    await db.note.upsert({
      where: { id: operationId, userId: teacher.id, subject: checkpointTemplateSubject },
      create: { id: operationId, userId: teacher.id, subject: checkpointTemplateSubject, text: JSON.stringify({ definition, topic }) },
      update: {},
    });
    revalidatePath("/teacher/placement/templates");
    return { ok: true };
  }

  const result = await db.$transaction(async tx => {
    const [student] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Student" WHERE id = ${studentId} AND "teacherId" = ${teacher.id} AND "archivedAt" IS NULL FOR UPDATE`;
    if (!student) return { error: "Ученик недоступен." };
    if (await tx.checkpoint.findFirst({ where: { id: operationId, studentId, kind: checkpointKind }, select: { id: true } }))
      return { ok: true };
    const route = stage === undefined ? null : await tx.roadmap.findFirst({
      where: { studentId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, stages: true },
    });
    if (stage !== undefined && (!roadmapId || route?.id !== roadmapId || !Number.isInteger(stage) || stage < 0 || !(route?.stages as Stage[] | undefined)?.[stage]))
      return { error: "Маршрут изменился. Обновите страницу и выберите точку заново." };
    await tx.checkpoint.create({ data: {
      id: operationId, studentId, kind: checkpointKind, source: checkpointKind, status: checkpointStatus.assigned,
      results: json({ definition, topic, ...(route ? { routePoint: { roadmapId: route.id, stage } } : {}) }),
    } });
    return { ok: true };
  });
  revalidatePath(`/teacher/students/${studentId}`);
  revalidatePath("/student");
  revalidatePath("/student/tests");
  return result;
}

export async function updateCheckpointAttempt(id: string, index: number, inputs: unknown, mode: "save" | "submit", next: number) {
  const user = await requireUser("STUDENT");
  if (JSON.stringify(inputs)?.length > maxImportBytes) return { error: "Слишком длинный ответ." };
  const incoming = answerInput.safeParse(inputs);
  if (!incoming.success || !["save", "submit"].includes(mode) || !Number.isInteger(index) || !Number.isInteger(next))
    return { error: "Проверьте ответы и попробуйте снова." };

  return db.$transaction(async tx => {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
      WHERE c.id = ${id} AND c.kind = ${checkpointKind} AND s."userId" = ${user.id} FOR UPDATE OF c`;
    if (!locked) return { error: "Срез недоступен." };
    const cp = await tx.checkpoint.findUniqueOrThrow({ where: { id } });
    const data = snapshot(cp.results);
    if (!data) return { error: "Не удалось открыть срез." };
    if (cp.status !== checkpointStatus.assigned) return mode === "submit" ? { ok: true } : { error: "Срез уже отправлен." };
    const cards = checkpointCards(data.definition);
    const card = cards[index];
    if (!card || next < 0 || next >= cards.length || Math.abs(index - next) > 1 ||
      (mode === "submit" && index !== cards.length - 1)) return { error: "Неверный номер задания." };
    const state = progress(cp.answers);
    if (state.cursor !== index) return { error: "Срез открыт в другой вкладке. Обновите страницу." };
    for (const [key, answer] of Object.entries(incoming.data)) {
      const item = card.items.find(item => item.id === key);
      if (!item || (item.options && !answer.unknown && answer.value && !item.options.includes(answer.value)))
        return { error: "Ответ не соответствует заданию." };
      const value = answer.unknown ? "" : answer.value;
      state.answers[key] = { value, unknown: answer.unknown, first: state.answers[key]?.first ?? (value.trim() || undefined) };
    }
    const result = mode === "submit" ? checkpointResult(data.definition, state.answers) : null;
    await tx.checkpoint.update({ where: { id }, data: {
      answers: json({ ...state, cursor: next }),
      ...(result ? { status: result.pending ? checkpointStatus.review : checkpointStatus.done, takenAt: new Date(),
        results: json({ ...data, ...(result.pending ? {} : { scores: summary(result) }) }) } : {}),
    } });
    revalidatePath("/student");
    revalidatePath("/student/tests");
    if (result) {
      revalidatePath(`/teacher/students/${cp.studentId}`);
      revalidatePath("/student/progress");
    }
    return { ok: true };
  });
}

export async function confirmCheckpoint(id: string, input: unknown) {
  const teacher = await requireUser("TEACHER");
  const parsed = z.record(z.string().regex(/^\d+:\d+:\d+$/), z.boolean()).safeParse(input);
  if (!parsed.success) return { error: "Проверьте оценки." };
  return db.$transaction(async tx => {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
      WHERE c.id = ${id} AND c.kind = ${checkpointKind} AND s."teacherId" = ${teacher.id} FOR UPDATE OF c`;
    if (!locked) return { error: "Срез недоступен." };
    const cp = await tx.checkpoint.findUniqueOrThrow({ where: { id } });
    const data = snapshot(cp.results);
    if (!data || (cp.status !== checkpointStatus.done && cp.status !== checkpointStatus.review)) return { error: "Ученик ещё не отправил ответы." };
    const answers = progress(cp.answers).answers;
    const existing = checkpointResult(data.definition, answers);
    const marks: Marks = { ...data.marks };
    for (const [key, value] of Object.entries(parsed.data)) {
      const row = existing.rows.find(row => row.id === key);
      if (!row || row.unknown || !row.value.trim()) return { error: "Можно оценить только отправленный ответ." };
      marks[key] = value;
    }
    const result = checkpointResult(data.definition, answers, marks);
    if (result.pending) return { error: "Оцените все открытые ответы перед публикацией." };
    await tx.checkpoint.update({ where: { id }, data: { status: checkpointStatus.done, results: json({ ...data, marks, scores: summary(result) }) } });
    revalidatePath(`/teacher/students/${cp.studentId}`);
    revalidatePath(`/student/checkpoints/${id}`);
    revalidatePath("/student/tests");
    revalidatePath("/student/progress");
    return { ok: true };
  });
}
