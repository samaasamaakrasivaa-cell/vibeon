import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { COURSE_CATEGORIES, sectionTitle, type Rubric } from "../tasks/catalog";
import { MAX_BUILDER_SECTIONS } from "../tasks/builder-validation";
import { MAX_TASKS, type ImpMeta, type ImpTask } from "../tasks/import-json";
import { importBookLimitIssue, validateImportTask } from "../tasks/builder-import-validation";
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

export async function importLessonTasks(params: { teacherId: string; lessonId: string; section: Part; rubricId: string | null; tasks: InputTask[]; replace?: boolean; meta?: ImpMeta; at?: number; lang?: string }): Promise<Result<{ n: number; by: Record<Part,number>; failed: {title:string;error:string}[] }>> {
  const { teacherId, lessonId, section, rubricId, tasks, replace = false, meta, at, lang = "ru" } = params;
  if (!["lesson","homework","words"].includes(section)) return fail("not found");
  const checked = prepare(tasks, lang); if (!checked.ok) return checked;
  if ((meta?.subtitle?.length ?? 0) > 160) return fail(words(lang, "Сократите подзаголовок урока до 160 символов.", "Shorten the lesson subtitle to 160 characters."));
  return db.$transaction(async tx => {
    const own = await tx.lessonTemplate.findFirst({ where: { id: lessonId, unit: { course: { teacherId } } }, select: { id: true } });
    if (!own) return fail("not found");
    await lockBuilderTemplates(tx, [lessonId]);
    const lesson = await tx.lessonTemplate.findFirst({ where: { id: lessonId, unit: { course: { teacherId } } } });
    if (!lesson) return fail("not found");
    if (replace && await builderHistoryProtected(tx, teacherId, [lessonId])) return fail("answers");
    const current = Array.isArray(lesson.sections) ? (lesson.sections as Rubric[]).filter(r => r?.id && typeof r.title === "string") : [];
    if (!replace && section === "lesson" && rubricId && !current.some(r => r.id === rubricId))
      return fail(words(lang, "Секция изменилась. Откройте импорт ещё раз.", "The section has changed. Open the import again."));
    for (const task of checked.tasks) if (!await validateImportedMediaOwnership(tx, teacherId, task.options, task.type)) return fail(mediaError(lang));
    const old = await tx.task.findMany({ where: { templateId: lessonId }, orderBy: [{ order: "asc" }, { id: "asc" }] });
    const planned = planSections(checked.tasks, current, section, rubricId, replace, !old.some(t => t.section === "lesson"));
    if (planned.rubrics.length > MAX_BUILDER_SECTIONS) return fail(limitSections(lang));
    const oldGroups = new Map<string,typeof old>();
    const group = (s:string,rid:string|null) => s + ":" + (s === "lesson" ? rid ?? planned.rubrics[0].id : "");
    if (!replace) for (const row of old) {
      // Legacy tasks with null rubric belong to the first section.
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
    // All validation completed before any mutation. A failure during writes rolls everything back.
    // Append does not overwrite metadata in an existing populated lesson.
    await tx.lessonTemplate.update({ where: { id: lessonId }, data: { sections: planned.rubrics, ...(replace || !old.length ? lessonMeta(meta) : {}) } });
    if (replace) await tx.task.deleteMany({ where: { templateId: lessonId } });
    const data: Prisma.TaskCreateManyInput[] = [];
    for (const [key, entries] of newGroups) {
      const existing = oldGroups.get(key) ?? [];
      const target = key === group(section, section === "lesson" ? planned.fallback : null);
      if (!replace && target && typeof at === "number" && Number.isSafeInteger(at) && at >= 0 && at <= existing.length) {
        for (const [i, row] of existing.entries()) {
          const order = i >= at ? i + entries.length : i;
          if (row.order !== order) await tx.task.update({ where: { id: row.id }, data: { order } });
        }
        entries.forEach((entry, i) => data.push(taskData(lessonId, entry, at + i)));
      } else {
        const firstOrder = existing.reduce((max,row) => Math.max(max, row.order), -1) + 1;
        entries.forEach((entry,i) => data.push(taskData(lessonId,entry,firstOrder+i)));
      }
    }
    await tx.task.createMany({ data });
    return { ok: true as const, n: data.length, by, failed: [] };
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
