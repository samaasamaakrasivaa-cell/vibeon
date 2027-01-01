import { isArchivedMaterial, originalMaterialSection } from "./tasks/archived-material";
import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { Prisma, type Task, type Upload } from "@prisma/client";
import sharp from "sharp";
import { isExerciseImage, readExerciseFile } from "./ai/exercise-file";
import type { classroomHomework } from "./class/homework-template";
import { readStoredWithinLimit } from "./storage";
import {
  egeConditionConfirmation, extractEgeConditionData, extractEgeImageTable, inferEgeConditionVariant,
  type EgeConditionConfirmation, type EgeConditionPreview, type EgeConditionState,
} from "./ege-condition";
import { ege38Rows, inspectEge38Condition, type Ege38Condition } from "./ege-writing-38";
import { normalizeWriting38Prompt } from "./ege-prompt-structure";
import { lessonSourceId, parseSourceId, type SourceCard } from "./ege-source";
import { homeworkBatchesForTasks } from "./class/homework-batches";
import { assignedHomeworkTasks } from "./tasks/homework-selection";
import { numbered, type TaskOptions } from "./tasks/catalog";
import { imageAnswerOn } from "./tasks/image-answer";

const writingConditionTask = (task: { type: string; options?: unknown }) => task.type === "essay" || imageAnswerOn(task);

type Material = Pick<Task, "id" | "type" | "templateId" | "title" | "content" | "options" | "order" | "section" | "hidden" | "rubricId">;
export type Scope = { letter?: boolean; linkedSlide?: number; speaking4?: boolean; teacherId: string; essay: Material; sources: Material[]; recommended?: string; key: string;
  sectionTitles?: Map<string, string>; numbers?: Map<string, number>; positions?: Map<string, number> };
type ClassHomework = ReturnType<typeof classroomHomework>;
const allowedTypes = new Set(["text", "info", "note", "image"]);
const localImageKey = /^\/api\/files\/(\d{4}\/(?:0[1-9]|1[0-2])\/[\w-]{24}\.(?:png|jpg|webp))$/u;
const verifiedImageTypes = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const;

function images(source: Material) {
  const options = (source.options ?? {}) as TaskOptions;
  return Array.isArray(options.images) && options.images.length
    ? options.images.map((image) => ({
      // Invalid entries stay in their original positions. Never shift a later answer onto another slide.
      src: typeof image?.src === "string" ? image.src : "", caption: typeof image?.caption === "string" ? image.caption : "",
    }))
    : typeof options.src === "string" && options.src ? [{ src: options.src, caption: "" }] : [];
}

function visible(source: Material) {
  return !source.hidden && !(source.options as TaskOptions | null)?.teacherOnly;
}

const sectionKey = (task: Material) => originalMaterialSection(task.section) === "homework" ? "homework" : `${originalMaterialSection(task.section)}:${task.rubricId ?? ""}`;

export async function egeConditionScope(client: Prisma.TransactionClient, teacherId: string, essay: Material,
  homework: ClassHomework, batchIdOrder?: string[], speaking4 = false, slot?: string): Promise<Scope | null> {
  const template = await client.lessonTemplate.findFirst({
    where: { id: essay.templateId, unit: { course: { teacherId } } },
    select: { sections: true, tasks: { orderBy: [{ order: "asc" }, { id: "asc" }] } },
  });
  const currentEssay = template?.tasks.find((task) => task.id === essay.id && (speaking4 ? task.type === essay.type : writingConditionTask(task)));
  if (!template || !currentEssay || !visible(currentEssay)) return null;
  const valid = template.tasks.filter(visible);
  const removed = new Set(homework.removedTaskIds);
  const assigned = assignedHomeworkTasks(valid, homework);
  // Previously confirmed exam conditions can reference a removed source card.
  // Retain that exact source and its original placement fingerprint, rather
  // than invalidating a historical review because the Builder archived it.
  const pictures = (currentEssay.options as TaskOptions | null)?.images;
  const carousel = imageAnswerOn(currentEssay) && Array.isArray(pictures) && pictures.length > 1;
  const linkedSlide = imageAnswerOn(currentEssay)
    ? carousel ? slot && /^(0|[1-9]\d{0,3})$/.test(slot) ? Number(slot) : undefined : 0
    : images(currentEssay).length === 1 ? 0 : undefined;
  if ((process.env.EGE_LINKED_SOURCE === "1" || process.env.EGE_WRITING_37 === "1") && carousel && slot !== undefined && (linkedSlide === undefined || !pictures[linkedSlide])) return null;
  const key = `${speaking4 ? "ege-speaking4-condition" : "ege38-condition"}:v1:${teacherId}:${essay.templateId}:${essay.id}` + (process.env.EGE_LINKED_SOURCE === "1" && carousel && slot ? ":slide:" + slot : "");
  const previous = await client.aiCache.findUnique({ where: { key }, select: { value: true } });
  const saved = egeConditionConfirmation.safeParse(previous?.value);
  const priorSources = new Set(saved.success ? conditionTaskIds(essay.id, saved.data.sourceId) ?? [] : []);
  const historicalSource = (task: Material) => isArchivedMaterial(task.section) &&
    (priorSources.has(task.id) || isArchivedMaterial(currentEssay.section) && sectionKey(task) === sectionKey(currentEssay));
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
  const lessonOrder = valid.filter((task) => (task.section === "lesson" || historicalSource(task) && originalMaterialSection(task.section) === "lesson") && !removed.has(task.id))
    .sort((a, b) => Math.max(0, sections.indexOf(a.rubricId ?? "")) - Math.max(0, sections.indexOf(b.rubricId ?? "")));
  const eligible = (task: Material) => task.id !== essay.id && allowedTypes.has(task.type) && (!!task.content.trim() || images(task).length > 0);
  const nearestAbove = (ordered: Material[]) => {
    const at = ordered.findIndex((task) => task.id === essay.id);
    return at >= 0 ? ordered.slice(0, at).findLast(eligible)?.id : undefined;
  };
  const recommended = nearestAbove(homeworkOrder) ?? nearestAbove(lessonOrder) ??
    (!images(currentEssay).length && currentEssay.section === "homework" ? lessonOrder.findLast(eligible)?.id : undefined);
  const candidates = [...homeworkOrder, ...lessonOrder, ...valid.filter(historicalSource)].filter(eligible);
  const sources = [...new Map(candidates.map((source) => [source.id, source])).values()];
  const sectionTitles = new Map(Array.isArray(template.sections) ? template.sections.flatMap((section) =>
    section && typeof section === "object" && "id" in section && typeof section.id === "string" && "title" in section && typeof section.title === "string"
      ? [[section.id, section.title] as const] : []) : []);
  const sorted = [...homeworkOrder.filter((task) => task.section === "homework"), ...lessonOrder];
  const positions = new Map(sorted.map((task, index) => [task.id, index]));
  const counters = new Map<string, number>();
  const numbers = new Map(sorted.map((task) => {
    const key = sectionKey(task);
    if (!numbered({ type: task.type, title: task.title })) return [task.id, 0] as const;
    const number = (counters.get(key) ?? 0) + 1;
    counters.set(key, number);
    return [task.id, number] as const;
  }));
  if (speaking4) {
    sources.unshift(currentEssay);
    return { linkedSlide, speaking4, teacherId, essay: currentEssay, sources, sectionTitles, numbers, positions,
      key,
      recommended: images(currentEssay).length || !recommended ? currentEssay.id : recommended };
  }
  if (images(currentEssay).length) sources.unshift(currentEssay);
  return { linkedSlide, teacherId, essay: currentEssay, sources, sectionTitles, numbers, positions, key,
    recommended: recommended ?? (images(currentEssay).length ? currentEssay.id : undefined) };
}

type Attachment = ReturnType<typeof images>[number];
type UploadMeta = Pick<Upload, "id" | "path" | "mime" | "size">;
type SourceDetails = { source: Material; attachments: Attachment[]; sourceRevision: string; files: (UploadMeta | undefined)[];
  parts?: { text: string; imageIndex?: number }[] };

async function ownedFiles(client: Prisma.TransactionClient, teacherId: string, attachments: Attachment[]) {
  const keys = attachments.map(({ src }) => localImageKey.exec(src)?.[1]);
  const paths = [...new Set(keys.filter((key): key is string => key !== undefined))];
  const rows = paths.length ? await client.upload.findMany({
    where: { ownerId: teacherId, path: { in: paths } }, select: { id: true, path: true, mime: true, size: true },
  }) : [];
  const byPath = new Map(rows.map((file) => [file.path, file]));
  return keys.map((key) => key === undefined ? undefined : byPath.get(key));
}

const verifiedImage = (file: UploadMeta | undefined): file is UploadMeta => !!file &&
  verifiedImageTypes[file.path.split(".").at(-1) as keyof typeof verifiedImageTypes] === file.mime;

function availableMaterial(scope: Scope, taskId: string) {
  return taskId === scope.essay.id ? scope.essay : scope.sources.find(({ id }) => id === taskId);
}

export function conditionTaskIds(targetId: string, sourceId: string) {
  const selection = parseSourceId(sourceId);
  if (selection?.mode === "invalid") return null;
  return [...new Set([targetId, ...(!selection ? [sourceId] : selection.mode === "lesson" ? selection.items.map(({ taskId }) => taskId) : [])])];
}

export async function lockConditionTasks(client: Prisma.TransactionClient, teacherId: string, ids: string[]) {
  await client.$queryRaw`SELECT t.id FROM "Task" t
    JOIN "LessonTemplate" l ON l.id = t."templateId" JOIN "Unit" u ON u.id = l."unitId" JOIN "Course" c ON c.id = u."courseId"
    WHERE c."teacherId" = ${teacherId} AND t.id IN (${Prisma.join(ids)}) ORDER BY t.id FOR SHARE OF t`;
}

export async function sourceDetails(client: Prisma.TransactionClient, scope: Scope, sourceId: string): Promise<SourceDetails | null> {
  const selection = parseSourceId(sourceId);
  if (selection?.mode === "invalid") return null;
  if (selection) {
    const parts: NonNullable<SourceDetails["parts"]> = [];
    const attachments: Attachment[] = [];
    const fingerprints = [];
    for (const { taskId, slide } of selection.mode === "lesson" ? selection.items : []) {
      const task = availableMaterial(scope, taskId);
      if (!task || !visible(task) || task.templateId !== scope.essay.templateId) return null;
      const identity = [task.id, slide, task.type, task.title, originalMaterialSection(task.section), task.rubricId];
      if (slide === -1) {
        const text = task.content.trim() || task.title.trim();
        if (!text) return null;
        parts.push({ text: text.slice(0, 6500) });
        fingerprints.push([...identity, text]);
      } else {
        const attachment = images(task)[slide];
        if (!attachment) return null;
        parts.push({ text: attachment.caption.slice(0, 6500), imageIndex: attachments.length });
        attachments.push(attachment);
        fingerprints.push([...identity, attachment]);
      }
    }
    const files = await ownedFiles(client, scope.teacherId, attachments);
    const target = scope.essay;
    const sourceRevision = createHash("sha256").update(JSON.stringify([
      scope.speaking4 ? "speaking4-selection-v1" : "ege38-selection-v1", scope.teacherId,
      target.id, target.type, target.title, target.content, target.templateId, sourceId, fingerprints,
      files.map((file) => file && [file.id, file.mime, file.size]),
    ])).digest("hex");
    return { source: target, attachments, sourceRevision, files, parts };
  }
  const source = scope.sources.find(({ id }) => id === sourceId);
  if (!source) return null;
  // A separate text instruction can refer to the two pictures attached to the monologue.
  // Never mix two different sets of pictures. Prefer those belonging to the selected source.
  const sourceImages = images(source);
  const targetImages = scope.speaking4 && source.id !== scope.essay.id ? images(scope.essay) : [];
  const attachments = sourceImages.length ? sourceImages : targetImages;
  const files = await ownedFiles(client, scope.teacherId, attachments);
  const sourceRevision = createHash("sha256").update(JSON.stringify([
    ...(scope.speaking4 ? ["speaking4-v2", scope.essay.title, scope.essay.type, source.title, targetImages] : ["ege-source-v1"]), scope.essay.id, scope.essay.content, scope.essay.templateId, source.id, source.type, source.content, originalMaterialSection(source.section),
    source.rubricId, attachments, files.map((file) => file && [file.id, file.mime, file.size]),
  ])).digest("hex");
  return { source, attachments, sourceRevision, files };
}

export async function egeConditionSourceRevision(client: Prisma.TransactionClient, scope: Scope, sourceId: string) {
  return (await sourceDetails(client, scope, sourceId))?.sourceRevision;
}

export function hasVerifiedFiles(details: NonNullable<Awaited<ReturnType<typeof sourceDetails>>>) {
  return details.files.every(verifiedImage);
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

export async function conditionCards(client: Prisma.TransactionClient, scope: Scope, savedSourceId?: string): Promise<SourceCard[]> {
  const tasks = [...new Map([scope.essay, ...scope.sources].map((task) => [task.id, task])).values()].filter(visible);
  const sameSection = (task: Material) => sectionKey(task) === sectionKey(scope.essay);
  const position = (task: Material) => scope.positions?.get(task.id) ?? task.order;
  const preceding = tasks.filter((task) => sameSection(task) && position(task) < position(scope.essay)).sort((a, b) => position(b) - position(a));
  const previous = preceding.at(0)?.id;
  const saved = savedSourceId && parseSourceId(savedSourceId);
  const previousCards = saved && saved.mode === "lesson" ? new Map(saved.items.map(({ taskId, slide }, index) => [`${taskId}:${slide}`, index])) : new Map<string, number>();
  const relevant = scope.speaking4 ? /\b(?:voice message|photos?|pictures?|doing a project|following plan)\b/iu
    : /\b(?:survey|respondents|table|chart|200\s*[-–—]\s*250|following plan)\b/iu;
  const list = tasks.map((task) => ({ task, attachments: images(task) }));
  const paths = await ownedFiles(client, scope.teacherId, list.flatMap(({ attachments }) => attachments));
  let fileIndex = 0;
  const cards = list.flatMap(({ task, attachments }) => {
    const title = task.title || (task.id === scope.essay.id ? "Само упражнение" : task.type === "image" ? "Изображение" : "Текст задания");
    const section = scope.sectionTitles?.get(task.rubricId ?? "") || (task.section === "homework" ? "Домашняя работа" : "Урок");
    const number = scope.numbers?.get(task.id) ?? task.order + 1;
    const relevance = relevant.test(task.content) ? 0 : 1;
    const location = task.id === scope.essay.id ? 1 : task.id === previous ? 2 : sameSection(task) ? 3 : 4;
    const priority = location * 10 + relevance;
    const card = (slide: number, text: string, image?: string): SourceCard => ({ taskId: task.id, slide, title, section, number,
      text: text.slice(0, 1600), priority: previousCards.get(`${task.id}:${slide}`) ?? (!saved && savedSourceId === task.id ? 0 : priority),
      ...(image ? { image } : {}) });
    const text = task.content.trim() || (!attachments.length ? task.title.trim() : "");
    const imageCards = attachments.flatMap(({ caption }, slide) => {
      const file = paths[fileIndex++];
      return verifiedImage(file) ? [card(slide, caption, `/api/files/${file.path}`)] : [];
    });
    return [...(text ? [card(-1, text)] : []), ...imageCards];
  });
  const sorted = cards.sort((a, b) => a.priority - b.priority || a.number - b.number || a.slide - b.slide);
  const ranked = [scope.essay.id, ...preceding.map(({ id }) => id), scope.recommended].flatMap((id) => sorted.filter((card) => card.taskId === id));
  const pictureCounts = new Map(list.map(({ task, attachments }) => [task.id, attachments.length]));
  const likely = (card: SourceCard) => card.image ? (pictureCounts.get(card.taskId) ?? 0) <= 2 :
    card.text.trim().length >= 30 && relevant.test(card.text);
  const recommended = ranked.find(likely) ?? sorted.find(likely) ?? sorted.find((card) =>
    !card.image && card.taskId !== scope.essay.id && card.text.trim().length >= 45);
  if (recommended) {
    const pictures = sorted.filter((card) => card.taskId === recommended.taskId && card.image);
    if (scope.speaking4 && pictureCounts.get(recommended.taskId) === 2 && pictures.length === 2) {
      pictures.forEach((card) => { card.recommended = true; });
    } else recommended.recommended = true;
  }
  return sorted;
}

export function linkedSource(scope: Scope, cards: SourceCard[]) {
  // Only the target itself can be automatic. Ranked neighbours are manual choices.
  if (scope.letter && scope.essay.type === "essay" && !images(scope.essay).length &&
      /(?:three|3)\s+questions/iu.test(scope.essay.content) && /100\s*[-–—]\s*140/u.test(scope.essay.content))
    return lessonSourceId([{ taskId: scope.essay.id, slide: -1 }]);
  const slide = scope.linkedSlide;
  const pictures = (scope.essay.options as TaskOptions | null)?.images;
  if (slide === undefined || (Array.isArray(pictures) && pictures.some(p => typeof p?.src !== "string" || !p.src))) return;
  if (cards.some(c => c.taskId === scope.essay.id && c.slide === slide && c.image))
    return lessonSourceId([{ taskId: scope.essay.id, slide }]);
}

export async function egeConditionState(client: Prisma.TransactionClient, scope: Scope): Promise<EgeConditionState> {
  const current = await currentCondition(client, scope);
  const cards = await conditionCards(client, scope, current.confirmed?.sourceId ?? current.previousSourceId);
  return { linked: process.env.EGE_LINKED_SOURCE === "1" && !current.confirmed && !current.previousSourceId ? linkedSource(scope, cards) : undefined, sources: scope.sources.map((source) => ({ id: source.id,
    title: source.id === scope.essay.id ? "Вложение сочинения" : source.title || (source.type === "image" ? "Изображение" : "Текст задания"),
    section: source.section === "lesson" ? "lesson" : "homework", hasImages: images(source).length > 0,
  })), recommended: scope.recommended, ...current,
    cards };
}

const ocrBytesLimit = 10 * 1024 * 1024;

async function conditionImage(file: UploadMeta, deadline: number) {
  if (Date.now() >= deadline) return;
  const input = await readStoredWithinLimit(file.path, Math.min(file.size, ocrBytesLimit));
  if (!input || input.length !== file.size || !isExerciseImage(input)) return;
  const metadata = await sharp(input, { limitInputPixels: 12_000_000, failOn: "error" }).metadata().catch(() => null);
  const ext = file.path.split(".").at(-1);
  if (!metadata?.width || !metadata.height || metadata.width * metadata.height > 12_000_000 ||
      (metadata.pages ?? 1) !== 1 || metadata.format !== (ext === "jpg" ? "jpeg" : ext)) return;
  const result = await readExerciseFile(input, 1, { deadline, imageLayout: true });
  if ("text" in result) return result;
}

export function mergeEgeConditionTables(tables: string[]) {
  const rows = new Map<string, { line: string; value: number }>();
  for (const table of tables) for (const line of table.split("\n").filter(Boolean)) {
    const index = line.lastIndexOf(" — ");
    if (index < 0) continue;
    const label = line.slice(0, index).normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
    const value = Number(line.slice(index + 3).replace(/%$/u, "").replace(",", "."));
    if (!label || !Number.isFinite(value) || value < 0 || value > 100) continue;
    const previous = rows.get(label);
    if (previous && previous.value !== value) return "";
    if (!previous) rows.set(label, { line, value });
    if (rows.size > 5) return "";
  }
  return [...rows.values()].map(({ line }) => line).join("\n");
}

async function readSelectedSources(scope: Scope, details: SourceDetails & { parts: NonNullable<SourceDetails["parts"]> }): Promise<EgeConditionPreview | null> {
  if (!hasVerifiedFiles(details)) return null;
  const files = details.files.filter(verifiedImage);
  const bytes = files.reduce((total, file) => total + file.size, 0);
  const deadline = Date.now() + 40_000;
  const originalImages = files.map(({ path }) => `/api/files/${path}`);
  const originalText = details.parts.map(({ text }) => text).filter(Boolean).join("\n\n");
  const parts: string[] = [];
  const tables: string[] = [];
  let aligned = false;
  for (const { text, imageIndex } of details.parts) {
    if (text) parts.push(text);
    if (!scope.speaking4 && text) tables.push(extractEgeConditionData(text));
    if (imageIndex === undefined || bytes > ocrBytesLimit) continue;
    const output = await conditionImage(files[imageIndex], deadline);
    if (!output) continue;
    parts.push(output.text.slice(0, 6500));
    if (scope.speaking4) continue;
    const table = output.imageWords ? extractEgeImageTable(output.imageWords) : "";
    if (table) aligned = true;
    if (table !== null) tables.push(table || extractEgeConditionData(output.text, false));
  }
  const combined = parts.join("\n\n");
  const text = scope.speaking4 || scope.letter ? combined : normalizeWriting38Prompt(combined);
  const data = scope.speaking4 ? "" : mergeEgeConditionTables(tables);
  return { sourceRevision: details.sourceRevision, originalText, originalImages, text, data,
    ...(scope.speaking4 ? {} : { variant: inferEgeConditionVariant(text, aligned && !!data) }) };
}

export async function readEgeCondition(client: Prisma.TransactionClient, scope: Scope, sourceId: string): Promise<EgeConditionPreview | null> {
  const details = await sourceDetails(client, scope, sourceId);
  if (!details) return null;
  if (details.parts) return readSelectedSources(scope, { ...details, parts: details.parts });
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
    if (!verifiedImage(file)) continue;
    originalImages.push(`/api/files/${file.path}`);
    if (files.length > 2 || bytes > ocrBytesLimit) continue;
    const output = await conditionImage(file, deadline);
    if (output) {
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
  return { sourceRevision, originalText, originalImages, text: normalizeWriting38Prompt(combined).slice(0, 6500),
    data: data.slice(0, 2500), variant };
}

export async function confirmEgeCondition(client: Prisma.TransactionClient, scope: Scope, input: {
  sourceId: string; sourceRevision: string; expectedBinding?: string; condition: Ege38Condition;
}) {
  await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope.key}, 0))`;
  const { variantIssue, textIssue, dataIssue } = inspectEge38Condition(input.condition);
  if (textIssue || dataIssue) return { status: 422 } as const;
  const fresh = await freshWritingConditionScope(client, scope, input.sourceId);
  if (!fresh) return { status: 409 } as const;
  const details = await sourceDetails(client, fresh, input.sourceId);
  const previous = await previousConfirmation(client, scope);
  if (!details || details.sourceRevision !== input.sourceRevision ||
      previous?.binding !== input.expectedBinding) return { status: 409 } as const;
  if (!hasVerifiedFiles(details)) return { status: 422 } as const;
  if (previous?.sourceRevision === input.sourceRevision && sameEgeCondition(previous.condition, input.condition))
    return { status: 200, confirmation: previous } as const;
  if (variantIssue) return { status: 422 } as const;
  const confirmation: EgeConditionConfirmation = { sourceId: input.sourceId, sourceRevision: details.sourceRevision,
    binding: randomUUID(), condition: input.condition };
  await client.aiCache.upsert({
    where: { key: scope.key }, create: { key: scope.key, value: confirmation }, update: { value: confirmation },
  });
  return { status: 200, confirmation } as const;
}

export function sameEgeCondition(first: Ege38Condition, second: Ege38Condition) {
  return first.variant === second.variant && first.text === second.text && first.data === second.data;
}

async function freshWritingConditionScope(client: Prisma.TransactionClient, scope: Scope, sourceId: string): Promise<Scope | null> {
  const ids = conditionTaskIds(scope.essay.id, sourceId);
  if (!ids || ids.some((id) => !availableMaterial(scope, id)) ||
      (!parseSourceId(sourceId) && !scope.sources.some(({ id }) => id === sourceId))) return null;
  await lockConditionTasks(client, scope.teacherId, ids);
  const tasks = await client.task.findMany({ where: { id: { in: ids }, templateId: scope.essay.templateId,
    template: { unit: { course: { teacherId: scope.teacherId } } } } });
  const essay = tasks.find(({ id }) => id === scope.essay.id);
  if (!essay || !writingConditionTask(essay) || tasks.length !== ids.length || tasks.some((task) => {
    const prior = availableMaterial(scope, task.id);
    return !prior || !visible(task) || task.section !== prior.section || task.rubricId !== prior.rubricId || task.type !== prior.type;
  })) return null;
  return { ...scope, essay, sources: tasks };
}

/** In a short transaction, prevent a simultaneous confirmation from replacing the reviewed binding. */
export async function checkEgeConditionBinding(client: Prisma.TransactionClient, scope: Scope | null, binding: string, condition: Ege38Condition) {
  if (!scope) return false;
  await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope.key}, 0))`;
  const previous = await previousConfirmation(client, scope);
  if (!previous || previous.binding !== binding || !sameEgeCondition(previous.condition, condition)) return false;
  const fresh = await freshWritingConditionScope(client, scope, previous.sourceId);
  if (!fresh) return false;
  const details = await sourceDetails(client, fresh, previous.sourceId);
  return details?.sourceRevision === previous.sourceRevision && hasVerifiedFiles(details);
}
