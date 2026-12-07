"use server";

import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { requireUser } from "../auth/session";
import { aiCode, aiCtx } from "../ai/ctx";
import { llmFor } from "../ai/gateway";
import { modelsFor } from "../ai/models";
import { runCheck, scrubWithMap, unscrub, type CheckInput } from "../ai/check-core";
import { getT } from "../i18n/server";
import { progress, snapshot } from "./data";
import { checkpointCards, checkpointKind, checkpointStatus } from "./definition";
import { checkpointAnnotations, checkpointLanguagePrompts, type CheckpointLanguage } from "./language";

const editable = [checkpointStatus.review, checkpointStatus.done];
const maxTranscript = 12000;

function responseData(results: unknown, answers: unknown, itemId: string) {
  const data = snapshot(results);
  if (!data) return;
  const card = checkpointCards(data.definition).find(card => card.items.some(item => item.id === itemId));
  if (!card || (card.type !== "record" && card.type !== "open" && card.type !== "essay")) return;
  const question = card.items.find(item => item.id === itemId)?.question;
  const answer = progress(answers).answers[itemId];
  if (!answer || answer.unknown) return;
  const language = data.language?.[itemId] ?? {};
  const recording = card.type === "record" ? answer.recording : undefined;
  const text = card.type === "record" ? language.transcript ?? "" : answer.value;
  const type = card.type === "record" ? "speech_transcript" : card.type === "essay" ? "essay" : "open_answer";
  return { data, recording, text, type, taskPrompt: [card.title, question].filter(Boolean).join("\n"), focus: card.topic ?? "", language } as const;
}

async function saveLanguage(id: string, itemId: string, teacherId: string,
  change: (item: NonNullable<ReturnType<typeof responseData>>) => CheckpointLanguage | undefined) {
  return db.$transaction(async tx => {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
      WHERE c.id = ${id} AND c.kind = ${checkpointKind} AND s."teacherId" = ${teacherId} FOR UPDATE OF c`;
    if (!locked) return;
    const row = await tx.checkpoint.findFirst({ where: { id, status: { in: editable } }, select: { results: true, answers: true } });
    const current = row && responseData(row.results, row.answers, itemId);
    const language = current && change(current);
    if (!current || !language) return;
    const results = { ...current.data, language: { ...current.data.language, [itemId]: language } };
    await tx.checkpoint.update({ where: { id }, data: { results: results as unknown as Prisma.InputJsonValue } });
    return language;
  });
}

export async function saveCheckpointTranscript(id: string, itemId: string, recording: string, previous: string, transcript: string) {
  const teacher = await requireUser("TEACHER");
  if (typeof transcript !== "string" || transcript.length > maxTranscript) return { error: "Расшифровка слишком длинная." };
  const clean = transcript.trim();
  const language = await saveLanguage(id, itemId, teacher.id, item => {
    if (item.type !== "speech_transcript" || !item.recording || item.recording !== recording || item.text !== previous) return;
    return item.text === clean ? item.language : { transcript: clean };
  });
  return language ? { language } : { error: "Ответ изменился или недоступен. Обновите страницу." };
}

export async function reviewCheckpointLanguage(id: string, itemId: string) {
  const teacher = await requireUser("TEACHER");
  const { t, lang } = await getT();
  const row = await db.checkpoint.findFirst({
    where: { id, kind: checkpointKind, status: { in: editable }, student: { teacherId: teacher.id } },
    select: { results: true, answers: true, student: { select: { name: true, lastName: true } } },
  });
  const item = row && responseData(row.results, row.answers, itemId);
  if (!row || !item?.text.trim()) return { error: t("ai.err.noAnswer") };
  const names = [row.student.name, row.student.lastName, teacher.name, teacher.lastName];
  const scrubbed = scrubWithMap(item.text, names);
  const input: CheckInput = {
    task_type: item.type, level: item.data.definition.level, exam: "none", exam_criteria: "", teacher_notes: "",
    task_prompt: scrubWithMap(item.taskPrompt.slice(0, 4000), names).text,
    lesson_focus: scrubWithMap(item.focus, names).text,
    student_text: scrubbed.text,
  };
  try {
    const result = await runCheck(llmFor("check", await aiCtx(teacher)), modelsFor("check", input.level), input, checkpointLanguagePrompts(lang));
    const draft = checkpointAnnotations(unscrub(result.result, scrubbed, item.text).edits);
    const language = await saveLanguage(id, itemId, teacher.id, current => {
      if (current.text !== item.text || current.recording !== item.recording) return;
      return { ...current.language, draft };
    });
    return language ? { language } : { error: "Ответ изменился во время проверки. Запустите её ещё раз." };
  } catch (error) {
    return { error: t(`ai.err.${aiCode(error)}`) };
  }
}
