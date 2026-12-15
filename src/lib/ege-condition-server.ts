import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Prisma, Task } from "@prisma/client";
import sharp from "sharp";
import { isExerciseImage, readExerciseFile } from "./ai/exercise-file";
import type { classroomHomework } from "./class/homework-template";
import { readStoredWithinLimit } from "./storage";
import {
  egeConditionConfirmation, extractEgeConditionData, extractEgeImageTable, inferEgeConditionVariant,
  type EgeConditionConfirmation, type EgeConditionPreview, type EgeConditionState,
} from "./ege-condition";
import { ege38Rows, inspectEge38Condition, type Ege38Condition } from "./ege-writing-38";
import { homeworkBatchesForTasks } from "./class/homework-batches";
import { assignedHomeworkTasks } from "./tasks/homework-selection";
import type { TaskOptions } from "./tasks/catalog";

type Material = Pick<Task, "id" | "type" | "templateId" | "title" | "content" | "options" | "order" | "section" | "hidden" | "rubricId">;
export type Scope = { speaking4?: boolean; teacherId: string; essay: Material; sources: Material[]; recommended?: string; key: string };
type ClassHomework = ReturnType<typeof classroomHomework>;
const allowedTypes = new Set(["text", "info", "note", "image"]);
const localImageKey = /^\/api\/files\/(\d{4}\/(?:0[1-9]|1[0-2])\/[\w-]{24}\.(?:png|jpg|webp))$/u;
const verifiedImageTypes = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const;

function images(source: Material) {
  const options = (source.options ?? {}) as TaskOptions;
  return Array.isArray(options.images) && options.images.length
    ? options.images.filter((image) => typeof image?.src === "string").map(({ src, caption }) => ({
      src, caption: typeof caption === "string" ? caption : "",
    }))
    : typeof options.src === "string" && options.src ? [{ src: options.src, caption: "" }] : [];
}

function visible(source: Material) {
  return !source.hidden && !(source.options as TaskOptions | null)?.teacherOnly;
}

export async function egeConditionScope(client: Prisma.TransactionClient, teacherId: string, essay: Material,
  homework: ClassHomework, batchIdOrder?: string[], speaking4 = false): Promise<Scope | null> {
  const template = await client.lessonTemplate.findFirst({
    where: { id: essay.templateId, unit: { course: { teacherId } } },
    select: { sections: true, tasks: { orderBy: [{ order: "asc" }, { id: "asc" }] } },
  });
  const currentEssay = template?.tasks.find((task) => task.id === essay.id && task.type === (speaking4 ? essay.type : "essay"));
  if (!template || !currentEssay || !visible(currentEssay)) return null;
  const valid = template.tasks.filter(visible);
  const removed = new Set(homework.removedTaskIds);
  const assigned = assignedHomeworkTasks(valid, homework);
  const batchIds = speaking4 ? homeworkBatchesForTasks(homework.batches, assigned.map(task => task.id))
    .find(batch => batch.taskIds.includes(essay.id))?.taskIds : batchIdOrder;
  if (speaking4 && !batchIds) return null;
  const batch = batchIds ? new Set(batchIds) : null;
  const rank = new Map(homework.taskOrder.map((id, index) => [id, index]));
  const homeworkOrder = assigned
    .filter(({ id }) => !batch || batch.has(id))
    .sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
  const sections = Array.isArray(template.sections)
    ? template.sections.flatMap((section) => section && typeof section === "object" && "id" in section &&
      typeof section.id === "string" ? [section.id] : []) : [];
  const lessonOrder = valid.filter((task) => task.section === "lesson" && !removed.has(task.id))
    .sort((a, b) => Math.max(0, sections.indexOf(a.rubricId ?? "")) - Math.max(0, sections.indexOf(b.rubricId ?? "")));
  const eligible = (task: Material) => task.id !== essay.id && allowedTypes.has(task.type) && (!!task.content.trim() || images(task).length > 0);
  const nearestAbove = (ordered: Material[]) => {
    const at = ordered.findIndex((task) => task.id === essay.id);
    return at >= 0 ? ordered.slice(0, at).findLast(eligible)?.id : undefined;
  };
  const recommended = nearestAbove(homeworkOrder) ?? nearestAbove(lessonOrder) ??
    (!images(currentEssay).length && currentEssay.section === "homework" ? lessonOrder.findLast(eligible)?.id : undefined);
  const candidates = [...homeworkOrder, ...lessonOrder].filter(eligible);
  const sources = [...new Map(candidates.map((source) => [source.id, source])).values()];
  if (speaking4) {
    sources.unshift(currentEssay);
    return { speaking4, teacherId, essay: currentEssay, sources,
      key: `ege-speaking4-condition:v1:${teacherId}:${essay.templateId}:${essay.id}`,
      recommended: images(currentEssay).length || !recommended ? currentEssay.id : recommended };
  }
  if (images(currentEssay).length) sources.unshift(currentEssay);
  const key = `ege38-condition:v1:${teacherId}:${essay.templateId}:${essay.id}`;
  return { teacherId, essay: currentEssay, sources, key, recommended: recommended ?? (images(currentEssay).length ? currentEssay.id : undefined) };
}

export async function sourceDetails(client: Prisma.TransactionClient, scope: Scope, sourceId: string) {
  const source = scope.sources.find(({ id }) => id === sourceId);
  if (!source) return null;
  // A separate text instruction can refer to the two pictures attached to the monologue.
  // Never mix two different sets of pictures. Prefer those belonging to the selected source.
  const sourceImages = images(source);
  const targetImages = scope.speaking4 && source.id !== scope.essay.id ? images(scope.essay) : [];
  const attachments = sourceImages.length ? sourceImages : targetImages;
  const keys = attachments.map(({ src }) => localImageKey.exec(src)?.[1]);
  const rows = keys.length ? await client.upload.findMany({
    where: { ownerId: scope.teacherId, path: { in: keys.filter((key): key is string => key !== undefined) } },
    select: { id: true, path: true, mime: true, size: true },
  }) : [];
  const files = keys.map((key) => rows.find((row) => row.path === key));
  const sourceRevision = createHash("sha256").update(JSON.stringify([
    ...(scope.speaking4 ? ["speaking4-v2", scope.essay.title, scope.essay.type, source.title, targetImages] : ["ege-source-v1"]), scope.essay.id, scope.essay.content, scope.essay.templateId, source.id, source.type, source.content, source.section,
    source.rubricId, attachments, files.map((file) => file && [file.id, file.mime, file.size]),
  ])).digest("hex");
  return { source, attachments, sourceRevision, files };
}

export async function egeConditionSourceRevision(client: Prisma.TransactionClient, scope: Scope, sourceId: string) {
  return (await sourceDetails(client, scope, sourceId))?.sourceRevision;
}

export function hasVerifiedFiles(details: NonNullable<Awaited<ReturnType<typeof sourceDetails>>>) {
  return details.files.every((file) => file && verifiedImageTypes[file.path.split(".").at(-1) as keyof typeof verifiedImageTypes] === file.mime);
}

async function previousConfirmation(client: Prisma.TransactionClient, scope: Scope): Promise<EgeConditionConfirmation | undefined> {
  const record = await client.aiCache.findUnique({ where: { key: scope.key }, select: { value: true } });
  const checked = egeConditionConfirmation.safeParse(record?.value);
  return checked.success && ege38Rows(checked.data.condition) ? checked.data : undefined;
}

export async function currentCondition(client: Prisma.TransactionClient, scope: Scope) {
  const previous = await previousConfirmation(client, scope);
  if (!previous) return {};
  const details = await sourceDetails(client, scope, previous.sourceId);
  return details?.sourceRevision === previous.sourceRevision && hasVerifiedFiles(details) ? { confirmed: previous }
    : { needsReview: true, previousBinding: previous.binding, previousSourceId: previous.sourceId };
}

export async function egeConditionState(client: Prisma.TransactionClient, scope: Scope): Promise<EgeConditionState> {
  return { sources: scope.sources.map((source) => ({ id: source.id,
    title: source.id === scope.essay.id ? "Вложение сочинения" : source.title || (source.type === "image" ? "Изображение" : "Текст задания"),
    section: source.section === "lesson" ? "lesson" : "homework", hasImages: images(source).length > 0,
  })), recommended: scope.recommended, ...await currentCondition(client, scope) };
}

export async function readEgeCondition(client: Prisma.TransactionClient, scope: Scope, sourceId: string): Promise<EgeConditionPreview | null> {
  const details = await sourceDetails(client, scope, sourceId);
  if (!details) return null;
  const { sourceRevision, source, attachments, files } = details;
  const originalText = (scope.speaking4 ? [source.title, source.content] : [source.content, ...attachments.map(({ caption }) => caption)]).filter(Boolean).join("\n\n").slice(0, 6500).trim();
  const originalImages: string[] = [];
  const parts: string[] = originalText ? [originalText] : [];
  const structuredTables: string[] = [];
  const transcribedTables = [extractEgeConditionData(originalText)];
  // When OCR cannot parse an attached image, retain the original in the form for manual transcription.
  const bytes = files.reduce((total, file) => total + (file?.size ?? 0), 0);
  const deadline = Date.now() + 40_000;
  for (const file of files.slice(0, 2)) {
    if (!file) continue;
    const ext = file.path.split(".").at(-1) as keyof typeof verifiedImageTypes;
    if (verifiedImageTypes[ext] !== file.mime) continue;
    originalImages.push(`/api/files/${file.path}`);
    if (files.length > 2 || bytes > 10 * 1024 * 1024) continue;
    const input = await readStoredWithinLimit(file.path, Math.min(file.size, 10 * 1024 * 1024));
    if (!input || input.length !== file.size || !isExerciseImage(input)) continue;
    const image = await sharp(input, { limitInputPixels: 12_000_000, failOn: "error" }).metadata().catch(() => null);
    if (!image?.width || !image.height || image.width * image.height > 12_000_000 ||
        (image.pages ?? 1) !== 1 || image.format !== (ext === "jpg" ? "jpeg" : ext)) continue;
    const output = await readExerciseFile(input, 1, { deadline, imageLayout: true });
    if ("text" in output) {
      parts.push(output.text);
      if (scope.speaking4) continue;
      const aligned = output.imageWords ? extractEgeImageTable(output.imageWords) : "";
      if (aligned) structuredTables.push(aligned);
      else if (aligned !== null) transcribedTables.push(extractEgeConditionData(output.text, false));
    }
  }
  const combined = parts.join("\n\n");
  if (scope.speaking4) return { sourceRevision, originalText, originalImages, text: combined.slice(0, 6500), data: "" };
  const tables = [...structuredTables, ...transcribedTables].filter(Boolean).map((table) => table.split("\n"));
  const longest = tables.sort((a, b) => b.length - a.length)[0];
  // Two conflicting tables in the source need a teacher's decision.
  const data = longest && tables.every((table) => table.every((row) => longest.includes(row))) ? longest.join("\n") : "";
  const variant = inferEgeConditionVariant(combined, structuredTables.length > 0 && !!data);
  return { sourceRevision, originalText, originalImages, text: combined.slice(0, 6500),
    data: data.slice(0, 2500), variant };
}

export async function confirmEgeCondition(client: Prisma.TransactionClient, scope: Scope, input: {
  sourceId: string; sourceRevision: string; expectedBinding?: string; condition: Ege38Condition;
}) {
  await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope.key}, 0))`;
  await client.$queryRaw`SELECT id FROM "Task" WHERE id IN (${scope.essay.id}, ${input.sourceId}) ORDER BY id FOR SHARE`;
  const source = scope.sources.find(({ id }) => id === input.sourceId);
  const { variantIssue, textIssue, dataIssue } = inspectEge38Condition(input.condition);
  if (!source || textIssue || dataIssue) return { status: 422 } as const;
  const fresh = await client.task.findMany({ where: { id: { in: [source.id, scope.essay.id] }, templateId: scope.essay.templateId,
    template: { unit: { course: { teacherId: scope.teacherId } } } } });
  const essay = fresh.find(({ id }) => id === scope.essay.id);
  const current = fresh.find(({ id }) => id === source.id);
  if (!essay || !current || essay.type !== "essay" || !visible(essay) || !visible(current) ||
      current.section !== source.section || current.rubricId !== source.rubricId || current.type !== source.type) return { status: 409 } as const;
  const details = await sourceDetails(client, { ...scope, essay, sources: [current] }, input.sourceId);
  const previous = await previousConfirmation(client, scope);
  if (!details || details.sourceRevision !== input.sourceRevision ||
      previous?.binding !== input.expectedBinding) return { status: 409 } as const;
  if (!hasVerifiedFiles(details)) return { status: 422 } as const;
  if (previous?.sourceRevision === input.sourceRevision && sameEgeCondition(previous.condition, input.condition))
    return { status: 200, confirmation: previous } as const;
  if (variantIssue) return { status: 422 } as const;
  const confirmation: EgeConditionConfirmation = { sourceId: source.id, sourceRevision: details.sourceRevision,
    binding: randomUUID(), condition: input.condition };
  await client.aiCache.upsert({
    where: { key: scope.key }, create: { key: scope.key, value: confirmation }, update: { value: confirmation },
  });
  return { status: 200, confirmation } as const;
}

export function sameEgeCondition(first: Ege38Condition, second: Ege38Condition) {
  return first.variant === second.variant && first.text === second.text && first.data === second.data;
}

/** In a short transaction, prevent a simultaneous confirmation from replacing the reviewed binding. */
export async function checkEgeConditionBinding(client: Prisma.TransactionClient, scope: Scope | null, binding: string, condition: Ege38Condition) {
  if (!scope) return false;
  await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope.key}, 0))`;
  const previous = await previousConfirmation(client, scope);
  if (!previous || previous.binding !== binding || !sameEgeCondition(previous.condition, condition)) return false;
  if (!scope.sources.some(({ id }) => id === previous.sourceId)) return false;
  await client.$queryRaw`SELECT id FROM "Task" WHERE id IN (${scope.essay.id}, ${previous.sourceId}) ORDER BY id FOR SHARE`;
  const tasks = await client.task.findMany({ where: { id: { in: [scope.essay.id, previous.sourceId] }, templateId: scope.essay.templateId,
    template: { unit: { course: { teacherId: scope.teacherId } } } } });
  const essay = tasks.find(({ id }) => id === scope.essay.id);
  const source = tasks.find(({ id }) => id === previous.sourceId);
  if (!essay || !source || essay.type !== "essay" || !visible(essay) || !visible(source)) return false;
  const details = await sourceDetails(client, { ...scope, essay, sources: [source] }, previous.sourceId);
  return details?.sourceRevision === previous.sourceRevision && hasVerifiedFiles(details);
}
