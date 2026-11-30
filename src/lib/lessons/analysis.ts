import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { lessonAnalysisAvailable, lessonAnalysisChat } from "../ai/gateway";
import { LESSON_ANALYSIS_MODEL, LESSON_ANALYSIS_MONTHLY_LIMIT, lessonAnalysisInput, localPractice, type Practice } from "../ai/lesson-analysis-plan";
import { lessonModelEvidence, lessonTaskEvidence, type LessonTaskEvidence } from "./analysis-facts";
import { observationFocus, type ObservationFocus } from "./observation-focus";

const RESERVATION_KIND = "lesson-analysis-reservation";
const GENERATION_WINDOW = 60_000;
const key = "lessonAnalysisV1";
const observationKey = "lessonObservationV1";
export const LESSON_OBSERVATION_MAX = 600;

export type LessonAnalysis = {
  state: "draft" | "private" | "published";
  teacherId: string;
  studentId: string;
  startsAt: string;
  finishedAt: string | null;
  tasks: LessonTaskEvidence[];
  practice: Practice[];
  source: "local" | "ai";
  pendingUntil: number | null;
  focus?: ObservationFocus | null;
  summary?: string;
};

type Client = Prisma.TransactionClient;
type LessonBinding = { teacherId: string | null; studentId: string | null; startsAt: Date; finishedAt: Date | null };
type BoundLesson = { teacherId: string; studentId: string; startsAt: string; finishedAt: string | null };
type LessonObservation = BoundLesson & { note: string; focus: ObservationFocus | null };

function matchesLesson(bound: BoundLesson, lesson: LessonBinding) {
  return bound.teacherId === lesson.teacherId && bound.studentId === lesson.studentId &&
    bound.startsAt === lesson.startsAt.toISOString() && bound.finishedAt === (lesson.finishedAt?.toISOString() ?? null);
}

function readAnalysis(notes: unknown, lesson: LessonBinding): LessonAnalysis | null {
  const report = (notes as { lessonAnalysisV1?: LessonAnalysis } | null)?.lessonAnalysisV1;
  return report && matchesLesson(report, lesson) ? report : null;
}

function readObservation(notes: unknown, lesson: LessonBinding) {
  const observation = (notes as { lessonObservationV1?: LessonObservation } | null)?.lessonObservationV1;
  if (!observation || !matchesLesson(observation, lesson) || typeof observation.note !== "string") return null;
  return { note: observation.note, focus: observationFocus(observation.focus) };
}

export const analysisPending = (report: LessonAnalysis) => (report.pendingUntil ?? 0) > Date.now();

function teacherLesson(client: Client, id: string, teacherId: string) {
  return client.lessonInstance.findFirst({
    where: { id, teacherId, status: "DONE", student: { teacherId, teacher: { blockedAt: null } } },
    select: { id: true, teacherId: true, studentId: true, slotId: true, startsAt: true, finishedAt: true, durationMin: true, templateId: true, live: true,
      student: { select: { id: true, name: true, lastName: true } } },
  });
}

async function snapshot(client: Client, id: string, studentId: string) {
  return client.lessonSummary.findUnique({
    where: { lessonInstanceId_studentId: { lessonInstanceId: id, studentId } }, select: { notes: true },
  });
}

const answerSelect = {
  taskId: true, payload: true, lessonMs: true, hwMs: true, updatedAt: true,
  task: { select: { id: true, type: true, title: true, content: true, section: true, options: true } },
} as const;

async function lessonSpan(client: Client, lesson: { teacherId: string | null; studentId: string | null; startsAt: Date; durationMin: number }) {
  const previous = lesson.studentId ? await client.lessonInstance.findFirst({
    where: { teacherId: lesson.teacherId, studentId: lesson.studentId, startsAt: { lt: lesson.startsAt }, status: { not: "CANCELLED" } },
    orderBy: { startsAt: "desc" },
    select: { startsAt: true, finishedAt: true, durationMin: true },
  }) : null;
  return {
    homeworkFrom: previous ? (previous.finishedAt ?? new Date(previous.startsAt.getTime() + previous.durationMin * 60000)) : null,
    lessonStart: lesson.startsAt,
    lessonEnd: new Date(lesson.startsAt.getTime() + lesson.durationMin * 60000),
  };
}

function clock(date: Date, tz: string, lang: "ru" | "en") {
  return date.toLocaleString(lang === "ru" ? "ru-RU" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: tz });
}

export function lessonAnalysisSummary(tasks: LessonTaskEvidence[], note: string, span: { homeworkFrom: Date | null; lessonStart: Date; lessonEnd: Date }, tz: string, lang: "ru" | "en") {
  const homework = tasks.filter((task) => task.period === "homework");
  const during = tasks.filter((task) => task.period !== "homework");
  const line = (rows: LessonTaskEvidence[]) => {
    const totals = rows.reduce((sum, task) => ({
      worked: sum.worked + (task.correct + task.incorrect + task.recorded > 0 || task.teacherMarked ? 1 : 0),
      correct: sum.correct + task.correct, incorrect: sum.incorrect + task.incorrect,
    }), { worked: 0, correct: 0, incorrect: 0 });
    const hardest = [...rows].filter((task) => task.incorrect > 0).sort((a, b) => b.incorrect - a.incorrect)[0];
    return { ...totals, hardest: hardest?.topicName || hardest?.title || "" };
  };
  const home = line(homework);
  const lesson = line(during);
  const homeWhen = span.homeworkFrom ? `${clock(span.homeworkFrom, tz, lang)} – ${clock(span.lessonStart, tz, lang)}` : "";
  const lessonWhen = `${clock(span.lessonStart, tz, lang)} – ${clock(span.lessonEnd, tz, lang)}`;
  const detail = (rows: LessonTaskEvidence[]) => rows.filter((task) => task.correct + task.incorrect + task.recorded > 0 || task.teacherMarked)
    .map((task) => {
      const name = task.topicName || task.title;
      return lang === "en"
        ? `• ${name}: ${task.correct} correct, ${task.incorrect} mistakes`
        : `• ${name}: верно ${task.correct}, ошибки ${task.incorrect}`;
    }).join("\n");
  const lessonDetail = detail(during);
  const homeDetail = detail(homework);
  if (lang === "en") {
    return [
      span.homeworkFrom
        ? `Homework (${homeWhen}): ${home.worked} tasks, ${home.correct} correct, ${home.incorrect} mistakes.${home.hardest ? ` Most often: ${home.hardest}.` : ""}${homeDetail ? `\n${homeDetail}` : ""}`
        : "There is no earlier lesson, so homework between lessons was not included.",
      lesson.worked
        ? `During the lesson (${lessonWhen}): ${lesson.worked} tasks, ${lesson.correct} correct, ${lesson.incorrect} mistakes.${lesson.hardest ? ` Most often: ${lesson.hardest}.` : ""}${lessonDetail ? `\n${lessonDetail}` : ""}\n${lesson.incorrect ? "These mistakes are the first thing to review next time." : "The saved answers match the key. This can be a short review next time."}`
        : `During the lesson (${lessonWhen}) there are no saved student answers yet.`,
      note ? `Teacher’s note: ${note}` : "",
    ].filter(Boolean).join("\n\n");
  }
  return [
    span.homeworkFrom
      ? `Домашняя работа (${homeWhen}): ${home.worked} заданий, верно ${home.correct}, ошибки ${home.incorrect}.${home.hardest ? ` Чаще всего: ${home.hardest}.` : ""}${homeDetail ? `\n${homeDetail}` : ""}`
      : "Прошлого урока нет, поэтому домашка между уроками не подключалась.",
    lesson.worked
      ? `На уроке (${lessonWhen}): ${lesson.worked} заданий, верно ${lesson.correct}, ошибки ${lesson.incorrect}.${lesson.hardest ? ` Чаще всего: ${lesson.hardest}.` : ""}${lessonDetail ? `\n${lessonDetail}` : ""}\n${lesson.incorrect ? "С этого и стоит начать следующий урок: разобрать эти ошибки на новом примере." : "Сохранённые ответы совпали с ключом. На следующем уроке достаточно коротко вспомнить тему."}`
      : `На уроке (${lessonWhen}) сохранённых ответов ученика пока нет.`,
    note ? `Наблюдение преподавателя: ${note}` : "",
  ].filter(Boolean).join("\n\n");
}

async function evidenceFor(client: Client, lesson: { id: string; studentId: string; templateId: string | null; slotId: string | null; teacherId: string | null; live: unknown; startsAt: Date; durationMin: number }) {
  const span = await lessonSpan(client, lesson);
  const templateId = lesson.templateId;
  const host = lesson.slotId && await client.lessonInstance.findFirst({ where: { slotId: lesson.slotId, teacherId: lesson.teacherId },
    orderBy: { id: "asc" }, select: { live: true } });
  const hidden = (host ? host.live : lesson.live) as { hidden?: string[] } | null;
  const lessonRows = templateId ? await client.answer.findMany({
    where: { lessonInstanceId: lesson.id, studentId: lesson.studentId,
      task: { templateId, section: "lesson", hidden: false, ...(Array.isArray(hidden?.hidden) ? { id: { notIn: hidden.hidden } } : {}) } },
    select: answerSelect,
    orderBy: [{ task: { order: "asc" } }, { taskId: "asc" }],
  }) : await client.answer.findMany({
    where: { lessonInstanceId: lesson.id, studentId: lesson.studentId, task: { section: "lesson", hidden: false } },
    select: answerSelect,
    orderBy: [{ task: { order: "asc" } }, { taskId: "asc" }],
  });
  const duringLesson = (row: { lessonMs: number; hwMs: number; updatedAt: Date }) => {
    const at = row.updatedAt.getTime();
    const inClass = at >= span.lessonStart.getTime() - 5 * 60000 && at <= span.lessonEnd.getTime() + 15 * 60000;
    return row.lessonMs > 0 || inClass || !(row.hwMs > 0);
  };
  const lessonAnswers = lessonRows.filter(duringLesson);
  const countedAsHomeworkTime = lessonAnswers.filter((row) => !row.lessonMs && row.hwMs > 0);
  const homeworkRows = span.homeworkFrom ? await client.answer.findMany({
    where: {
      studentId: lesson.studentId, hwMs: { gt: 0 }, updatedAt: { gte: span.homeworkFrom, lt: lesson.startsAt },
      lessonInstance: { teacherId: lesson.teacherId ?? undefined, studentId: lesson.studentId },
      task: { section: "homework", hidden: false },
    },
    select: answerSelect,
    orderBy: [{ updatedAt: "asc" }, { taskId: "asc" }],
  }) : [];
  const tasks = [
    ...lessonTaskEvidence(homeworkRows.map((row) => row.task), homeworkRows, { sections: ["homework"], countHomeworkTime: true }).map((task) => ({ ...task, period: "homework" as const })),
    ...lessonTaskEvidence(lessonAnswers.filter((row) => !countedAsHomeworkTime.includes(row)).map((row) => row.task), lessonAnswers, { sections: ["lesson"] }).map((task) => ({ ...task, period: "lesson" as const })),
    ...lessonTaskEvidence(countedAsHomeworkTime.map((row) => row.task), countedAsHomeworkTime, { sections: ["lesson"], keepHomeworkTime: true }).map((task) => ({ ...task, period: "lesson" as const })),
  ];
  return { tasks, span };
}

export async function teacherLessonAnalysis(id: string, teacherId: string) {
  const lesson = await teacherLesson(db, id, teacherId);
  if (!lesson?.student || !lesson.studentId) return null;
  const stored = await snapshot(db, id, lesson.studentId);
  const report = readAnalysis(stored?.notes, lesson);
  const observation = readObservation(stored?.notes, lesson);
  const span = await lessonSpan(db, lesson);
  const fresh = await evidenceFor(db, { ...lesson, studentId: lesson.studentId });
  const worked = (rows: LessonTaskEvidence[]) => rows.some((task) => task.period !== "homework" && (task.correct + task.incorrect + task.recorded > 0 || task.teacherMarked));
  const tasks = report && (report.state !== "draft" || worked(report.tasks) || !worked(fresh.tasks)) ? report.tasks : fresh.tasks;
  const participants = lesson.slotId ? await db.lessonInstance.findMany({
    where: { slotId: lesson.slotId, teacherId, status: "DONE", student: { teacherId } },
    select: { id: true, student: { select: { name: true, lastName: true } } }, orderBy: { id: "asc" },
  }) : [];
  return { lesson, report, observation, tasks, span, participants, canCallAi: lessonAnalysisAvailable() && lessonModelEvidence(tasks).length > 0 };
}

async function withTeacherLesson<T>(id: string, teacherId: string, act: (client: Client,
  lesson: NonNullable<Awaited<ReturnType<typeof teacherLesson>>> & { studentId: string }) => Promise<T>) {
  return db.$transaction(async (client) => {
    const [locked] = await client.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "LessonInstance" WHERE "id" = ${id} AND "teacherId" = ${teacherId} FOR UPDATE
    `;
    if (!locked) return null;
    const lesson = await teacherLesson(client, id, teacherId);
    if (!lesson?.studentId) return null;
    return act(client, { ...lesson, studentId: lesson.studentId });
  });
}

async function saveLessonNotes(client: Client, lessonId: string, studentId: string, value: object) {
  const notes = JSON.stringify(value);
  await client.$executeRaw`
    INSERT INTO "LessonSummary" ("id", "lessonInstanceId", "studentId", "notes", "status", "updatedAt")
    VALUES (${randomUUID()}, ${lessonId}, ${studentId}, ${notes}::jsonb, 'analysis-only', CURRENT_TIMESTAMP)
    ON CONFLICT ("lessonInstanceId", "studentId") DO UPDATE SET
      "notes" = "LessonSummary"."notes" || EXCLUDED."notes"
  `;
}

function saveAnalysis(client: Client, lessonId: string, report: LessonAnalysis) {
  return saveLessonNotes(client, lessonId, report.studentId, { [key]: report });
}

type ObservationInput = { text: unknown; selected: unknown };

function deleteLessonNote(client: Client, id: string, studentId: string, field: string) {
  return client.$executeRaw`
    UPDATE "LessonSummary" SET "notes" = "notes" - ${field}::text
    WHERE "lessonInstanceId" = ${id} AND "studentId" = ${studentId} AND "notes" ? ${field}::text
  `;
}

async function writeObservation(client: Client, lesson: LessonBinding & { id: string; studentId: string }, teacherId: string,
  { text, selected }: ObservationInput) {
  const note = typeof text === "string" ? text.toWellFormed().replace(/\u0000/g, "").trim().slice(0, LESSON_OBSERVATION_MAX).toWellFormed() : "";
  const focus = observationFocus(selected);
  if (!note && !focus) {
    return deleteLessonNote(client, lesson.id, lesson.studentId, observationKey);
  }
  const observation: LessonObservation = { note, focus, teacherId, studentId: lesson.studentId,
    startsAt: lesson.startsAt.toISOString(), finishedAt: lesson.finishedAt?.toISOString() ?? null };
  await saveLessonNotes(client, lesson.id, lesson.studentId, { [observationKey]: observation });
}

export async function saveLessonObservation(id: string, teacherId: string, input: ObservationInput) {
  return withTeacherLesson(id, teacherId, async (client, lesson) => {
    await writeObservation(client, lesson, teacherId, input);
    const stored = await snapshot(client, id, lesson.studentId);
    const report = readAnalysis(stored?.notes, lesson);
    const focus = observationFocus(input.selected);
    if (report?.state === "draft" && (report.focus ?? null) !== focus) {
      if (report.tasks.length || focus) await saveAnalysis(client, id, { ...report, focus });
      else await deleteLessonNote(client, id, lesson.studentId, key);
    }
    return lesson.studentId;
  });
}

export async function lessonCheckpointFocus(studentId: string, teacherId: string, since: Date) {
  const rows = await db.lessonSummary.findMany({
    where: { studentId, notes: { path: [observationKey, "note"], string_contains: "" },
      lessonInstance: { status: "DONE", studentId, teacherId, startsAt: { gte: since }, student: { teacherId, teacher: { blockedAt: null } } } },
    select: { notes: true, lessonInstance: { select: { id: true, startsAt: true, finishedAt: true, teacherId: true, studentId: true } } },
    orderBy: [{ lessonInstance: { startsAt: "desc" } }, { lessonInstanceId: "desc" }], take: 50,
  });
  const byFocus = new Map<ObservationFocus | null, string>();
  for (const row of rows) {
    const observation = readObservation(row.notes, row.lessonInstance);
    if (observation && !byFocus.has(observation.focus)) byFocus.set(observation.focus, row.lessonInstance.id);
  }
  return Array.from(byFocus, ([focus, lessonId]) => ({ focus, lessonId })).slice(0, 5);
}

async function reserve(client: Client, id: string, teacherId: string) {
  // Serialize only the database reservation across app instances, with no network calls under the lock.
  await client.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(791437169)`;
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const token = `lesson-analysis:${createHash("sha256").update(id).digest("hex")}`;
  if (await client.aiCall.findUnique({ where: { id: token }, select: { id: true } })) return null;
  const calls = await client.aiCall.count({ where: { kind: RESERVATION_KIND, createdAt: { gte: start } } });
  if (calls >= LESSON_ANALYSIS_MONTHLY_LIMIT) return null;
  await client.aiCall.create({ data: { id: token, teacherId, userId: teacherId, kind: RESERVATION_KIND,
    provider: "yandex", model: LESSON_ANALYSIS_MODEL, ok: false, createdAt: now } });
  return token;
}

export async function generateLessonAnalysis(id: string, teacherId: string, allowAi: boolean, observation?: ObservationInput, lang: "ru" | "en" = "ru") {
  const attempt = await withTeacherLesson(id, teacherId, async (client, lesson) => {
    const previous = await snapshot(client, id, lesson.studentId);
    const existing = readAnalysis(previous?.notes, lesson);
    const hasLessonWork = (rows: LessonTaskEvidence[] | undefined) => !!rows?.some((task) => task.period !== "homework" && (task.correct + task.incorrect + task.recorded > 0 || task.teacherMarked));
    if (existing && (existing.state !== "draft" || hasLessonWork(existing.tasks))) return null;
    if (observation) await writeObservation(client, lesson, teacherId, observation);
    const { tasks, span } = await evidenceFor(client, lesson);
    const note = (observation && typeof observation.text === "string" ? observation.text : readObservation(previous?.notes, lesson)?.note) ?? "";
    const focus = observation ? observationFocus(observation.selected) : readObservation(previous?.notes, lesson)?.focus;
    if (!tasks.length && !note.trim()) return null;
    const teacher = await client.user.findUnique({ where: { id: teacherId }, select: { timezone: true } });
    const evidence = lessonModelEvidence(tasks);
    const token = allowAi && evidence.length && lessonAnalysisAvailable() ? await reserve(client, id, teacherId) : null;
    const report: LessonAnalysis = { state: "draft", teacherId, studentId: lesson.studentId,
      startsAt: lesson.startsAt.toISOString(), finishedAt: lesson.finishedAt?.toISOString() ?? null, tasks,
      practice: localPractice(evidence), source: "local", pendingUntil: token ? Date.now() + GENERATION_WINDOW : null,
      summary: lessonAnalysisSummary(tasks, note.trim().slice(0, LESSON_OBSERVATION_MAX), span, teacher?.timezone || "UTC", lang),
      ...(focus ? { focus } : {}) };
    await saveAnalysis(client, id, report);
    return { token, report, input: lessonAnalysisInput(evidence) };
  });
  if (!attempt?.token) return;

  const practice = await lessonAnalysisChat(attempt.input, attempt.token, { teacherId, userId: teacherId }).catch(() => null);
  await withTeacherLesson(id, teacherId, async (client, lesson) => {
    const stored = await snapshot(client, id, lesson.studentId);
    const report = readAnalysis(stored?.notes, lesson);
    if (!report || report.state !== "draft" || report.pendingUntil !== attempt.report.pendingUntil) return;
    await saveAnalysis(client, id, { ...report, pendingUntil: null,
      ...(practice && analysisPending(report) ? { practice, source: "ai" } : {}) });
  });
}

export async function approveLessonAnalysis(id: string, teacherId: string, publish: boolean, summary?: string) {
  return withTeacherLesson(id, teacherId, async (client, lesson) => {
    const stored = await snapshot(client, id, lesson.studentId);
    const report = readAnalysis(stored?.notes, lesson);
    if (!report || report.state === "published") return false;
    const text = typeof summary === "string" ? summary.toWellFormed().replace(/\u0000/g, "").trim().slice(0, 4000).toWellFormed() : "";
    await saveAnalysis(client, id, { ...report, ...(text ? { summary: text } : {}), state: publish ? "published" : "private", pendingUntil: null });
    return true;
  });
}

function publishedReports(userId: string) {
  return Prisma.sql`
    FROM "LessonInstance" l
    JOIN "Student" s ON s."id" = l."studentId"
    JOIN "LessonSummary" ls ON ls."lessonInstanceId" = l.id AND ls."studentId" = s.id
    CROSS JOIN LATERAL (SELECT ls."notes" -> ${key}::text AS report) AS r
    WHERE s."userId" = ${userId} AND l.status = 'DONE' AND r.report ->> 'state' = 'published'
      AND r.report ->> 'studentId' = l."studentId" AND r.report ->> 'teacherId' = l."teacherId"
      AND r.report ->> 'startsAt' = to_char(l."startsAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      AND r.report ->> 'finishedAt' IS NOT DISTINCT FROM to_char(l."finishedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  `;
}

export async function publishedLessonAnalysis(id: string, userId: string) {
  const [report] = await db.$queryRaw<{
    date: Date; tasks: Omit<LessonTaskEvidence, "title" | "topicName">[]; practice: Practice[]; focus: unknown;
  }[]>`
    SELECT l."startsAt" AS date, r.report -> 'practice' AS practice, r.report ->> 'focus' AS focus,
      COALESCE((SELECT jsonb_agg(task - 'title' - 'topicName' ORDER BY position)
        FROM jsonb_array_elements(r.report -> 'tasks') WITH ORDINALITY AS items(task, position)), '[]'::jsonb) AS tasks
    ${publishedReports(userId)} AND l.id = ${id}
  `;
  if (!report) return null;
  const tasks = report.tasks.map((task) => ({ ...task, title: "", topicName: null }));
  return { date: report.date, tasks, practice: report.practice, focus: observationFocus(report.focus) };
}

export function recentPublishedAnalysis(studentId: string, userId: string) {
  return db.$queryRaw<{ id: string; date: Date }[]>`
    SELECT l.id, l."startsAt" AS date ${publishedReports(userId)} AND s.id = ${studentId}
    ORDER BY l."startsAt" DESC, l.id DESC LIMIT 5
  `;
}
