"use server";
import { materialWriting, materialContext } from "@/lib/tasks/image-answer";
import { classTaskCanBeUsed } from "@/lib/class/apply-homework-template";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { requireUser } from "../auth/session";
import { getT } from "../i18n/server";
import { isType, type TaskType } from "../tasks/catalog";
import { type ImpMeta, type ImportDestination } from "../tasks/import-json";
import { courseOutlineSchema, OUTLINE_SOURCE_LIMIT, type CourseOutline } from "../tasks/course-outline";
import { parse } from "../tasks/parse";
import { choiceExerciseDraft, EXERCISE_QUESTION_LIMIT, readExerciseChoices } from "../tasks/exercise-choices";
import { EXERCISE_TEXT_LIMIT, type ExerciseDraft } from "../tasks/exercise-attachment";
import { rateLimit } from "../rate-limit";
import { safeExerciseSource } from "./exercise-privacy";
import { issueCourseOutlineDraft } from "../teacher/course-outline-draft";
import { importLessonTasks, importBookTasks } from "../teacher/builder-import";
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
  const { t, lang } = await getT();
  if (!text.trim()) return { ok: false, error: t("ai.err.empty") };
  if (text.length > 40000) return { ok: false, error: lang === "en" ? "Split the source text into parts of up to 40,000 characters." : "Разделите исходный текст на части до 40 000 символов." };
  try { return { ok: true, ...(await run("split", { text }, await aiCtx(user))) }; }
  catch (e) { return fail(e); }
}

/** Atomic full import: all selected tasks are validated before making any change. */
export async function addDraftTasks(lessonId: string, section: "lesson" | "homework" | "words", rubricId: string | null, tasks: DraftTask[], replace = false, meta?: ImpMeta, at?: number, destination?: ImportDestination): Promise<Ok<{ n: number; by: Record<"lesson" | "homework" | "words", number>; failed: { title: string; error: string }[]; lessonId:string; rubricId:string|null; section:"lesson"|"homework"|"words" }>> {
  const user = await requireUser("TEACHER");
  const { lang } = await getT();
  const result = await importLessonTasks({ teacherId: user.id, lessonId, section, rubricId, tasks, replace, meta, at, lang, destination });
  if (result.ok) { revalidatePath("/builder/" + lessonId); revalidatePath("/builder/" + result.lessonId); revalidatePath("/teacher/courses", "layout"); }
  return result;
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
  const { lang } = await getT();
  if (files.length > 10 || files.some(f => f.text.length > 400000)) return {ok:false,error:lang === "en" ? "Use up to 10 files with 400,000 characters each. Split the source." : "Не более 10 файлов по 400 000 символов. Разделите исходный материал."};
  const list = files.filter((f) => f.text?.trim()).map((f) => ({ role: ["student", "workbook", "teacher"].includes(f.role) ? f.role : "student", text: f.text }));
  if (!list.length) { const { t } = await getT(); return { ok: false, error: t("ai.err.empty") }; }
  try {
    const ctx = await aiCtx(user);
    // Большой учебник — по юнитам: каждый кусок отдельно (и кэшируется отдельно).
    const chunks = splitUnits(list);
    const units: { title: string; lessons: { title: string; tasks: DraftTask[] }[] }[] = [];
    if (chunks.length > 30) return {ok:false,error:lang === "en" ? "Split the book into parts of up to 30 source units." : "Разделите учебник на части до 30 исходных юнитов."};
    for (const c of chunks) units.push(...(await run("book", { files: c }, ctx)).units);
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
  const { lang } = await getT();
  const result = await importBookTasks(user.id, plan, f, lang);
  if (result.ok) {
    revalidatePath("/teacher/courses");
    revalidatePath("/teacher/courses/" + result.id);
  }
  return result;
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
  const a = materialWriting(task) ? {
    task: materialContext(task), text: String((payload.val as Record<string, string> | undefined)?.["0"] ?? ""), expected: undefined,
  } : answerText(task.type, `${task.title}\n${task.content}`, payload, task.options);
  const { t } = await getT();
  if (!a.text.replace(/[\d.\s→—-]/g, "")) return { ok: false, error: t("ai.err.noAnswer") };
  const ctx = { ...(await aiCtx(user)), names: [lesson.student?.name, lesson.student?.lastName, user.name] };
  try {
    let check: Check;
    if (materialWriting(task) || task.type === "essay" || (task.type === "image" && (task.options as { answer?: boolean } | null)?.answer)) check = await run("essay", { task: a.task, text: a.text, level: lesson.student?.level ?? undefined, limit: (task.options as { limitWords?: number })?.limitWords }, ctx);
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
