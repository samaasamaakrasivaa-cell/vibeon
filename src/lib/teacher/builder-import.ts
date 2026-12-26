import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { COURSE_CATEGORIES, MAX_SECTION_TITLE, sectionTitle, type Rubric, type TaskOptions } from "../tasks/catalog";
import { MAX_BUILDER_SECTIONS } from "../tasks/builder-validation";
import { MAX_TASKS, cleanOpts, type ImpMeta, type ImpTask, type ImportDestination } from "../tasks/import-json";
import { importBookLimitIssue, localImportKey, validateImportTask } from "../tasks/builder-import-validation";
import { cleanInfo } from "../tasks/teacher-info";
import { validateImportedMediaOwnership } from "./builder-import-media";
import { lockBuilderTemplates, builderHistoryProtected } from "./builder-history";

type Part = "lesson" | "homework" | "words";
type InputTask = Omit<ImpTask, "media">;
type Prepared = Extract<ReturnType<typeof validateImportTask>, {ok:true}>["task"];
type Result<T> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (error: string) => ({ ok: false as const, error });
const words = (lang: string, ru: string, en: string) => lang === "en" ? en : ru;
const limitTasks = (lang: string) => words(lang, "За один импорт урока нужно от 1 до 300 заданий. Выберите меньше заданий или разделите файл.", "A lesson import requires 1–300 tasks. Select fewer tasks or split the file.");
const limitSections = (lang: string) => words(lang, "В уроке может быть не более 30 секций. Разделите файл.", "A lesson supports up to 30 sections. Split the file.");
const mediaError = (lang: string) => words(lang, "Укажите свою загруженную картинку, аудио или другой файл VibeOn либо публичную ссылку HTTPS.", "Use your own uploaded VibeOn image, audio, or other file, or a public HTTPS URL.");
const titleError = (lang: string, index: number, title: string) => words(lang, "Задание №" + index, "Task #" + index) + (title.trim() ? " «" + title.trim().slice(0, 100) + "»" : "") + ": ";

function prepare(tasks: InputTask[], lang: string): Result<{ tasks: Prepared[] }> {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > MAX_TASKS) return fail(limitTasks(lang));
  const result: Prepared[] = [];
  for (const [i, task] of tasks.entries()) {
    const checked = validateImportTask(task, lang);
    if (!checked.ok) return fail(titleError(lang, i + 1, typeof task?.title === "string" ? task.title : "") + checked.error);
    result.push(checked.task);
  }
  return { ok: true, tasks: result };
}

const lessonMeta = (m?: ImpMeta) => {
  if (!m) return {};
  const d = m.duration ? [30, 45, 60, 90, 120].reduce((a, b) => Math.abs(b - m.duration!) < Math.abs(a - m.duration!) ? b : a) : undefined;
  const ti = cleanInfo(m.teacher);
  return { ...(Object.keys(ti).length ? { teacherInfo: ti as Prisma.InputJsonObject } : {}), ...(d ? { durationMin: d } : {}), ...(m.subtitle ? { subtitle: m.subtitle.trim() } : {}) };
};

function planSections(tasks: Prepared[], current: Rubric[], section: Part, selected: string | null, replace: boolean, empty: boolean) {
  const hasParts = tasks.some(t => !!sectionTitle(t.part) || (t.section !== undefined && t.section !== "lesson"));
  const partOf = (t: Prepared): Part => hasParts ? (t.section === "homework" || t.section === "words" ? t.section : t.section === "lesson" || t.part ? "lesson" : section) : section;
  const titles = new Map<string,string>();
  for (const task of tasks) {
    const title = sectionTitle(task.part);
    if (partOf(task) === "lesson" && title && !titles.has(title.toLowerCase())) titles.set(title.toLowerCase(), title);
  }
  const oldDefault = current.find(r => r.id === selected) ?? current[0];
  const rubrics = replace
    ? (titles.size ? [...titles.values()].map(title => ({ id: randomUUID(), title })) : [{ id: oldDefault?.id ?? randomUUID(), title: oldDefault?.title ?? "Lead-in" }])
    : current.map(r => ({ ...r }));
  if (!rubrics.length) rubrics.push({ id: randomUUID(), title: "Lead-in" });
  let spare = !replace && empty && rubrics.length === 1 ? rubrics[0] : null;
  if (!replace) for (const [key, title] of titles) {
    const existing = rubrics.find(r => sectionTitle(r.title).toLowerCase() === key);
    if (existing) { if (existing === spare) spare = null; continue; }
    if (spare) { spare.title = title; spare = null; }
    else rubrics.push({ id: randomUUID(), title });
  }
  // With replacement all previous rubrics may have been dropped: never use the stale UI id.
  const fallback = rubrics.find(r => r.id === selected) ?? rubrics[0];
  const entries = tasks.map(task => {
    const section = partOf(task);
    const rubricId = section === "lesson" ? (rubrics.find(r => sectionTitle(r.title).toLowerCase() === sectionTitle(task.part).toLowerCase()) ?? fallback).id : null;
    return { task, section, rubricId };
  });
  return { rubrics, entries, fallback: fallback.id };
}
function taskData(templateId: string, entry: ReturnType<typeof planSections>["entries"][number], order: number): Prisma.TaskCreateManyInput {
  const { task, section, rubricId } = entry;
  return { templateId, section, rubricId, type: task.type, title: task.title, content: task.content, options: task.options as Prisma.InputJsonObject, hidden: task.options.hidden === true, order };
}

/** Repeated directions do not make different clips, pictures or links duplicates.
 * Canonicalize previously stored own-upload URLs as well as newly prepared ones. */
function importFingerprint(row: {type:string;title:string;content:string;options?:unknown}) {
  const o = cleanOpts(row.options as TaskOptions | undefined, row.type);
  const media = (value?:string) => value ? localImportKey(value) ? "/api/files/" + localImportKey(value) : value : null;
  return JSON.stringify([row.type,row.title,row.content,media(o.src),media(o.url),
    (o.images ?? []).map(im => [media(im.src),im.caption ?? ""]),
    (o.pics ?? []).map(media),o.clipStart ?? 0,o.clipEnd ?? null]);
}

/** A chosen insertion target is authoritative, not the part strings inside a file. */
export async function importLessonTasks(params: { teacherId: string; lessonId: string; section: Part; rubricId: string | null; tasks: InputTask[]; replace?: boolean; meta?: ImpMeta; at?: number; lang?: string; destination?: ImportDestination }): Promise<Result<{ n: number; by: Record<Part,number>; failed: {title:string;error:string}[]; lessonId: string; rubricId: string | null; section: Part }>> {
  const { teacherId, lessonId, section, rubricId, tasks, replace = false, meta, at, lang = "ru", destination } = params;
  if (!["lesson","homework","words"].includes(section)) return fail("not found");
  if (destination && (!["lesson", "section", "exercises"].includes(destination.mode) || (replace && destination.mode !== "lesson"))) return fail("not found");
  if (destination?.mode === "lesson" && (!["current","new"].includes(destination.placement) || typeof destination.title !== "string" || destination.title.trim().length > 160 || (destination.placement === "new" && !destination.title.trim()))) return fail(words(lang, "Укажите название урока до 160 символов.", "Enter a lesson title up to 160 characters."));
  if (destination?.mode === "section" && (typeof destination.title !== "string" || !sectionTitle(destination.title) || sectionTitle(destination.title).length > MAX_SECTION_TITLE)) return fail(words(lang,"Укажите название секции.","Enter a section title."));
  const checked = prepare(tasks, lang); if (!checked.ok) return checked;
  if (destination?.mode === "section" && checked.tasks.some(t => t.section === "homework" || t.section === "words")) return fail(words(lang,"Для новой секции выберите только задания урока. Для домашки и слов используйте целый урок.","A new section must contain lesson tasks only. Use full lesson for homework and words."));
  if ((meta?.subtitle?.length ?? 0) > 160) return fail(words(lang, "Сократите подзаголовок урока до 160 символов.", "Shorten the lesson subtitle to 160 characters."));
  return db.$transaction(async tx => {
    const own = await tx.lessonTemplate.findFirst({ where: { id: lessonId, unit: { course: { teacherId } } }, select: { id: true } });
    if (!own) return fail("not found");
    await lockBuilderTemplates(tx, [lessonId]);
    const lesson = await tx.lessonTemplate.findFirst({ where: { id: lessonId, unit: { course: { teacherId } } }, include: { unit: { select: { courseId: true } } } });
    if (!lesson) return fail("not found");
    const isNew = destination?.mode === "lesson" && destination.placement === "new";
    if (replace && !isNew && await builderHistoryProtected(tx, teacherId, [lessonId])) return fail("answers");
    const current = Array.isArray(lesson.sections) ? (lesson.sections as Rubric[]).filter(r => r?.id && typeof r.title === "string") : [];
    const staleSection = () => fail(words(lang, "Секция изменилась. Откройте импорт ещё раз.", "The section has changed. Open the import again."));
    if (!replace && !isNew && !destination && section === "lesson" && rubricId && !current.some(r => r.id === rubricId)) return staleSection();
    if (destination?.mode === "exercises" && section === "lesson" && rubricId && !current.some(r => r.id === rubricId)) return staleSection();
    for (const task of checked.tasks) if (!await validateImportedMediaOwnership(tx, teacherId, task.options, task.type)) return fail(mediaError(lang));
    const old = isNew ? [] : await tx.task.findMany({ where: { templateId: lessonId }, orderBy: [{ order: "asc" }, { id: "asc" }] });
    let planned: ReturnType<typeof planSections>;
    let targetSection: Part = section;
    if (destination?.mode === "section") {
      const title = sectionTitle(destination.title);
      const rubrics = current.map(r => ({ ...r }));
      let target = destination.mergeId ? rubrics.find(r => r.id === destination.mergeId && sectionTitle(r.title).toLowerCase() === title.toLowerCase()) : undefined;
      if (destination.mergeId && !target) return staleSection();
      if (!target) {
        if (rubrics.some(r => sectionTitle(r.title).toLowerCase() === title.toLowerCase())) return fail("section-conflict");
        // Preserve the implicit first rubric for any old legacy rows.
        if (!rubrics.length && old.some(r => r.section === "lesson")) rubrics.push({id:randomUUID(),title:"Lead-in"});
        target = {id:randomUUID(),title};
        rubrics.push(target);
      }
      planned = {rubrics,entries:checked.tasks.map(task => ({task,section:"lesson",rubricId:target!.id})),fallback:target.id};
      targetSection = "lesson";
    } else if (destination?.mode === "exercises") {
      const rubrics = current.length ? current : [{id:randomUUID(),title:"Lead-in"}];
      const target = rubrics.find(r => r.id === rubricId) ?? rubrics[0];
      planned = {rubrics,entries:checked.tasks.map(task => ({task,section,rubricId:section === "lesson" ? target.id : null})),fallback:target.id};
    } else {
      targetSection = destination?.mode === "lesson" ? "lesson" : section;
      // Adding a whole lesson to populated material creates distinct lesson
      // sections rather than merging equal names without a teacher decision.
      let incoming = checked.tasks;
      if (destination?.mode === "lesson" && !isNew && !replace && old.length) {
        const used = new Set(current.map(r => sectionTitle(r.title).toLowerCase()));
        const names = new Map<string,string>();
        incoming = incoming.map(task => {
          if (task.section === "homework" || task.section === "words") return task;
          const base = sectionTitle(task.part) || "Lead-in", key = base.toLowerCase();
          if (!names.has(key)) {
            let name = base, i = 2;
            while (used.has(name.toLowerCase())) { const suffix = " (" + i++ + ")"; name = base.slice(0,MAX_SECTION_TITLE-suffix.length) + suffix; }
            used.add(name.toLowerCase()); names.set(key,name);
          }
          return {...task,section:"lesson",part:names.get(key)};
        });
      }
      planned = planSections(incoming,isNew ? [] : current,targetSection,destination?.mode === "lesson" ? null : rubricId,isNew || replace,!old.some(t => t.section === "lesson"));
    }
    if (planned.rubrics.length > MAX_BUILDER_SECTIONS) return fail(limitSections(lang));
    const oldGroups = new Map<string,typeof old>();
    const group = (s:string,rid:string|null) => s + ":" + (s === "lesson" ? rid ?? planned.rubrics[0].id : "");
    if (!replace && !isNew) for (const row of old) {
      const key = group(row.section, row.rubricId);
      const rows = oldGroups.get(key) ?? [];
      rows.push(row); oldGroups.set(key, rows);
    }
    const by = { lesson: 0, homework: 0, words: 0 };
    const newGroups = new Map<string, typeof planned.entries>();
    for (const entry of planned.entries) {
      const key = group(entry.section, entry.rubricId);
      const rows = newGroups.get(key) ?? [];
      rows.push(entry); newGroups.set(key, rows); by[entry.section]++;
    }
    const targetKey = group(targetSection,planned.fallback);
    let insertAt = at;
    if (destination?.mode === "exercises" && destination.beforeTaskId !== undefined) {
      insertAt = (oldGroups.get(targetKey) ?? []).findIndex(row => row.id === destination.beforeTaskId);
      if (insertAt < 0) return fail(words(lang,"Место вставки изменилось. Выберите его заново.","Insertion position has changed. Select it again."));
    }
    if (destination && !destination.allowDuplicates) for (const [key, entries] of newGroups) {
      const seen = new Set((destination.mode==="lesson" && destination.placement==="current" && !replace ? old : destination.mode==="section" && !destination.mergeId ? old : oldGroups.get(key) ?? []).map(importFingerprint));
      for (const {task} of entries) {
        const fingerprint = importFingerprint(task);
        if (task.type !== "divider" && seen.has(fingerprint)) return fail("import-duplicate");
        seen.add(fingerprint);
      }
    }
    // All validation before mutation. New sibling creation and material are atomic.
    let targetId = lessonId;
    if (isNew && destination?.mode === "lesson") {
      await tx.$queryRaw`SELECT id FROM "Unit" WHERE id = ${lesson.unitId} FOR UPDATE`;
      const title = destination.title.trim();
      const siblings = await tx.lessonTemplate.findMany({where:{unitId:lesson.unitId},select:{title:true,order:true}});
      if (siblings.some(l => l.title.trim().toLowerCase() === title.toLowerCase())) return fail(words(lang,"Урок с таким названием уже есть. Укажите другое название.","A lesson with this name exists. Choose a different name."));
      const added = await tx.lessonTemplate.create({data:{unitId:lesson.unitId,title,order:Math.max(-1,...siblings.map(l=>l.order))+1,sections:planned.rubrics,...lessonMeta(meta)}});
      targetId = added.id;
    } else {
      const canSetMeta = !destination ? (replace || !old.length) : destination.mode === "lesson" && (replace || (!old.length && !await builderHistoryProtected(tx,teacherId,[lessonId])));
      await tx.lessonTemplate.update({ where: { id: lessonId }, data: { sections: planned.rubrics, ...(canSetMeta ? lessonMeta(meta) : {}), ...(canSetMeta && destination?.mode === "lesson" && destination.title.trim() ? {title:destination.title.trim()} : {}) } });
      if (replace) await tx.task.deleteMany({ where: { templateId: lessonId } });
    }
    const data: Prisma.TaskCreateManyInput[] = [];
    for (const [key, entries] of newGroups) {
      const existing = oldGroups.get(key) ?? [];
      if (!replace && !isNew && key === targetKey && typeof insertAt === "number" && Number.isSafeInteger(insertAt) && insertAt >= 0 && insertAt <= existing.length) {
        for (const [i, row] of existing.entries()) {
          const order = i >= insertAt ? i + entries.length : i;
          if (row.order !== order) await tx.task.update({ where: { id: row.id }, data: { order } });
        }
        entries.forEach((entry, i) => data.push(taskData(targetId, entry, insertAt! + i)));
      } else {
        const firstOrder = existing.reduce((max,row) => Math.max(max, row.order), -1) + 1;
        entries.forEach((entry,i) => data.push(taskData(targetId,entry,firstOrder+i)));
      }
    }
    await tx.task.createMany({ data });
    const first = planned.entries[0];
    return { ok: true as const, n: data.length, by, failed: [], lessonId:targetId, section:first?.section ?? targetSection, rubricId:first?.rubricId ?? null };
  }, { isolationLevel: "ReadCommitted", timeout: 60_000 });
}

type Book = { units: { title: string; lessons: { title: string; tasks: InputTask[]; meta?: ImpMeta }[] }[] };
export async function importBookTasks(teacherId: string, plan: Book, f: { courseId?: string; title?: string; level?: string; category?: string }, lang = "ru"): Promise<Result<{id:string;firstLesson:string|null}>> {
  const limit = importBookLimitIssue(plan, lang); if (limit) return fail(limit);
  const units: { title: string; lessons: { title: string; entries: ReturnType<typeof planSections>; meta?: ImpMeta }[] }[] = [];
  for (const unit of plan.units) {
    const lessons: typeof units[number]["lessons"] = [];
    for (const lesson of unit.lessons) {
      const checked = prepare(lesson.tasks, lang); if (!checked.ok) return fail(lesson.title + ": " + checked.error);
      if ((lesson.meta?.subtitle?.length ?? 0) > 160) return fail(words(lang, "Сократите подзаголовок урока до 160 символов.", "Shorten the lesson subtitle to 160 characters."));
      const entries = planSections(checked.tasks, [], "lesson", null, true, true);
      if (entries.rubrics.length > MAX_BUILDER_SECTIONS) return fail(limitSections(lang));
      lessons.push({ title: lesson.title, entries, meta: lesson.meta });
    }
    units.push({ title: unit.title, lessons });
  }
  if (!f.courseId && (!f.title?.trim() || f.title.trim().length > 120 || (f.level?.trim().length ?? 0) > 40))
    return fail(words(lang, "Укажите название курса до 120 символов и уровень до 40 символов.", "Provide a course title up to 120 characters and a level up to 40 characters."));
  return db.$transaction(async tx => {
    let courseId = f.courseId;
    if (courseId) {
      const course = await tx.$queryRaw<{id:string}[]>`SELECT "id" FROM "Course" WHERE "id" = ${courseId} AND "teacherId" = ${teacherId} FOR NO KEY UPDATE`;
      if (!course.length) return fail("not found");
    }
    // Before creating a course or any unit, validate every local upload belongs to the owner.
    for (const unit of units) for (const lesson of unit.lessons) for (const {task} of lesson.entries.entries)
      if (!await validateImportedMediaOwnership(tx,teacherId,task.options,task.type)) return fail(mediaError(lang));
    if (!courseId) {
      const order = await tx.course.count({ where: { teacherId } });
      courseId = (await tx.course.create({data:{teacherId,title:f.title!.trim(),level:f.level?.trim()||null,category: COURSE_CATEGORIES.some(c => c[0] === f.category) ? f.category : "general",order,color:order%6}})).id;
    }
    let unitOrder = ((await tx.unit.aggregate({where:{courseId},_max:{order:true}}))._max.order ?? -1) + 1;
    let firstLesson: string|null = null;
    for (const unit of units) {
      const u = await tx.unit.create({data:{courseId,title:unit.title,order:unitOrder++}});
      for(const [order,l] of unit.lessons.entries()) {
        const lesson = await tx.lessonTemplate.create({data:{unitId:u.id,title:l.title,order,sections:l.entries.rubrics,...lessonMeta(l.meta)}});
        firstLesson ??= lesson.id;
        const positions = new Map<string,number>();
        await tx.task.createMany({data:l.entries.entries.map(entry=>{
          const key = entry.section+":"+entry.rubricId;
          const i=positions.get(key)??0; positions.set(key,i+1);
          return taskData(lesson.id,entry,i);
        })});
      }
    }
    return {ok:true as const,id:courseId,firstLesson};
  }, { isolationLevel:"ReadCommitted",timeout:60_000 });
}
