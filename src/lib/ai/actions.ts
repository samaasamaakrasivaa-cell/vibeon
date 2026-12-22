"use server";
import { classTaskCanBeUsed } from "@/lib/class/apply-homework-template";
import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { requireUser } from "../auth/session";
import { getT } from "../i18n/server";
import { isType, MAX_SECTION_TITLE, sectionTitle, type TaskType } from "../tasks/catalog";
import { cleanOpts, cleanTitle, MAX_TASKS, type ImpMeta } from "../tasks/import-json";
import { cleanInfo } from "../tasks/teacher-info";
import { courseOutlineSchema, OUTLINE_SOURCE_LIMIT, type CourseOutline } from "../tasks/course-outline";
import { parse } from "../tasks/parse";
import { choiceExerciseDraft, EXERCISE_QUESTION_LIMIT, readExerciseChoices } from "../tasks/exercise-choices";
import { EXERCISE_TEXT_LIMIT, type ExerciseDraft } from "../tasks/exercise-attachment";
import { rateLimit } from "../rate-limit";
import { safeExerciseSource } from "./exercise-privacy";
import { saveTask } from "../teacher/courses";
import { issueCourseOutlineDraft } from "../teacher/course-outline-draft";
import { appendCourseUnit } from "../teacher/course-units";
import { aiCode, aiCtx } from "./ctx";
import { parseCourseOutline } from "./course-outline";
import { run, type Ctx } from "./gateway";
import { applyEdits, restoreSpeechDisplay, restoreSpeechRemark, scrubWithMap } from "./check-core";
import { sameAnswer } from "./lite";
import type { Check, DraftTask, Turn } from "./tasks";
import { notify } from "../notify";

type Ok<T> = ({ ok: true } & T) | { ok: false; error: string };
const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");

async function fail(e: unknown): Promise<{ ok: false; error: string }> {
  const { t } = await getT();
  return { ok: false, error: t(`ai.err.${aiCode(e)}`) };
}

/** Задание доступно: учителю — своё, ученику — задание его преподавателя. */
async function taskFor(taskId: string) {
  const user = await requireUser();
  const task = await db.task.findUnique({ where: { id: taskId }, include: { template: { include: { unit: { include: { course: true } } } } } });
  if (!task) throw new Error("not found");
  const owner = task.template.unit.course.teacherId;
  let level: string | null = null;
  if (user.role === "TEACHER") { if (owner !== user.id) throw new Error("not found"); }
  else {
    const s = await db.student.findUnique({ where: { userId: user.id } });
    if (!s || s.teacherId !== owner) throw new Error("not found");
    level = s.level;
  }
  return { user, task, level };
}

// ───────── Конструктор ─────────

/** «Помочь с ИИ»: дописать или придумать содержание задания в нужной разметке. */
export async function helpTask(lessonId: string, input: { type: string; title: string; content: string }): Promise<Ok<{ content: string }>> {
  const user = await requireUser("TEACHER");
  if (!isType(input.type)) return { ok: false, error: "type" };
  const l = await db.lessonTemplate.findUnique({ where: { id: lessonId }, include: { unit: { include: { course: true } } } });
  if (!l || l.unit.course.teacherId !== user.id) return { ok: false, error: "not found" };
  try {
    const r = await run("help", { type: input.type as TaskType, title: str(input.title, 300), content: str(input.content, 12000), lesson: `${l.unit.course.title} · ${l.title}${l.subtitle ? ` · ${l.subtitle}` : ""}`, level: l.unit.course.level ?? undefined }, await aiCtx(user));
    return { ok: true, content: r.content };
  } catch (e) { return fail(e); }
}

/** «Из файла» внутри задания: распознанный текст → содержание этого задания. */
export async function fileToTask(type: string, text: string): Promise<Ok<{ content: string }>> {
  const user = await requireUser("TEACHER");
  if (!isType(type)) return { ok: false, error: "type" };
  if (!text.trim()) { const { t } = await getT(); return { ok: false, error: t("ai.err.empty") }; }
  try { return { ok: true, ...(await run("file", { type: type as TaskType, text: text.slice(0, 30000) }, await aiCtx(user))) }; }
  catch (e) { return fail(e); }
}

/** Local attachment: the model only sees source text the teacher reviewed. */
export async function draftAttachedExercise(lessonId: string, raw: string): Promise<Ok<{ exercises: ExerciseDraft[] }>> {
  const user = await requireUser("TEACHER");
  const { t } = await getT();
  const lesson = await db.lessonTemplate.findFirst({
    where: { id: lessonId, unit: { course: { teacherId: user.id } } }, select: { id: true },
  });
  if (!lesson) return { ok: false, error: t("ai.exerciseFail") };
  if (typeof raw !== "string" || !raw.trim() || raw.length > EXERCISE_TEXT_LIMIT) return { ok: false, error: t("ai.exerciseTextSize") };
  if (!(await rateLimit("exercise-draft:" + user.id, 12))) return { ok: false, error: t("ai.exerciseBusy") };
  const students = await db.student.findMany({
    where: { teacherId: user.id }, select: { name: true, lastName: true, email: true, telegram: true },
  });
  const text = safeExerciseSource(raw, students);
  if (!text) return { ok: false, error: t("ai.exercisePrivate") };
  const choices = readExerciseChoices(text);
  if (choices?.tooLarge) return { ok: false, error: t("ai.exerciseQuestionLimit", { count: EXERCISE_QUESTION_LIMIT }) };
  const title = t("ai.exerciseChoiceTitle");
  if (choices && choices.intro.length + title.length + 2 > 1500) return { ok: false, error: t("ai.exerciseContextLimit") };
  const uncheckedDraft = choices ? choiceExerciseDraft(choices, title) : null;
  if (choices && !uncheckedDraft) return { ok: false, error: t("ai.exerciseTextSize") };
  if (uncheckedDraft && choices?.items.every((item) => item.key || item.review)) return { ok: true, exercises: [uncheckedDraft] };
  try {
    const ctx = await aiCtx(user);
    ctx.names = [...(ctx.names ?? []), ...students.flatMap(({ name, lastName }) => [name, lastName])];
    const { exercises, partial } = await run("exercise", { text, ...(choices ? { choices, title } : {}) }, ctx, { singleAttempt: true });
    if (exercises.length) return { ok: true, exercises };
    return uncheckedDraft ? { ok: true, exercises: [uncheckedDraft] } : { ok: false, error: t(partial ? "ai.exercisePartial" : "ai.exerciseNoDraft") };
  } catch (e) {
    return uncheckedDraft ? { ok: true, exercises: [uncheckedDraft] } : fail(e);
  }
}

/** «Импорт»: текст из файла → несколько заданий (черновик, учитель выбирает, что добавить). */
export async function splitToTasks(text: string): Promise<Ok<{ tasks: DraftTask[] }>> {
  const user = await requireUser("TEACHER");
  if (!text.trim()) { const { t } = await getT(); return { ok: false, error: t("ai.err.empty") }; }
  try { return { ok: true, ...(await run("split", { text: text.slice(0, 40000) }, await aiCtx(user))) }; }
  catch (e) { return fail(e); }
}

/** Сведения урока из готового JSON: блок «Для учителя», длительность (ближайшая из 30/45/60/90/120), подзаголовок. */
const lessonMeta = (m?: ImpMeta) => {
  if (!m) return {};
  const d = m.duration ? [30, 45, 60, 90, 120].reduce((a, b) => (Math.abs(b - m.duration!) < Math.abs(a - m.duration!) ? b : a)) : undefined;
  const ti = cleanInfo(m.teacher);
  return { ...(Object.keys(ti).length ? { teacherInfo: ti as Prisma.InputJsonObject } : {}), ...(d ? { durationMin: d } : {}), ...(m.subtitle ? { subtitle: str(m.subtitle, 160) } : {}) };
};

export async function addDraftTasks(lessonId: string, section: "lesson" | "homework" | "words", rubricId: string | null, tasks: DraftTask[], replace = false, meta?: ImpMeta, at?: number): Promise<Ok<{ n: number; by: Record<"lesson" | "homework" | "words", number>; failed: { title: string; error: string }[] }>> {
  if (tasks.some(task => sectionTitle(task.part).length > MAX_SECTION_TITLE)) {
    const { t } = await getT();
    return { ok: false, error: t("bld.secTitleTooLong", { max: MAX_SECTION_TITLE }) };
  }
  if (meta) {
    const user = await requireUser("TEACHER");
    const l = await db.lessonTemplate.findUnique({ where: { id: lessonId }, include: { unit: { include: { course: true } } } });
    if (!l || l.unit.course.teacherId !== user.id) return { ok: false, error: "not found" };
    const m = lessonMeta(meta);
    if (Object.keys(m).length) await db.lessonTemplate.update({ where: { id: lessonId }, data: m });
  }
  // этап урока не указан (импорт из списка уроков курса) — первый этап урока
  if (section === "lesson" && !rubricId) {
    const l = await db.lessonTemplate.findUnique({ where: { id: lessonId }, select: { sections: true } });
    rubricId = ((l?.sections ?? []) as { id: string }[])[0]?.id ?? null;
  }
  // replace — исправленный файл заменяет урок целиком: старые задания удаляются (если ученики ещё ничего в нём не отвечали)
  // замена урока: задания, которые в новом файле те же (тот же тип, формулировка и раздел), обновляются на месте —
  // ответы учеников на них сохраняются; изменённые и новые создаются заново, лишние старые удаляются вместе с ответами
  let old: { id: string; type: string; title: string; section: string }[] = [];
  if (replace) {
    const user = await requireUser("TEACHER");
    const l = await db.lessonTemplate.findUnique({ where: { id: lessonId }, include: { unit: { include: { course: true } } } });
    if (!l || l.unit.course.teacherId !== user.id) return { ok: false, error: "not found" };
    old = await db.task.findMany({ where: { templateId: lessonId }, orderBy: { order: "asc" }, select: { id: true, type: true, title: true, section: true } });
    const firstSection = tasks.map(task => sectionTitle(task.part)).find(Boolean);
    if (firstSection) await db.lessonTemplate.update({ where: { id: lessonId }, data: { sections: [{ id: randomUUID(), title: firstSection }] } });
  }
  // готовый JSON с этапами («part») и разделами («section»): этап ищем среди рубрик урока по названию, нет — добавляем новую
  const withParts = tasks.some((x) => x.part || (x.section && x.section !== "lesson"));
  let rubricOf = (_x: DraftTask): string | null => rubricId;
  let secOf = (_x: DraftTask) => section;
  if (withParts) {
    const user = await requireUser("TEACHER");
    const l = await db.lessonTemplate.findUnique({ where: { id: lessonId }, include: { unit: { include: { course: true } } } });
    if (!l || l.unit.course.teacherId !== user.id) return { ok: false, error: "not found" };
    const secs = [...((l.sections ?? []) as { id: string; title: string }[])];
    // урок пустой (или заменяется целиком) и в нём одна рубрика — она становится первым этапом из файла
    let spare = secs.length === 1 && (replace || !(await db.task.count({ where: { templateId: lessonId, section: "lesson" } }))) ? secs[0] : null;
    for (const part of new Set(tasks.filter((x) => (x.section ?? "lesson") === "lesson").map((x) => sectionTitle(x.part)).filter(Boolean))) {
      const same = secs.find((r) => r.title.trim().toLowerCase() === part.toLowerCase());
      if (same) { if (same === spare) spare = null; continue; }
      if (spare) { spare.title = part; spare = null; continue; }
      secs.push({ id: randomUUID(), title: part });
    }
    await db.lessonTemplate.update({ where: { id: lessonId }, data: { sections: secs } });
    secOf = (x) => (x.section === "homework" || x.section === "words" ? x.section : x.section === "lesson" || x.part ? "lesson" : section);
    rubricOf = (x) => (secOf(x) !== "lesson" ? null : secs.find((r) => r.title.trim().toLowerCase() === sectionTitle(x.part).toLowerCase())?.id ?? rubricId ?? secs[0]?.id ?? null);
  }
  let n = 0;
  const final: { id: string; section: string; rubricId: string | null }[] = [];
  const by = { lesson: 0, homework: 0, words: 0 }, failed: { title: string; error: string }[] = [];
  // все задания файла (до MAX_TASKS) — раньше здесь было 80, и домашка со словами в конце длинного урока молча терялись
  for (const x of tasks.slice(0, MAX_TASKS)) {
    if (!isType(x.type)) { failed.push({ title: str(x.title, 80), error: "type" }); continue; }
    const sec = secOf(x), rid = rubricOf(x);
    const mi = old.findIndex((o) => o.type === x.type && o.title.trim() === str(x.title, 1500).trim() && o.section === sec);
    const keep = mi >= 0 ? old.splice(mi, 1)[0].id : null;
    const r = await saveTask(lessonId, keep, { section: sec, rubricId: rid, type: x.type, title: x.title, content: x.content, options: { ...(x.options ?? {}), ...(x.teacherOnly ? { teacherOnly: true } : {}) } });
    if (r.ok) { n++; by[sec as keyof typeof by]++; if ("id" in r && r.id) final.push({ id: String(r.id), section: sec, rubricId: sec === "lesson" ? rid : null }); }
    else failed.push({ title: str(x.title, 80), error: r.error ?? "fail" });
  }
  if (replace) {
    if (old.length) await db.task.deleteMany({ where: { id: { in: old.map((o) => o.id) }, templateId: lessonId } });
    // порядок — как в файле, внутри каждого раздела и этапа
    const pos: Record<string, number> = {};
    await db.$transaction(final.map((f) => { const k = `${f.section}:${f.rubricId}`; pos[k] = (pos[k] ?? -1) + 1; return db.task.update({ where: { id: f.id }, data: { order: pos[k] } }); }));
  }
  // «+» между заданиями: новые встают на это место (в своём разделе и этапе), а не в конец
  if (!replace && typeof at === "number" && at >= 0 && final.length) {
    const mine = final.filter((f) => f.section === section && f.rubricId === (section === "lesson" ? rubricId : null)).map((f) => f.id);
    if (mine.length) {
      const list = await db.task.findMany({ where: { templateId: lessonId, section, ...(section === "lesson" ? { rubricId } : {}) }, orderBy: { order: "asc" }, select: { id: true } });
      const rest = list.map((x) => x.id).filter((id) => !mine.includes(id));
      const ids = [...rest.slice(0, at), ...mine, ...rest.slice(at)];
      await db.$transaction(ids.map((id, i) => db.task.update({ where: { id }, data: { order: i } })));
    }
  }
  if (tasks.length > MAX_TASKS) failed.push({ title: "", error: `limit:${tasks.length - MAX_TASKS}` });
  return { ok: true, n, by, failed };
}

/** Предпросмотр оглавления. До подтверждения курс не меняется. */
export async function planCourseOutline(courseId: string, source: string): Promise<Ok<{ outline: CourseOutline; draft: string }>> {
  const user = await requireUser("TEACHER");
  const { t } = await getT();
  const course = await db.course.findFirst({ where: { id: courseId, teacherId: user.id }, select: { id: true } });
  if (!course) return { ok: false, error: t("crs.outline.saveError") };
  const text = str(source, OUTLINE_SOURCE_LIMIT + 1);
  if (!text) return { ok: false, error: t("ai.err.empty") };
  if (text.length > OUTLINE_SOURCE_LIMIT) return { ok: false, error: t("crs.outline.sourceLimit") };
  const outline = courseOutlineSchema.safeParse(parseCourseOutline(text));
  if (!outline.success) return { ok: false, error: t("crs.outline.invalid") };
  if (!outline.data.units.length) return { ok: false, error: t("crs.outline.noUnits") };

  const draft = issueCourseOutlineDraft(user.id, courseId);
  if (!draft) return { ok: false, error: t("ai.err.fail") };
  return { ok: true, outline: outline.data, draft };
}

/** «Из учебника»: файлы с ролями → план курса (юниты, уроки, задания) для проверки урок за уроком. */
export async function bookPlan(files: { role: string; name: string; text: string }[]): Promise<Ok<{ units: { title: string; lessons: { title: string; tasks: DraftTask[] }[] }[] }>> {
  const user = await requireUser("TEACHER");
  const list = files.filter((f) => f.text?.trim()).slice(0, 10).map((f) => ({ role: ["student", "workbook", "teacher"].includes(f.role) ? f.role : "student", text: f.text.slice(0, 400000) }));
  if (!list.length) { const { t } = await getT(); return { ok: false, error: t("ai.err.empty") }; }
  try {
    const ctx = await aiCtx(user);
    // Большой учебник — по юнитам: каждый кусок отдельно (и кэшируется отдельно).
    const chunks = splitUnits(list);
    const units: { title: string; lessons: { title: string; tasks: DraftTask[] }[] }[] = [];
    for (const c of chunks.slice(0, 30)) units.push(...(await run("book", { files: c }, ctx)).units);
    return { ok: true, units };
  } catch (e) { return fail(e); }
}

function splitUnits(files: { role: string; text: string }[]) {
  const RE = /^(?=\s*(?:Unit|Module|Юнит|Раздел)\s+\d+)/im;
  const per: Record<string, Record<string, string>> = {};
  for (const f of files) for (const part of f.text.split(RE)) {
    const n = part.match(/^\s*(?:Unit|Module|Юнит|Раздел)\s+(\d+)/i)?.[1] ?? "0";
    (per[n] ??= {})[f.role] = ((per[n][f.role] ?? "") + "\n" + part).trim();
  }
  const keys = Object.keys(per).sort((a, b) => Number(a) - Number(b));
  const real = keys.filter((k) => k !== "0");
  if (!real.length) return [files];
  if (per["0"]?.student?.trim()) per[real[0]].student = `${per["0"].student}\n${per[real[0]].student ?? ""}`;
  return real.map((k) => Object.entries(per[k]).map(([role, text]) => ({ role, text })));
}

export async function bookCreate(plan: { units: { title: string; lessons: { title: string; tasks: DraftTask[]; meta?: ImpMeta }[] }[] }, f: { courseId?: string; title?: string; level?: string; category?: string }): Promise<Ok<{ id: string; firstLesson: string | null }>> {
  const user = await requireUser("TEACHER");
  const { t } = await getT();
  if (plan.units.some(unit => unit.lessons.some(lesson => lesson.tasks.some(task => sectionTitle(task.part).length > MAX_SECTION_TITLE))))
    return { ok: false, error: t("bld.secTitleTooLong", { max: MAX_SECTION_TITLE }) };
  let courseId = f.courseId;
  if (courseId) {
    const c = await db.course.findUnique({ where: { id: courseId } });
    if (!c || c.teacherId !== user.id) return { ok: false, error: "not found" };
  } else {
    const title = str(f.title, 120);
    if (!title) return { ok: false, error: t("crs.err.title") };
    const order = await db.course.count({ where: { teacherId: user.id } });
    courseId = (await db.course.create({ data: { teacherId: user.id, title, level: str(f.level, 40) || null, category: f.category || "general", order, color: order % 6 } })).id;
  }
  let first: string | null = null;
  for (const u of plan.units.slice(0, 40)) {
    const unit = await appendCourseUnit(courseId, user.id, str(u.title, 120));
    if (!unit) return { ok: false, error: "not found" };
    let lo = 0;
    for (const l of u.lessons.slice(0, 20)) {
      const tasks = l.tasks.filter((x) => isType(x.type)).slice(0, MAX_TASKS);
      // этапы урока: из «part» готового JSON (по порядку появления), иначе одна рубрика Lead-in
      const parts = [...new Set(tasks.filter((x) => (x.section ?? "lesson") === "lesson").map((x) => sectionTitle(x.part)).filter(Boolean))];
      const secs = (parts.length ? parts : ["Lead-in"]).map((title) => ({ id: randomUUID(), title }));
      const rubricOf = (x: DraftTask) => secs.find((r) => r.title === sectionTitle(x.part))?.id ?? secs[0].id;
      const lesson = await db.lessonTemplate.create({ data: { unitId: unit.id, title: str(l.title, 160) || `Lesson ${lo + 1}`, order: lo++, sections: secs, ...lessonMeta(l.meta) } });
      first ??= lesson.id;
      const order: Record<string, number> = {};
      if (tasks.length)
        await db.task.createMany({
          data: tasks.map((x) => {
            const section = x.section === "homework" || x.section === "words" ? x.section : "lesson";
            order[section] = (order[section] ?? -1) + 1;
            return { templateId: lesson.id, section, rubricId: section === "lesson" ? rubricOf(x) : null, type: x.type, title: cleanTitle(str(x.title, 3000)), content: String(x.content ?? "").slice(0, 50000), options: { ...cleanOpts(x.options, x.type), ...(x.teacherOnly ? { teacherOnly: true } : {}) } as Prisma.InputJsonObject, order: order[section] };
          }),
        });
    }
  }
  revalidatePath("/teacher/courses");
  revalidatePath(`/teacher/courses/${courseId}`);
  return { ok: true, id: courseId, firstLesson: first };
}

// ───────── «Мне непонятно» и вопросы ─────────

/** Ученик спрашивает — сначала отвечает ИИ по правилам задания; вопрос виден учителю во вкладке «Спрашивали ИИ». */
export async function askAi(text: string, context: string, taskId?: string): Promise<Ok<{ id: string; answer: string }>> {
  const user = await requireUser("STUDENT");
  const s = await db.student.findUnique({ where: { userId: user.id } });
  if (!s) return { ok: false, error: "no student" };
  const q = str(text, 2000);
  if (!q) return { ok: false, error: "empty" };
  let task = "";
  if (taskId) {
    const tk = await taskFor(taskId).catch(() => null);
    if (tk) task = `${tk.task.title}\n${tk.task.content.slice(0, 4000)}`;
  }
  try {
    const r = await run("explain", { question: q, task: task || str(context, 300), level: s.level ?? undefined }, await aiCtx(user));
    const row = await db.question.create({ data: { studentId: s.id, taskId: taskId && task ? taskId : null, text: q, context: str(context, 300) || null, aiAnswer: r.answer, askedTeacher: false } });
    revalidatePath("/teacher/questions");
    return { ok: true, id: row.id, answer: r.answer };
  } catch (e) { return fail(e); }
}

/** «Спросить преподавателя» после ответа ИИ (вне урока; в уроке — через класс). */
export async function escalateQuestion(id: string): Promise<Ok<object>> {
  const user = await requireUser("STUDENT");
  const q = await db.question.findUnique({ where: { id }, include: { student: true } });
  if (!q || q.student.userId !== user.id) return { ok: false, error: "not found" };
  await db.question.update({ where: { id }, data: { askedTeacher: true } });
  await notify({ userId: q.student.teacherId, kind: "question", title: `${q.student.name}: ${q.text.slice(0, 120)}`, action: "reply", link: "/teacher/questions" });
  revalidatePath("/student/questions");
  revalidatePath("/teacher/questions");
  return { ok: true };
}

/** Черновик ответа учителя на вопрос ученика. */
export async function draftAnswer(id: string): Promise<Ok<{ answer: string }>> {
  const user = await requireUser("TEACHER");
  const q = await db.question.findUnique({ where: { id }, include: { student: true, task: true } });
  if (!q || q.student.teacherId !== user.id) return { ok: false, error: "not found" };
  try {
    const r = await run("draft", { question: q.text, context: [q.context, q.task?.title, q.task?.content.slice(0, 2000)].filter(Boolean).join("\n"), ai: q.aiAnswer ?? undefined }, { ...(await aiCtx(user)), names: [q.student.name, q.student.lastName, user.name] });
    return { ok: true, answer: r.answer };
  } catch (e) { return fail(e); }
}

// ───────── Проверка ответов ─────────

function answerText(type: string, content: string, payload: Record<string, unknown>, options?: unknown) {
  const p = parse(type as TaskType, content);
  if (type === "essay") return { text: String(payload.text ?? ""), task: content, expected: undefined };
  if (type === "image" && (options as { answer?: boolean } | null)?.answer) {
    const images = ((options as { images?: unknown[] } | null)?.images ?? []);
    const val = (payload.val ?? {}) as Record<string, string>;
    return { text: images.map((_, i) => String(val[i] ?? val[String(i)] ?? "")).join("\n"), task: content, expected: undefined };
  }
  if (type === "record") { const r = payload.rec as { transcript?: string } | undefined; return { text: r?.transcript ?? "", task: content, expected: undefined }; }
  const val = (payload.val ?? {}) as Record<number, string>;
  if (p.kind === "pairsArrow") {
    const items = p.items.map((it, i) => ({ ...it, a: (val[i] ?? "").trim() }));
    return {
      text: items.map((it, i) => `${i + 1}. ${it.q}${it.key ? ` (${it.key})` : ""} → ${it.a || "—"}`).join("\n"),
      expected: items.map((it, i) => `${i + 1}. ${it.answers.join(" / ")}`).join("\n"),
      task: content, items,
    };
  }
  if (p.kind === "lines") return { text: p.items.map((q, i) => `${i + 1}. ${q}\n→ ${(val[i] ?? "").trim() || "—"}`).join("\n"), task: content, expected: undefined };
  return { text: JSON.stringify(payload).slice(0, 4000), task: content, expected: undefined };
}

/** «Проверить с ИИ» у учителя: эссе, открытые ответы, перефразирование и перевод (альтернативные ответы), запись. Результат — черновик, ученик увидит его только после «ОК, показать ученику». */
export async function checkAnswer(lessonInstanceId: string, taskId: string): Promise<Ok<{ check: Check }>> {
  const user = await requireUser("TEACHER");
  const lesson = await db.lessonInstance.findUnique({ where: { id: lessonInstanceId }, include: { student: true } });
  if (!lesson || lesson.teacherId !== user.id || !lesson.studentId) return { ok: false, error: "not found" };
  const task = await db.task.findUnique({ where: { id: taskId } });
  if (!task || !await classTaskCanBeUsed(task, lessonInstanceId, true)) return { ok: false, error: "not found" };
  const ans = await db.answer.findUnique({ where: { lessonInstanceId_taskId_studentId: { lessonInstanceId, taskId, studentId: lesson.studentId } } });
  const payload = (ans?.payload ?? {}) as Record<string, unknown>;
  const a = answerText(task.type, `${task.title}\n${task.content}`, payload, task.options);
  const { t } = await getT();
  if (!a.text.replace(/[\d.\s→—-]/g, "")) return { ok: false, error: t("ai.err.noAnswer") };
  const ctx = { ...(await aiCtx(user)), names: [lesson.student?.name, lesson.student?.lastName, user.name] };
  try {
    let check: Check;
    if (task.type === "essay" || (task.type === "image" && (task.options as { answer?: boolean } | null)?.answer)) check = await run("essay", { task: a.task, text: a.text, level: lesson.student?.level ?? undefined, limit: (task.options as { limitWords?: number })?.limitWords }, ctx);
    else if (task.type === "record") check = await checkSpeech(a.task, a.text, ctx);
    else if ("items" in a && a.items) {
      // простые совпадения — кодом, без ИИ; остальное — ИИ оценивает альтернативные ответы
      const rest = a.items.filter((it) => it.a && !it.answers.some((x) => sameAnswer(x, it.a)));
      if (!rest.length) check = { corrected: a.text, notes: [], summary: t("ai.allMatch"), verdict: a.items.every((it) => it.a) ? "ok" : "partly" };
      else check = await run("precheck", { task: a.task, text: a.text, expected: a.expected }, ctx);
    } else check = await run("precheck", { task: a.task, text: a.text }, ctx);
    const draft = { ...check, source: a.text, at: new Date().toISOString() };
    await db.answer.upsert({
      where: { lessonInstanceId_taskId_studentId: { lessonInstanceId, taskId, studentId: lesson.studentId } },
      create: { lessonInstanceId, taskId, studentId: lesson.studentId, payload: {}, status: "NEEDS_REVIEW", aiDraft: draft as Prisma.InputJsonObject },
      update: { aiDraft: draft as Prisma.InputJsonObject },
    });
    return { ok: true, check: draft };
  } catch (e) { return fail(e); }
}

// ───────── Речь ─────────

/** ИИ-собеседник: следующая реплика. */
export async function partnerReply(taskId: string, history: Turn[]): Promise<Ok<{ reply: string }>> {
  try {
    const { user, task, level } = await taskFor(taskId);
    const o = (task.options ?? {}) as { aiPrompt?: string; aiGoal?: string; aiWords?: string };
    const h = history.slice(-20).map((x) => ({ role: x.role === "assistant" ? "assistant" as const : "user" as const, text: str(x.text, 1500) })).filter((x) => x.text);
    const r = await run("partner", { history: h, prompt: o.aiPrompt, goal: o.aiGoal, words: o.aiWords, questions: task.content.slice(0, 2000), level: level ?? undefined }, await aiCtx(user));
    return { ok: true, reply: r.reply };
  } catch (e) { return fail(e); }
}

async function checkSpeech(task: string, source: string, context: Ctx) {
  const names = context.names ?? [];
  const scrubbed = scrubWithMap(source, names);
  const check = await run("speech", { task, text: scrubbed.text }, context);
  if (!check.speech || scrubbed.text === source) return check;
  const { text, map } = restoreSpeechDisplay(check.speech.text, source, scrubbed, names);
  const remarks = check.speech.remarks.map((remark) => restoreSpeechRemark(remark, map, text));
  const errors = remarks.filter((remark) => remark.category !== "transcription");
  return { ...check, speech: { text, remarks }, corrected: applyEdits(text, errors),
    notes: errors.map(({ original, corrected, explanation }) => ({ from: original, to: corrected, why: explanation })) };
}

/** Запись аудио: расшифровка, форматирование и адресные замечания (самопроверка ученика). */
export async function fixSpeech(taskId: string, transcript: string): Promise<Ok<{ check: Check }>> {
  try {
    const { user, task } = await taskFor(taskId);
    const text = typeof transcript === "string" ? transcript.trim() : "";
    if (!text || text.length > 8000) {
      const { t } = await getT();
      return { ok: false, error: t(text ? "air.speechReviewLimit" : "ai.err.noAnswer") };
    }
    return { ok: true, check: await checkSpeech(`${task.title}\n${task.content}`.slice(0, 3000), text, await aiCtx(user)) };
  } catch (e) { return fail(e); }
}
