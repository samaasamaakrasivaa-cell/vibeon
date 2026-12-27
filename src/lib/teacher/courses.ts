"use server";
import { grant } from "@/lib/materials/access";
import { publish } from "../live/bus";
import { cardRevision, type RevisionChoice, type Edit } from "./card-revision";
import { imageAnswerOn, materialAnswerOn } from "../tasks/image-answer";
import { editEarlierHomeworkTask } from "./edit-homework-task";
import { preserveHomeworkBeforeTemplateChange } from "../class/apply-homework-template";
import { withLessonLifecycleLock } from "../live/lesson-session";
import { EXERCISE_TEXT_LIMIT, exerciseKeyIsValid } from "../tasks/exercise-attachment";
import { cleanTitle } from "../tasks/import-json";
import { cleanTags } from "../tasks/tags";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { requireUser } from "../auth/session";
import { randomToken } from "../auth/crypto";
import { getT } from "../i18n/server";
import { COURSE_CATEGORIES, emptyTaskFields, cleanHomeworkContext, isTaskTimerSeconds, isType, MAX_SECTION_TITLE, MAX_TASK_TIMER_SECONDS, sectionTitle, type Rubric, type TaskOptions, type TaskType } from "../tasks/catalog";
import { cleanInfo, type TInfo } from "../tasks/teacher-info";
import { courseOutlineSchema } from "../tasks/course-outline";
import { appendCourseUnit, orderCourseUnits, saveCourseOutlineUnits, withCourseUnits } from "./course-units";
import { issuedHomeworkCard, builderHistoryProtected, builderTransactionOptions, lockBuilderTemplates } from "./builder-history";
import { originalMaterialSection, activeMaterialSections, isArchivedMaterial } from "../tasks/archived-material";
import { validateBuilderTask } from "../tasks/builder-validation";
import { importMediaIssue } from "../tasks/builder-import-validation";
import { validateImportedMediaOwnership } from "./builder-import-media";

export type R = { ok: true; id?: string; token?: string } | { ok: false; error: string };
const clean = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const me = () => requireUser("TEACHER");

async function ownCourse(id: string, tid: string) {
  const c = await db.course.findUnique({ where: { id } });
  if (!c || c.teacherId !== tid) throw new Error("not found");
  return c;
}
async function ownUnit(id: string, tid: string) {
  const u = await db.unit.findUnique({ where: { id }, include: { course: true } });
  if (!u || u.course.teacherId !== tid) throw new Error("not found");
  return u;
}
async function ownLesson(id: string, tid: string) {
  const l = await db.lessonTemplate.findUnique({ where: { id }, include: { unit: { include: { course: true } } } });
  if (!l || l.unit.course.teacherId !== tid) throw new Error("not found");
  return l;
}
async function ownTask(id: string, tid: string) {
  const t = await db.task.findUnique({ where: { id }, include: { template: { include: { unit: { include: { course: true } } } } } });
  if (!t || t.template.unit.course.teacherId !== tid) throw new Error("not found");
  return t;
}
const historyError = async (): Promise<R> => { const { t } = await getT(); return { ok: false, error: t("crs.historyProtected") }; };
const refreshBuilder = (lessonId: string) => revalidatePath(`/builder/${lessonId}`);
const refreshCourse = (courseId: string) => { revalidatePath("/teacher/courses"); revalidatePath(`/teacher/courses/${courseId}`); };

// ───────── Курсы ─────────

export async function createCourse(f: { title: string; level: string; category: string }): Promise<R> {
  const { t } = await getT();
  const teacher = await me();
  const title = clean(f.title, 120);
  if (!title) return { ok: false, error: t("crs.err.title") };
  const category = COURSE_CATEGORIES.some((c) => c[0] === f.category) ? f.category : "general";
  const order = await db.course.count({ where: { teacherId: teacher.id } });
  const course = await db.course.create({
    data: {
      teacherId: teacher.id, title, level: clean(f.level, 40) || null, category, order, color: order % 6,
      units: { create: { title: "Unit 1", order: 0, lessons: { create: { title: "Lesson 1", order: 0, sections: [{ id: randomUUID(), title: "Lead-in" }] } } } },
    },
  });
  revalidatePath("/teacher/courses");
  return { ok: true, id: course.id };
}

export async function updateCourse(id: string, f: { title?: string; level?: string; category?: string; cover?: string | null; audience?: string }): Promise<R> {
  const teacher = await me();
  const c = await ownCourse(id, teacher.id);
  await db.course.update({
    where: { id },
    data: {
      title: f.title !== undefined ? clean(f.title, 120) || c.title : undefined,
      level: f.level !== undefined ? clean(f.level, 40) || null : undefined,
      category: f.category && COURSE_CATEGORIES.some((x) => x[0] === f.category) ? f.category : undefined,
      cover: f.cover !== undefined ? (f.cover && f.cover.startsWith("/api/files/") ? f.cover : null) : undefined,
      audience: f.audience !== undefined ? clean(f.audience, 120) || null : undefined,
    },
  });
  refreshCourse(id);
  return { ok: true };
}

export async function deleteCourse(id: string): Promise<R> {
  const teacher = await me();
  // Course and Unit locks stop a concurrent new child sliding into a cascade.
  const result = await db.$transaction(async tx => {
    const own = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Course" WHERE id = ${id} AND "teacherId" = ${teacher.id} FOR UPDATE
    `;
    if (!own.length) return "missing";
    const units = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Unit" WHERE "courseId" = ${id} ORDER BY id FOR UPDATE
    `;
    const templates = units.length ? (await tx.lessonTemplate.findMany({
      where: { unitId: { in: units.map(({ id }) => id) } }, select: { id: true },
    })).map(({ id }) => id) : [];
    await lockBuilderTemplates(tx, templates);
    if (await builderHistoryProtected(tx, teacher.id, templates)) return "protected";
    await tx.course.delete({ where: { id } });
    return "deleted";
  }, builderTransactionOptions);
  if (result === "protected") return historyError();
  if (result !== "deleted") return { ok: false, error: "not found" };
  revalidatePath("/teacher/courses");
  redirect("/teacher/courses");
}

/** Порядок курсов внутри раздела (и перенос в другой раздел). */
export async function reorderCourses(category: string, ids: string[]): Promise<R> {
  const teacher = await me();
  const own = await db.course.findMany({ where: { id: { in: ids }, teacherId: teacher.id }, select: { id: true } });
  if (own.length !== ids.length) return { ok: false, error: "not found" };
  await db.$transaction(ids.map((id, i) => db.course.update({ where: { id }, data: { order: i, category } })));
  revalidatePath("/teacher/courses");
  return { ok: true };
}

/** Порядок разделов на странице «Курсы» (хранится в настройках учителя). */
export async function reorderCategories(keys: string[]): Promise<R> {
  const teacher = await me();
  const prof = await db.teacherProfile.findUnique({ where: { userId: teacher.id } });
  const settings = { ...((prof?.settings as object) ?? {}), categoryOrder: keys.filter((k) => COURSE_CATEGORIES.some((c) => c[0] === k)) };
  await db.teacherProfile.update({ where: { userId: teacher.id }, data: { settings } });
  revalidatePath("/teacher/courses");
  return { ok: true };
}

/** Сохраняет отредактированный план по выданному сервером черновику. */
export async function importCourseOutline(courseId: string, draft: string, input: unknown): Promise<R> {
  const teacher = await me();
  const { t } = await getT();
  const plan = courseOutlineSchema.safeParse(input);
  if (!plan.success || !plan.data.units.length) return { ok: false, error: t("crs.outline.invalid") };

  const result = await saveCourseOutlineUnits(courseId, teacher.id, draft, plan.data).catch(() => null);
  if (result === "invalid-draft") return { ok: false, error: t("crs.outline.invalidDraft") };
  if (result !== "saved") return { ok: false, error: t("crs.outline.saveError") };

  refreshCourse(courseId);
  return { ok: true, id: courseId };
}

// ───────── Юниты ─────────

export async function createUnit(courseId: string, title: string): Promise<R> {
  const teacher = await me();
  const u = await appendCourseUnit(courseId, teacher.id, clean(title, 120));
  if (!u) return { ok: false, error: "not found" };
  refreshCourse(courseId);
  return { ok: true, id: u.id };
}

export async function updateUnit(id: string, f: { title?: string; collapsed?: boolean; outcomes?: string[] }): Promise<R> {
  const teacher = await me();
  const u = await ownUnit(id, teacher.id);
  await db.unit.update({
    where: { id },
    data: { title: f.title !== undefined ? clean(f.title, 120) || u.title : undefined, collapsed: f.collapsed, outcomes: f.outcomes?.map((x) => clean(x, 200)).filter(Boolean) },
  });
  refreshCourse(u.courseId);
  return { ok: true };
}

export async function deleteUnit(id: string): Promise<R> {
  const teacher = await me();
  const u = await ownUnit(id, teacher.id);
  const removed = await withCourseUnits(u.courseId, teacher.id, async tx => {
    const own = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Unit" WHERE id = ${id} AND "courseId" = ${u.courseId} FOR UPDATE
    `;
    if (!own.length) return null;
    const templates = (await tx.lessonTemplate.findMany({
      where: { unitId: id }, select: { id: true },
    })).map(({ id }) => id);
    await lockBuilderTemplates(tx, templates);
    if (await builderHistoryProtected(tx, teacher.id, templates)) return "protected" as const;
    return tx.unit.deleteMany({ where: { id, courseId: u.courseId } });
  });
  if (removed === "protected") return historyError();
  if (!removed?.count) return { ok: false, error: "not found" };
  refreshCourse(u.courseId);
  return { ok: true };
}

export async function reorderUnits(courseId: string, ids: string[]): Promise<R> {
  const teacher = await me();
  if (!await orderCourseUnits(courseId, teacher.id, ids)) return { ok: false, error: "not found" };
  refreshCourse(courseId);
  return { ok: true };
}

// ───────── Уроки (шаблоны) ─────────

export async function createLessonTemplate(unitId: string, title: string, extra?: { subtitle?: string; durationMin?: number; info?: TInfo }): Promise<R & { rubricId?: string }> {
  const teacher = await me();
  const u = await ownUnit(unitId, teacher.id);
  const n = await db.lessonTemplate.count({ where: { unitId } });
  const rubricId = randomUUID();
  const l = await db.lessonTemplate.create({ data: {
    unitId, title: clean(title, 160) || `Lesson ${n + 1}`, order: n, sections: [{ id: rubricId, title: "Lead-in" }],
    subtitle: clean(extra?.subtitle, 160) || null,
    ...(extra?.durationMin && [30, 45, 60, 90, 120].includes(extra.durationMin) ? { durationMin: extra.durationMin } : {}),
    ...(extra?.info ? { teacherInfo: cleanInfo(extra.info) as Prisma.InputJsonObject } : {}),
  } });
  refreshCourse(u.courseId);
  return { ok: true, id: l.id, rubricId };
}

/** Блок «Для учителя» (lesson info, aims, overview, заметки) — ученику не показывается. */
export async function updateTeacherInfo(id: string, info: TInfo): Promise<R> {
  const teacher = await me();
  await ownLesson(id, teacher.id);
  await db.lessonTemplate.update({ where: { id }, data: { teacherInfo: cleanInfo(info) as Prisma.InputJsonObject } });
  revalidatePath(`/builder/${id}`);
  return { ok: true };
}

export async function updateLessonMeta(id: string, f: { title?: string; subtitle?: string; durationMin?: number; outcomes?: string[]; cover?: string | null }): Promise<R> {
  const teacher = await me();
  const l = await ownLesson(id, teacher.id);
  await db.lessonTemplate.update({
    where: { id },
    data: {
      title: f.title !== undefined ? clean(f.title, 160) || l.title : undefined,
      subtitle: f.subtitle !== undefined ? clean(f.subtitle, 160) || null : undefined,
      durationMin: f.durationMin && [30, 45, 60, 90, 120].includes(f.durationMin) ? f.durationMin : undefined,
      outcomes: f.outcomes?.map((x) => clean(x, 200)).filter(Boolean).slice(0, 20),
      // картинка урока: только загруженный файл или https-ссылка; null — убрать
      cover: f.cover === null ? null : f.cover && (/^https?:\/\//.test(f.cover) || f.cover.startsWith("/api/files/")) ? f.cover.slice(0, 1000) : undefined,
    },
  });
  refreshCourse(l.unit.courseId);
  revalidatePath(`/teacher/builder/${id}`);
  return { ok: true };
}

export async function deleteLessonTemplate(id: string): Promise<R> {
  const teacher = await me();
  const l = await ownLesson(id, teacher.id);
  const result = await db.$transaction(async tx => {
    if (!(await lockBuilderTemplates(tx, [id])).length) return "missing";
    if (await builderHistoryProtected(tx, teacher.id, [id])) return "protected";
    await tx.lessonTemplate.delete({ where: { id } });
    return "deleted";
  }, builderTransactionOptions);
  if (result === "protected") return historyError();
  if (result !== "deleted") return { ok: false, error: "not found" };
  refreshCourse(l.unit.courseId);
  return { ok: true };
}

/** Перестановка уроков; урок можно перенести в другой юнит того же курса. */
export async function placeLessons(unitId: string, ids: string[]): Promise<R> {
  const teacher = await me();
  const u = await ownUnit(unitId, teacher.id);
  const own = await db.lessonTemplate.findMany({ where: { id: { in: ids } }, include: { unit: true } });
  if (own.length !== ids.length || own.some((l) => l.unit.courseId !== u.courseId)) return { ok: false, error: "not found" };
  await db.$transaction(ids.map((id, i) => db.lessonTemplate.update({ where: { id }, data: { order: i, unitId } })));
  refreshCourse(u.courseId);
  return { ok: true };
}

/** Объединить только неиспользованные шаблоны, атомарно и с защитой истории. */
export async function mergeLessons(ids: string[]): Promise<R> {
  const teacher = await me();
  if (ids.length < 2 || new Set(ids).size !== ids.length) return { ok: false, error: "few" };
  const owned = await Promise.all(ids.map((id) => ownLesson(id, teacher.id)));
  const courseId = owned[0].unit.courseId;
  if (owned.some(lesson => lesson.unit.courseId !== courseId)) return { ok: false, error: "not found" };
  const result = await db.$transaction(async tx => {
    if ((await lockBuilderTemplates(tx, ids)).length !== ids.length) return "missing";
    const current = await tx.lessonTemplate.findMany({ where: {
      id: { in: ids }, unit: { courseId, course: { teacherId: teacher.id } },
    } });
    if (current.length !== ids.length) return "missing";
    if (await builderHistoryProtected(tx, teacher.id, ids)) return "protected";
    const ls = ids.map(id => current.find(l => l.id === id)!);
    const [first, ...rest] = ls;
    const rubrics = [...((first.sections as Rubric[]) ?? [])];
    if (!rubrics.length) rubrics.push({ id: randomUUID(), title: "Lead-in" });
    const mappings = new Map<string, Map<string, string>>();
    for (const l of rest) {
      // Rubric ids are local to the source lesson; identical ids across
      // imported templates must not mix two unrelated lesson sections.
      const source = [...((l.sections as Rubric[]) ?? [])];
      if (!source.length) source.push({ id: randomUUID(), title: "Lead-in" });
      const mapped = new Map<string, string>();
      for (const r of source) {
        const id = rubrics.some(x => x.id === r.id) ? randomUUID() : r.id;
        rubrics.push({ ...r, id });
        mapped.set(r.id, id);
      }
      mapped.set("", mapped.get(source[0].id)!);
      mappings.set(l.id, mapped);
    }
    if (rubrics.length > 30) return "limit";
    let order = (await tx.task.aggregate({ where: { templateId: first.id }, _max: { order: true } }))._max.order ?? -1;
    for (const l of rest) {
      const mapped = mappings.get(l.id)!;
      const tasks = await tx.task.findMany({ where: { templateId: l.id }, orderBy: [{ order: "asc" }, { id: "asc" }] });
      for (const task of tasks) await tx.task.update({ where: { id: task.id }, data: {
        templateId: first.id, order: ++order,
        rubricId: task.section === "lesson" ? mapped.get(task.rubricId ?? "") ?? mapped.get("")! : null,
      } });
    }
    await tx.lessonTemplate.update({ where: { id: first.id }, data: { sections: rubrics, outcomes: [...new Set(ls.flatMap(l => l.outcomes))] } });
    await tx.lessonTemplate.deleteMany({ where: { id: { in: rest.map(l => l.id) } } });
    return "merged";
  }, builderTransactionOptions);
  if (result === "protected") return historyError();
  if (result === "limit") { const { t } = await getT(); return { ok: false, error: t("bld.secCountLimit", { max: 30 }) }; }
  if (result !== "merged") return { ok: false, error: "not found" };
  refreshCourse(courseId);
  refreshBuilder(ids[0]);
  return { ok: true, id: ids[0] };
}

/** Назначить урок ученику: на ближайшее занятие (или выбранное). Курс ученика становится ведущим. */
export async function assignLesson(templateId: string, studentId: string, lessonInstanceId?: string): Promise<R> {
  const { t } = await getT();
  const teacher = await me();
  const l = await ownLesson(templateId, teacher.id);
  const s = await db.student.findUnique({ where: { id: studentId } });
  if (!s || s.teacherId !== teacher.id) return { ok: false, error: "not found" };
  const inst = lessonInstanceId
    ? await db.lessonInstance.findFirst({ where: { id: lessonInstanceId, studentId, teacherId: teacher.id } })
    : await db.lessonInstance.findFirst({ where: { studentId, teacherId: teacher.id, status: "PLANNED", startsAt: { gt: new Date(Date.now() - 3600e3) } }, orderBy: { startsAt: "asc" } });
  if (!inst) return { ok: false, error: t("crs.err.noLesson") };
  await withLessonLifecycleLock(teacher.id, inst, () => db.$transaction(async (tx) => {
    await preserveHomeworkBeforeTemplateChange(tx, [inst.id], templateId, teacher.id);
    await grant(tx, teacher.id, [studentId], [templateId], "assignment");
    await tx.lessonInstance.update({ where: { id: inst.id }, data: { templateId } });
    await tx.student.update({ where: { id: studentId }, data: { courseId: l.unit.courseId, course: l.unit.course.title } });
  }));
  revalidatePath("/teacher", "layout");
  return { ok: true, id: inst.id };
}

// ───────── Конструктор: рубрики ─────────

export async function setRubrics(lessonId: string, rubrics: Rubric[], confirmedMove = false): Promise<R> {
  const teacher = await me();
  await ownLesson(lessonId, teacher.id);
  if (rubrics.length > 30) {
    const { t } = await getT();
    return { ok: false, error: t("bld.secCountLimit", { max: 30 }) };
  }
  const list = rubrics.map((r) => ({ id: clean(r.id, 60) || randomUUID(), title: sectionTitle(r.title) || "Section" }));
  if (list.some(rubric => rubric.title.length > MAX_SECTION_TITLE)) {
    const { t } = await getT();
    return { ok: false, error: t("bld.secTitleTooLong", { max: MAX_SECTION_TITLE }) };
  }
  if (!list.length) list.push({ id: randomUUID(), title: "Lead-in" });
  const result = await db.$transaction(async tx => {
    if (!(await lockBuilderTemplates(tx, [lessonId])).length) return "missing";
    const template = await tx.lessonTemplate.findUniqueOrThrow({ where: { id: lessonId }, select: { sections: true } });
    const first = ((template.sections as Rubric[]) ?? [])[0]?.id;
    const valid = new Set(list.map(r => r.id));
    if (valid.size !== list.length) return "invalid";
    const tasks = await tx.task.findMany({ where: { templateId: lessonId, section: "lesson" }, select: { id: true, rubricId: true } });
    const displaced = tasks.filter(task => {
      const current = task.rubricId ?? first;
      return current && !valid.has(current);
    }).map(task => task.id);
    // Deleting a section would relocate every card in it; do not make a
    // previously completed/issued card disappear into a different section.
    if (displaced.length && confirmedMove !== true && await builderHistoryProtected(tx, teacher.id, [lessonId], displaced)) return "protected";
    await tx.lessonTemplate.update({ where: { id: lessonId }, data: { sections: list } });
    if (displaced.length) await tx.task.updateMany({ where: { id: { in: displaced } }, data: { rubricId: list[0].id } });
    // Preserve the actual section of pre-rubric (null) cards if its name/id
    // still exists even when the sections are reordered.
    if (first && valid.has(first) && first !== list[0].id) await tx.task.updateMany({
      where: { templateId: lessonId, section: "lesson", rubricId: null }, data: { rubricId: first },
    });
    return "saved";
  }, builderTransactionOptions);
  if (result === "protected") return historyError();
  if (result !== "saved") return { ok: false, error: "not found" };
  refreshBuilder(lessonId);
  return { ok: true };
}

/** Remove an entire section from the editable material, not from student history.
 * Retain its exact task identities, prompts and existing answer records. */
export async function archiveBuilderSection(lessonId: string, rubricId: string): Promise<R> {
  const teacher = await me();
  await ownLesson(lessonId, teacher.id);
  const result = await db.$transaction(async tx => {
    if (!(await lockBuilderTemplates(tx, [lessonId])).length) return false;
    const template = await tx.lessonTemplate.findUniqueOrThrow({ where: { id: lessonId }, select: { sections: true } });
    const rubrics = ((template.sections as Rubric[]) ?? []).filter(r => r?.id);
    if (!rubrics.some(r => r.id === rubricId)) return false;
    const first = rubrics[0]?.id;
    const list = rubrics.filter(r => r.id !== rubricId);
    if (!list.length) list.push({ id: randomUUID(), title: "Lead-in" });
    // Legacy null rubric IDs belong to the first section.
    await tx.task.updateMany({ where: { templateId: lessonId, section: "lesson",
      OR: [{ rubricId }, ...(rubricId === first ? [{ rubricId: null }] : [])] },
      data: { section: "archived:lesson" } });
    await tx.lessonTemplate.update({ where: { id: lessonId }, data: { sections: list } });
    return true;
  }, builderTransactionOptions);
  if (!result) return { ok: false, error: "not found" };
  refreshBuilder(lessonId);
  return { ok: true };
}

// ───────── Конструктор: задания ─────────

type TaskInput = { revision?: RevisionChoice; homeworkLessonId?: string; section: "lesson" | "homework" | "words"; rubricId?: string | null; type: string; title: string; content: string; options: TaskOptions };

function sanitizeOptions(o: TaskOptions): Prisma.InputJsonObject {
  const okUrl = (u?: string) => (u && (/^https?:\/\//.test(u) || u.startsWith("/api/files/")) ? u.slice(0, 1000) : undefined);
  return JSON.parse(JSON.stringify({
    hidden: !!o.hidden || undefined, nonum: !!o.nonum || undefined, noreveal: !!o.noreveal || undefined,
    checkMode: o.checkMode === "instant" ? "instant" : o.checkMode === "button" ? "button" : undefined,
    mode: o.mode === "drag" ? "drag" : o.mode === "gap" ? "gap" : undefined,
    split: !!o.split || undefined, seriesSize: o.seriesSize && o.seriesSize > 0 && o.seriesSize < 50 ? Math.round(o.seriesSize) : undefined,
    limitWords: o.limitWords && o.limitWords > 0 ? Math.round(o.limitWords) : undefined,
    limitSec: o.limitSec && o.limitSec > 0 && o.limitSec <= MAX_TASK_TIMER_SECONDS ? Math.round(o.limitSec) : undefined,
    showScript: !!o.showScript || undefined, script: clean(o.script, 20000) || undefined,
    src: okUrl(o.src), url: okUrl(o.url), label: clean(o.label, 200) || undefined,
    images: (o.images ?? []).map((im) => ({ src: okUrl(im.src), caption: clean(im.caption, 300) || undefined, size: im.size === "s" || im.size === "l" ? im.size : undefined })).filter((im) => im.src).slice(0, 30),
    layout: o.layout === "stack" ? "stack" : undefined,
    pics: (o.pics ?? []).map((u) => okUrl(u) ?? "").slice(0, 60),
    ns: !!o.ns || undefined, check: !!o.check || undefined, multi: !!o.multi || undefined, teacherOnly: !!o.teacherOnly || undefined,
    aipre: !!o.aipre || undefined, ai: !!o.ai || undefined, aiPrompt: clean(o.aiPrompt, 500) || undefined, aiGoal: clean(o.aiGoal, 300) || undefined, aiWords: clean(o.aiWords, 500) || undefined,
    aiMins: o.aiMins && o.aiMins > 0 && o.aiMins <= 60 ? Math.round(o.aiMins) : undefined,
    clipStart: o.clipStart && o.clipStart > 0 && o.clipStart < 86400 ? Math.round(o.clipStart) : undefined,
    clipEnd: o.clipEnd && o.clipEnd > (o.clipStart ?? 0) && o.clipEnd < 86400 ? Math.round(o.clipEnd) : undefined,
    homeworkContext: cleanHomeworkContext(o.homeworkContext),
    markRequired: typeof o.markRequired === "boolean" ? o.markRequired : undefined,
    markable: !!o.markable || undefined,
    answer: !!o.answer || undefined,
    help: o.help && (clean(o.help.vocab, 3000) || clean(o.help.grammar, 3000)) ? { vocab: clean(o.help.vocab, 3000) || undefined, grammar: clean(o.help.grammar, 3000) || undefined, hidden: !!o.help.hidden || undefined } : undefined,
    teacherKey: clean(o.teacherKey, 5000) || undefined,
    aiTalk: !!o.aiTalk || undefined,
    tags: cleanTags(o.tags),
    fixed: Array.isArray(o.fixed) && o.fixed.length ? [...new Set(o.fixed.filter((x) => Number.isInteger(x) && x >= 0 && x < 200))].sort((a, b) => a - b) : undefined,
  }));
}

// Use the very same normalized edit in the preview and in its locked replay.
function revisionEdit(edit: Edit) {
  return { type:edit.type, content:edit.content, title:cleanTitle(edit.title), options:sanitizeOptions(edit.options as TaskOptions) };
}

export async function previewRevision(templateId:string, id:string, initial:Edit, edit:Edit) {
  const teacher=await me();
  await ownLesson(templateId,teacher.id);
  if (!isType(edit.type) || edit.content.length>50000 || edit.title.length>1500) return null;
  return db.$transaction(async tx=>{
    const card=await tx.task.findFirst({where:{id,templateId}});
    if(!card || isArchivedMaterial(card.section) || initial.type!==card.type || initial.content!==card.content ||
       initial.title!==card.title || !isDeepStrictEqual(initial.options,card.options??{})) return null;
    const old=(card.options??{}) as TaskOptions;
    // Preserve the simple, strictly additive #635 path, including its homework safeguards.
    if (card.type===edit.type && card.title===edit.title && card.content===edit.content &&
      (isDeepStrictEqual(old,edit.options) || (!old.answer && card.section==="lesson" &&
        (imageAnswerOn(edit)||materialAnswerOn(edit)) && isDeepStrictEqual({...old,answer:true},edit.options)))) return {direct:true as const};
    if (!await tx.lessonInstance.findFirst({where:{templateId},select:{id:true}}) &&
        !await builderHistoryProtected(tx,teacher.id,[templateId],[id])) return {direct:true as const};
    return (await cardRevision(tx,teacher.id,templateId,id,revisionEdit(edit),initial))?.impact ?? null;
  },builderTransactionOptions);
}

type TaskInsertion = number | { index: number; before?: string; after?: string };

export async function saveTask(lessonId: string, taskId: string | null, input: TaskInput, position?: TaskInsertion, attachment?: true): Promise<R> {
  const teacher = await me();
  await ownLesson(lessonId, teacher.id);
  if (!isType(input.type)) return { ok: false, error: "type" };
  const { t, lang } = await getT();
  const rawTitle = String(input.title ?? "");
  const rawContent = typeof input.content === "string" ? input.content : "";
  if (rawTitle.length > 1500) return { ok: false, error: t("bld.taskTitleTooLong", { max: 1500 }) };
  if (rawContent.length > 50000) return { ok: false, error: t("bld.taskContentTooLong", { max: 50000 }) };
  const voiceAnswer = input.type === "record" || (input.type === "speak" && !input.options?.aiTalk);
  if (voiceAnswer && input.options?.limitSec !== undefined && !isTaskTimerSeconds(input.options.limitSec)) {
    return { ok: false, error: t("bld.recordLimitInvalid", { max: MAX_TASK_TIMER_SECONDS }) };
  }
  if (attachment && (typeof input.content !== "string" || input.content.length > EXERCISE_TEXT_LIMIT)) {
    return { ok: false, error: t("ai.exerciseTextSize") };
  }
  const validatedContent = (current?: { type: string; content: string }) => {
    // Older saved material can be opened or retagged without rewriting its
    // key automatically. New or modified exercise content is validated.
    if (!attachment && current?.type === input.type && current.content === rawContent)
      return { ok: true as const, content: rawContent };
    // Empty shells are intentionally created by addTaskOfType; the next
    // authored save must contain a valid exercise.
    const emptyShell = !taskId && !attachment && !rawContent.trim() && !rawTitle.trim()
      && !Object.keys(input.options ?? {}).some(k => !["mode", "teacherOnly"].includes(k));
    if (emptyShell) return { ok: true as const, content: rawContent };
    const validated = validateBuilderTask(input.type, rawContent, input.options, lang);
    if (!validated.ok) return validated;
    if (attachment) {
      if (!exerciseKeyIsValid(input.type as TaskType, validated.content)) return { ok: false as const, error: t("ai.exerciseKeyInvalid") };
      const issue = importMediaIssue(input.type as TaskType, validated.content, input.options ?? {}, lang);
      if (issue) return { ok: false as const, error: issue };
    }
    return validated;
  };
  if (attachment && !(await validateImportedMediaOwnership(db, teacher.id, input.options ?? {}, input.type as TaskType)))
    return { ok: false, error: lang === "ru" ? "Файл не принадлежит вашему кабинету или недоступен." : "This file is unavailable or not owned by your account." };
  const section = ["lesson", "homework", "words"].includes(input.section) ? input.section : "lesson";
  const taskData = (content: string) => ({
    type: input.type, title: cleanTitle(rawTitle), content,
    options: sanitizeOptions(input.options ?? {}), hidden: !!input.options?.hidden, section, rubricId: section === "lesson" ? input.rubricId ?? null : null,
  });
  if (taskId && input.revision && !attachment) {
    const current=await ownTask(taskId,teacher.id);
    const validation=validatedContent(current);
    if (!validation.ok) return validation;
    const revised=await db.$transaction(tx=>cardRevision(tx,teacher.id,lessonId,taskId,
      revisionEdit({...input,content:validation.content}),undefined,input.revision),builderTransactionOptions);
    if (!revised?.id) return {ok:false,error:t("cls.homeworkEditChanged")};
    refreshBuilder(lessonId);
    for (const channel of revised.channels) publish(`class:${channel}`, "reload", {});
    return {ok:true,id:revised.id};
  }
  if (input.homeworkLessonId !== undefined) {
    const current = taskId ? await ownTask(taskId, teacher.id) : null;
    const validation = validatedContent(current ?? undefined);
    if (!validation.ok) return validation;
    const data = taskData(validation.content);
    const saved = taskId && await editEarlierHomeworkTask(teacher.id, input.homeworkLessonId, lessonId, taskId, data, input.options);
    if (!taskId || saved !== true) {
      return { ok: false, error: t(saved === "protected" ? "cls.homeworkEditAnswered" : "cls.homeworkEditChanged") };
    }
    refreshBuilder(lessonId);
    return { ok: true, id: taskId };
  }
  if (taskId) {
    const result = await db.$transaction(async tx => {
      if (!(await lockBuilderTemplates(tx, [lessonId])).length) return { ok: false as const, error: "not found" };
      const current = await tx.task.findFirst({ where: { id: taskId, templateId: lessonId, template: {
        unit: { course: { teacherId: teacher.id } },
      } } });
      if (!current || isArchivedMaterial(current.section)) return { ok: false as const, error: "not found" };
      const validation = validatedContent(current);
      if (!validation.ok) return validation;
      const data = taskData(validation.content);
      const old = (current.options ?? {}) as TaskOptions;
      const submitted = input.options ?? {};
      // A tags-only edit may not normalize/drop legacy knobs or empty arrays.
      const withoutTags = (o: TaskOptions | Prisma.InputJsonObject) => {
        const { tags: _tags, builderRevision: _revision, ...rest } = o;
        return rest;
      };
      const optionsChanged = !isDeepStrictEqual(withoutTags(old), withoutTags(submitted)) &&
        !isDeepStrictEqual(withoutTags(sanitizeOptions(old)), withoutTags(data.options));
      const meaningChanged = current.type !== data.type || current.title !== data.title ||
        current.content !== data.content || current.section !== data.section || current.rubricId !== data.rubricId ||
        current.hidden !== data.hidden || optionsChanged;
      const sameLiveCard = current.type === data.type && current.section === "lesson" && data.section === "lesson" &&
        current.rubricId === data.rubricId && !current.hidden && !data.hidden &&
        !!old.teacherOnly === !!submitted.teacherOnly;
      // A template can already have issued homework or reviewed answers. A
      // pure opt-in adds an input, never a rewrite of the shared prompt. Compare
      // the raw editor snapshot (including keys, tags and revision) under lock,
      // and write from storage so even unknown legacy options survive.
      const enabling = (old.answer === undefined || old.answer === false) && submitted.answer === true &&
        (imageAnswerOn(data) || materialAnswerOn(data));
      if (enabling && sameLiveCard && !old.teacherOnly && !attachment &&
          current.title === rawTitle && current.content === rawContent &&
          isDeepStrictEqual({ ...old, answer: true }, submitted)) {
        // A written requirement must not retroactively change an issued
        // homework total. A speaking plan never counts towards completion.
        if (current.type !== "speak" && await issuedHomeworkCard(tx, teacher.id, taskId))
          return { ok: false as const, error: lang === "ru"
            ? "Эта карточка уже выдана как домашнее задание. Новое поле изменит условия его выполнения."
            : "This card has already been issued as homework. Adding a field would change its requirements." };
        await tx.task.update({ where: { id: taskId }, data: {
          options: { ...(current.options as Prisma.JsonObject), answer: true, builderRevision: randomUUID() },
        } });
        return { ok: true as const, id: taskId };
      }
      // A stale editor must not reverse the opt-in or bundle other edits
      // with it, even in a planned lesson with only timing telemetry.
      if ((enabling || old.answer === true) &&
          (old.builderRevision !== submitted.builderRevision ||
            (enabling && await tx.lessonInstance.findFirst({ where: { templateId: lessonId }, select: { id: true } }))))
        return { ok: false as const, error: t("crs.historyProtected") };
      if (meaningChanged && await builderHistoryProtected(tx, teacher.id, [lessonId], [taskId],
        { allowTimingOnlyAnswers: sameLiveCard }))
        return { ok: false as const, error: t("crs.historyProtected") };
      if (!meaningChanged) {
        const tags = cleanTags(submitted.tags);
        if (!isDeepStrictEqual(old.tags, tags)) {
          await tx.task.update({ where: { id: taskId }, data: { options: JSON.parse(JSON.stringify({ ...old, tags })) } });
        }
      } else {
        // Never delete answers during an edit. The exception to the
        // previous-work guard above is an empty timing-only row, whose id and
        // durations must survive a same-card edit.
        await tx.task.update({ where: { id: taskId }, data: { ...data,
          options: { ...data.options, builderRevision: randomUUID() },
        } });
      }
      return { ok: true as const, id: taskId };
    }, builderTransactionOptions);
    if (result.ok) refreshBuilder(lessonId);
    return result;
  }
  const validation = validatedContent();
  if (!validation.ok) return validation;
  const data = taskData(validation.content);
  const created = await db.$transaction(async (tx) => {
    const [template] = await tx.$queryRaw<{ sections: Prisma.JsonValue }[]>`
      SELECT sections FROM "LessonTemplate" WHERE id = ${lessonId} FOR UPDATE
    `;
    if (!template) return null;
    const rubrics = ((template.sections as Rubric[]) ?? []).filter((r) => r?.id);
    const anchored = typeof position === "object" && position !== null;
    if (section === "lesson" && data.rubricId && !rubrics.some(({ id }) => id === data.rubricId)) return null;
    const firstRubric = anchored && section === "lesson" && data.rubricId === rubrics[0]?.id;
    const siblings = await tx.task.findMany({
      where: {
        templateId: lessonId, section,
        ...(firstRubric ? { OR: [{ rubricId: data.rubricId }, { rubricId: null }] } : { rubricId: data.rubricId }),
      },
      orderBy: [{ order: "asc" }, { id: "asc" }], select: { id: true, order: true },
    });
    const index = typeof position === "number" ? position : position?.index;
    const before = anchored ? siblings.findIndex((s) => s.id === position.before) : -1;
    const after = anchored ? siblings.findIndex((s) => s.id === position.after) : -1;
    const at = before >= 0 ? before : after >= 0 ? after + 1
      : index !== undefined && Number.isSafeInteger(index) && index >= 0 && index <= siblings.length ? index : siblings.length;
    const task = await tx.task.create({ data: { ...data, templateId: lessonId, order: at } });
    for (const [i, sibling] of siblings.entries()) {
      const order = i >= at ? i + 1 : i;
      if (sibling.order !== order) await tx.task.update({ where: { id: sibling.id }, data: { order } });
    }
    return task;
  });
  if (!created) {
    const { t } = await getT();
    return { ok: false, error: t("ai.exerciseRubricGone") };
  }
  refreshBuilder(lessonId);
  return { ok: true, id: created.id };
}

// Bind undo to one removal and the exact layout left behind. Answers,
// assignment edits and live telemetry are independent and never rolled back.
async function removalLayout(tx: Prisma.TransactionClient, templateId: string) {
  const layout = await tx.lessonTemplate.findUniqueOrThrow({ where: { id: templateId }, select: {
    sections: true, tasks: { orderBy: { id: "asc" }, select: {
      id: true, section: true, rubricId: true, order: true,
    } },
  } });
  return createHash("sha256").update(JSON.stringify(layout)).digest("hex");
}

export type RemovalSnapshot = { templateId: string; section: string; rubricId: string | null;
  type: string; title: string; content: string; hidden: boolean; options: TaskOptions };

export async function deleteTask(id: string, confirmed = false, expected?: RemovalSnapshot): Promise<R> {
  const teacher = await me();
  const task = await ownTask(id, teacher.id);
  const result = await db.$transaction(async tx => {
    if (!(await lockBuilderTemplates(tx, [task.templateId])).length) return "missing";
    const current = await tx.task.findFirst({ where: { id, templateId: task.templateId } });
    if (!current || isArchivedMaterial(current.section)) return "missing";
    if (expected && (expected.templateId !== current.templateId || current.section !== expected.section ||
        current.rubricId !== expected.rubricId || current.type !== expected.type || current.title !== expected.title ||
        current.content !== expected.content || current.hidden !== expected.hidden ||
        !isDeepStrictEqual(current.options ?? {}, expected.options))) return "changed";
    const protectedHistory = await builderHistoryProtected(tx, teacher.id, [task.templateId], [id]);
    // Legacy automatic homework may lack an explicit ID; preserve its current
    // assignment before the row leaves the prepared homework section.
    const legacy = current.section === "homework" && !current.hidden &&
      !(current.options as TaskOptions | null)?.teacherOnly ? await tx.homework.findMany({ where: {
        manual: false, lessonInstance: { teacherId: teacher.id, templateId: task.templateId },
        NOT: { removedTaskIds: { has: id } },
      }, select: { id: true, taskIds: true, extraTaskIds: true } }) : [];
    if (protectedHistory || legacy.length) {
      if (confirmed !== true) return "protected";
      for (const row of legacy) if (!row.taskIds.includes(id) && !row.extraTaskIds.includes(id)) {
        await tx.homework.updateMany({ where: { id: row.id, manual: false,
          NOT: [{ removedTaskIds: { has: id } }, { taskIds: { has: id } }, { extraTaskIds: { has: id } }] }, data: { taskIds: { push: id } } });
      }
    }
    const removalId = randomUUID();
    await tx.task.update({ where: { id }, data: {
      section: `archived:${current.section}`,
      options: { ...(current.options as Prisma.JsonObject), removalId },
    } });
    return { token: removalId + "." + await removalLayout(tx, task.templateId) };
  }, builderTransactionOptions);
  if (typeof result === "string") return historyError();
  refreshBuilder(task.templateId);
  return { ok: true, token: result.token };
}

export async function undoCardRemoval(templateId: string, id: string, token: string): Promise<R> {
  const teacher = await me();
  await ownLesson(templateId, teacher.id);
  const restored = await db.$transaction(async tx => {
    if (!(await lockBuilderTemplates(tx, [templateId])).length) return false;
    const card = await tx.task.findFirst({ where: { id, templateId,
      template: { unit: { course: { teacherId: teacher.id } } } } });
    if (!card || !isArchivedMaterial(card.section)) return false;
    const { removalId, ...options } = (card.options ?? {}) as Prisma.JsonObject;
    if (typeof removalId !== "string" || token !== removalId + "." + await removalLayout(tx, templateId)) return false;
    await tx.task.update({ where: { id }, data: {
      section: originalMaterialSection(card.section), options: { ...options, builderRevision: randomUUID() },
    } });
    return true;
  }, builderTransactionOptions);
  if (!restored) return { ok: false, error: (await getT()).lang === "ru"
    ? "Материал изменился. Отмена недоступна." : "Material changed. Cannot undo." };
  refreshBuilder(templateId);
  return { ok: true, id };
}

/** Глазик: видит ли задание ученик (закрытый глазик — только учитель). Старое «скрыто» снимается тем же нажатием. */
export async function toggleStudentSees(id: string): Promise<R> {
  const teacher = await me();
  const task = await ownTask(id, teacher.id);
  const result = await db.$transaction(async tx => {
    if (!(await lockBuilderTemplates(tx, [task.templateId])).length) return "missing";
    const current = await tx.task.findFirst({ where: { id, templateId: task.templateId } });
    if (!current || isArchivedMaterial(current.section)) return "missing";
    const o = (current.options ?? {}) as Record<string, unknown>;
    // Never hide a card that gives access to a learner's previous work.
    if (!current.hidden && !o.teacherOnly &&
        await builderHistoryProtected(tx, teacher.id, [task.templateId], [id])) return "protected";
    const options = current.hidden ? { ...o, hidden: undefined, teacherOnly: undefined } : { ...o, teacherOnly: o.teacherOnly ? undefined : true,
      ...(!o.teacherOnly ? { builderRevision: randomUUID() } : {}),
    };
    await tx.task.update({ where: { id }, data: { hidden: false, options: JSON.parse(JSON.stringify(options)) } });
    return "saved";
  }, builderTransactionOptions);
  if (result === "protected") return historyError();
  if (result !== "saved") return { ok: false, error: "not found" };
  refreshBuilder(task.templateId);
  return { ok: true };
}

export async function toggleTaskHidden(id: string): Promise<R> {
  const teacher = await me();
  const task = await ownTask(id, teacher.id);
  const result = await db.$transaction(async tx => {
    if (!(await lockBuilderTemplates(tx, [task.templateId])).length) return "missing";
    const current = await tx.task.findFirst({ where: { id, templateId: task.templateId } });
    if (!current || isArchivedMaterial(current.section)) return "missing";
    if (!current.hidden && await builderHistoryProtected(tx, teacher.id, [task.templateId], [id])) return "protected";
    const options = { ...((current.options as object) ?? {}), hidden: !current.hidden || undefined,
      ...(!current.hidden ? { builderRevision: randomUUID() } : {}),
    };
    await tx.task.update({ where: { id }, data: { hidden: !current.hidden, options: JSON.parse(JSON.stringify(options)) } });
    return "saved";
  }, builderTransactionOptions);
  if (result === "protected") return historyError();
  if (result !== "saved") return { ok: false, error: "not found" };
  refreshBuilder(task.templateId);
  return { ok: true };
}

/** Новый порядок заданий секции; можно перенести неиспользованное задание в другую рубрику или в домашку. */
export async function placeTasks(lessonId: string, section: "lesson" | "homework" | "words", rubricId: string | null, ids: string[]): Promise<R> {
  const teacher = await me();
  await ownLesson(lessonId, teacher.id);
  if (new Set(ids).size !== ids.length || !["lesson", "homework", "words"].includes(section)) return { ok: false, error: "invalid" };
  const result = await db.$transaction(async tx => {
    if (!(await lockBuilderTemplates(tx, [lessonId])).length) return "missing";
    const template = await tx.lessonTemplate.findUniqueOrThrow({ where: { id: lessonId }, select: { sections: true } });
    const rubrics = (template.sections as Rubric[]) ?? [];
    const first = rubrics[0]?.id;
    if (section === "lesson" && rubricId && !rubrics.some(r => r.id === rubricId)) return "missing";
    const own = await tx.task.findMany({ where: { id: { in: ids }, templateId: lessonId, section: { in: [...activeMaterialSections] } }, select: { id: true, section: true, rubricId: true, options: true } });
    if (own.length !== ids.length) return "missing";
    const moved = own.filter(task => task.section !== section ||
      (section === "lesson" && (task.rubricId ?? first) !== (rubricId ?? first))).map(task => task.id);
    if (moved.length && await builderHistoryProtected(tx, teacher.id, [lessonId], moved)) return "protected";
    // Reordering without changing a card's section keeps its answers and visibility.
    const movedSet = new Set(moved);
    for (const [order, id] of ids.entries()) await tx.task.update({ where: { id }, data: {
      order, section, rubricId: section === "lesson" ? rubricId : null,
      ...(movedSet.has(id) ? { options: JSON.parse(JSON.stringify({
        ...((own.find(task => task.id === id)?.options ?? {}) as object), builderRevision: randomUUID(),
      })) } : {}),
    } });
    return "saved";
  }, builderTransactionOptions);
  if (result === "protected") return historyError();
  if (result !== "saved") return { ok: false, error: "not found" };
  refreshBuilder(lessonId);
  return { ok: true };
}

/** Новое пустое задание выбранного типа. */
export async function addTaskOfType(lessonId: string, section: "lesson" | "homework" | "words", rubricId: string | null, type: TaskType, index?: number): Promise<R> {
  return saveTask(lessonId, null, { section, rubricId, ...emptyTaskFields(type) }, index);
}

// ───────── Поделиться ─────────

export async function setShare(lessonId: string, on: boolean): Promise<R> {
  const teacher = await me();
  const l = await ownLesson(lessonId, teacher.id);
  const token = l.shareToken ?? randomToken(16);
  await db.lessonTemplate.update({ where: { id: lessonId }, data: { shareOn: on, shareToken: token } });
  refreshBuilder(lessonId);
  return { ok: true, token };
}

/** Новая ссылка — старая перестаёт работать. */
export async function resetShare(lessonId: string): Promise<R> {
  const teacher = await me();
  await ownLesson(lessonId, teacher.id);
  const token = randomToken(16);
  await db.lessonTemplate.update({ where: { id: lessonId }, data: { shareToken: token, shareOn: true } });
  refreshBuilder(lessonId);
  return { ok: true, token };
}

// ───────── Избранные типы заданий ─────────

/** Избранные типы и свои формулировки учителя — для каталога и редактора (каталог открывают и из урока, и из конструктора). */
export async function getBuilderPrefs(): Promise<{ fav: string[]; titles: Record<string, string[]> }> {
  const teacher = await me();
  const prof = await db.teacherProfile.findUnique({ where: { userId: teacher.id }, select: { settings: true } });
  const st = (prof?.settings ?? {}) as { favTypes?: string[]; myTitles?: Record<string, string[]> };
  return { fav: (st.favTypes ?? []).filter(isType), titles: st.myTitles ?? {} };
}

/** «Сохранить формулировку»: своя формулировка становится подсказкой-кнопкой у этого типа задания (remove — убрать). */
export async function saveMyTitle(type: string, title: string, remove = false): Promise<{ ok: boolean; titles?: string[] }> {
  if (!isType(type)) return { ok: false };
  const teacher = await me();
  const x = cleanTitle(String(title ?? ""));
  if (!x) return { ok: false };
  const prof = await db.teacherProfile.findUnique({ where: { userId: teacher.id } });
  if (!prof) return { ok: false };
  const st = (prof.settings ?? {}) as { myTitles?: Record<string, string[]> };
  const cur = (st.myTitles?.[type] ?? []).filter((v) => v !== x);
  const list = remove ? cur : [...cur, x].slice(-12);
  await db.teacherProfile.update({ where: { userId: teacher.id }, data: { settings: { ...(st as object), myTitles: { ...(st.myTitles ?? {}), [type]: list } } } });
  return { ok: true, titles: list };
}

export async function setFavourites(types: string[]): Promise<R> {
  const teacher = await me();
  const prof = await db.teacherProfile.findUnique({ where: { userId: teacher.id } });
  const settings = { ...((prof?.settings as object) ?? {}), favTypes: types.filter(isType).slice(0, 30) };
  await db.teacherProfile.update({ where: { userId: teacher.id }, data: { settings } });
  return { ok: true };
}
