import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { linkedSource, conditionCards, conditionTaskIds, egeConditionScope, hasVerifiedFiles, lockConditionTasks, readEgeCondition,
  sourceDetails, type Scope } from "./ege-condition-server";
import { gradingFacts, speaking4Confirmation, speaking4Draft, type Speaking4Condition, type Speaking4Confirmation,
  type Speaking4Preview, type Speaking4State } from "./ege-speaking-4";
import { classroomHomework, homeworkTaskIds } from "./class/homework-template";
import { homeworkBatchesForTasks } from "./class/homework-batches";
import { isAssignedHomeworkTask } from "./homework-review";
import { imageAnswerOn } from "./tasks/image-answer";

type Client = Prisma.TransactionClient;
type Selection = { slot?: string; taskId: string; batchId?: string };

export async function speaking4Scope(client: Client, lessonId: string, teacherId: string, selection: Selection) {
  // The condition belongs to an exercise. No student answer or teacher feedback is needed.
  const lesson = await client.lessonInstance.findFirst({
    where: { id: lessonId, teacherId, studentId: { not: null }, status: { in: ["DONE", "PLANNED"] } },
    select: { templateId: true, live: true, homework: true },
  });
  if (!lesson?.homework) return null;
  const homework = classroomHomework(lesson.homework, lesson.live, lesson.templateId);
  const target = await client.task.findFirst({ where: { id: selection.taskId, hidden: false,
    template: { unit: { course: { teacherId } } }, type: { in: ["essay", "record", "speak", "image"] } } });
  if (!target || (target.templateId !== lesson.templateId && !homeworkTaskIds(homework).includes(target.id))
      || !isAssignedHomeworkTask(target, homework) ||
      (target.type === "speak" && (target.options as { aiTalk?: boolean } | null)?.aiTalk) ||
      (target.type === "image" && !imageAnswerOn(target))) return null;
  const batch = homeworkBatchesForTasks(homework.batches, [target.id])[0];
  if (!batch || (selection.batchId && selection.batchId !== batch.id)) return null;
  return egeConditionScope(client, teacherId, target, homework, undefined, true, selection.slot);
}

export async function savedSpeaking4Condition(client: Client, scope: Scope) {
  const cache = await client.aiCache.findUnique({ where: { key: scope.key }, select: { value: true } });
  const parsed = speaking4Confirmation.safeParse(cache?.value);
  return parsed.success ? parsed.data : undefined;
}

export async function currentSpeaking4Condition(client: Client, scope: Scope, saved?: Speaking4Confirmation) {
  const source = saved && await sourceDetails(client, scope, saved.sourceId);
  return saved && source && source.sourceRevision === saved.sourceRevision && hasVerifiedFiles(source) ? saved : undefined;
}

export async function speaking4State(client: Client, scope: Scope): Promise<Speaking4State> {
  const saved = await savedSpeaking4Condition(client, scope);
  const confirmed = await currentSpeaking4Condition(client, scope, saved);
  const cards = await conditionCards(client, scope, saved?.sourceId);
  return { linked: process.env.EGE_LINKED_SOURCE === "1" && !saved ? linkedSource(scope, cards) : undefined,
    sources: scope.sources.map(({ id, title, type }) => ({ id, title: title ||
      (id === scope.essay.id ? "Само упражнение" : type === "image" ? "Изображение" : "Текст задания") })),
    recommended: scope.recommended, confirmed, previousBinding: saved?.editRevision ?? saved?.binding,
    cards,
  };
}

export async function readSpeaking4(client: Client, scope: Scope, sourceId: string): Promise<Speaking4Preview | null> {
  const source = await sourceDetails(client, scope, sourceId);
  if (!source || !hasVerifiedFiles(source) || (!source.parts && source.files.length > 2)) return null;
  const preview = await readEgeCondition(client, scope, sourceId);
  if (!preview || preview.sourceRevision !== source.sourceRevision) return null;
  const ownPrompt = source.parts || scope.essay.id === sourceId ? "" : [scope.essay.title, scope.essay.content].join("\n");
  const text = [ownPrompt, preview.text].filter(Boolean).join("\n").trim();
  return { text, originalText: preview.originalText, originalImages: preview.originalImages, sourceRevision: preview.sourceRevision,
    draft: speaking4Draft(text, source.attachments.map(({ caption }) => caption)) };
}

// Called inside the lesson transaction. Re-read the assignment and sources after locking.
export async function confirmSpeaking4(tx: Client, lessonId: string, teacherId: string, input: Selection & {
  sourceId: string; sourceRevision: string; expectedBinding?: string; condition: Speaking4Condition; options?: Speaking4Confirmation["options"];
}) {
  await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lessonId} AND "teacherId" = ${teacherId} FOR SHARE`;
  const ids = conditionTaskIds(input.taskId, input.sourceId);
  if (!ids) return { status: 409 } as const;
  await lockConditionTasks(tx, teacherId, ids);
  const scope = await speaking4Scope(tx, lessonId, teacherId, input);
  if (!scope) return { status: 404 } as const;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope.key}, 0))`;
  const source = await sourceDetails(tx, scope, input.sourceId);
  if (!source || !hasVerifiedFiles(source) || (!source.parts && source.files.length > 2) || source.sourceRevision !== input.sourceRevision)
    return { status: 409 } as const;
  const saved = await savedSpeaking4Condition(tx, scope);
  if ((saved?.editRevision ?? saved?.binding) !== input.expectedBinding) return { status: 409 } as const;
  const same = saved && saved.sourceId === input.sourceId && saved.sourceRevision === source.sourceRevision &&
    JSON.stringify(gradingFacts(saved.condition)) === JSON.stringify(gradingFacts(input.condition));
  const options = input.options ?? (same ? saved.options : undefined);
  const confirmation = { ...(options?.length ? { options } : {}), sourceId: input.sourceId, sourceRevision: source.sourceRevision,
    ...(same ? { binding: saved.binding, editRevision: randomUUID() } : { binding: randomUUID() }), condition: input.condition };
  await tx.aiCache.upsert({ where: { key: scope.key }, create: { key: scope.key, value: confirmation }, update: { value: confirmation } });
  return { status: 200, confirmation } as const;
}
