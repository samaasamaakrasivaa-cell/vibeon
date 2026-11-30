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
  const totals = (rows: LessonTaskEvidence[]) => rows.reduce((sum, task) => {
    const worked = task.correct + task.incorrect + task.recorded > 0 || task.teacherMarked;
    return {
      worked: sum.worked + (worked ? 1 : 0),
      correct: sum.correct + task.correct,
      incorrect: sum.incorrect + task.incorrect,
    };
  }, { worked: 0, correct: 0, incorrect: 0 });
  const trend = (correct: number, incorrect: number) => {
    const answered = correct + incorrect;
    if (!answered) return lang === "en" ? "saved, but not auto-checked" : "ответы есть, автопроверки не было";
    if (!incorrect) return lang === "en" ? "no mistakes, this is holding" : "ошибок нет, это держится";
    if (incorrect > correct) return lang === "en" ? "more mistakes than correct answers, not secure yet" : "ошибок больше, чем верных: пока не закрепилось";
    if (incorrect === correct) return lang === "en" ? "half and half, partial understanding" : "верно и неверно поровну: понимание частичное";
    return lang === "en" ? "more correct answers, but mistakes still repeat" : "верных больше, но ошибки ещё повторяются";
  };
  const lines = (rows: LessonTaskEvidence[]) => {
    const groups = new Map<string, { correct: number; incorrect: number }>();
    for (const task of rows) {
      if (!(task.correct + task.incorrect + task.recorded > 0 || task.teacherMarked)) continue;
      const name = task.topicName || task.title;
      const group = groups.get(name) ?? { correct: 0, incorrect: 0 };
      group.correct += task.correct;
      group.incorrect += task.incorrect;
      groups.set(name, group);
    }
    return [...groups.entries()].map(([name, group]) => lang === "en"
      ? `• ${name}: ${group.correct} correct, ${group.incorrect} mistakes. ${trend(group.correct, group.incorrect)}.`
      : `• ${name}: верно ${group.correct}, ошибки ${group.incorrect}. ${trend(group.correct, group.incorrect)}.`);
  };
  const points = note.trim().split(/\n+|•\s+|;\s+|(?<=[.!?])\s+|,\s+(?=[A-Za-zА-Яа-яЁё])/).map((part) => part.trim()).filter((part) => part.length > 2);
  const weak = [...lines(during), ...lines(homework)].length
    ? [...new Map([...during, ...homework].filter((task) => task.incorrect > 0).map((task) => [task.topicName || task.title, task.topicName || task.title])).values()]
    : [];
  const home = totals(homework);
  const lesson = totals(during);
  const homeWhen = span.homeworkFrom ? `${clock(span.homeworkFrom, tz, lang)} – ${clock(span.lessonStart, tz, lang)}` : "";
  const lessonWhen = `${clock(span.lessonStart, tz, lang)} – ${clock(span.lessonEnd, tz, lang)}`;
  const homeLines = lines(homework);
  const lessonLines = lines(during);
  if (lang === "en") {
    return [
      "Topics",
      span.homeworkFrom ? `Homework (${homeWhen}): ${home.worked} tasks, ${home.correct} correct, ${home.incorrect} mistakes.` : "No earlier lesson, so homework between lessons was not included.",
      homeLines.join("\n"),
      lesson.worked
        ? `During the lesson (${lessonWhen}): ${lesson.worked} tasks, ${lesson.correct} correct, ${lesson.incorrect} mistakes. ${trend(lesson.correct, lesson.incorrect)}.`
        : `During the lesson (${lessonWhen}) there are no saved answers on this lesson yet.`,
      lessonLines.join("\n"),
      points.length ? `Teacher’s points\n${points.map((point) => `• ${point.replace(/^[.]+|[.]+$/g, "")}`).join("\n")}` : "",
      weak.length ? `For the next check: ${weak.join(", ")}.` : points.length ? "For the next check, use the teacher’s points above as separate items." : "",
    ].filter(Boolean).join("\n\n");
  }
  return [
    "Темы",
    span.homeworkFrom ? `Домашняя работа (${homeWhen}): ${home.worked} заданий, верно ${home.correct}, ошибки ${home.incorrect}.` : "Прошлого урока нет, поэтому домашка между уроками не подключалась.",
    homeLines.join("\n"),
    lesson.worked
      ? `На уроке (${lessonWhen}): ${lesson.worked} заданий, верно ${lesson.correct}, ошибки ${lesson.incorrect}. ${trend(lesson.correct, lesson.incorrect)}.`
      : `На уроке (${lessonWhen}) в этом занятии сохранённых ответов пока нет.`,
    lessonLines.join("\n"),
    points.length ? `Замечания преподавателя\n${points.map((point) => `• ${point.replace(/^[.]+|[.]+$/g, "")}`).join("\n")}` : "",
    weak.length ? `Для контрольного среза: ${weak.join(", ")}.` : points.length ? "Для контрольного среза взять замечания преподавателя отдельными пунктами." : "",
  ].filter(Boolean).join("\n\n");
}

async function evidenceFor(client: Client, lesson: { id: string; studentId: string; templateId: string | null; slotId: string | null; teacherId: string | null; live: unknown; startsAt: Date; durationMin: number }) {
  const span = await lessonSpan(client, lesson);
  const from = new Date(span.lessonStart.getTime() - 5 * 60000);
  const to = new Date(span.lessonEnd.getTime() + 30 * 60000);
  const [onLesson, duringWindow] = await Promise.all([
    client.answer.findMany({
      where: { lessonInstanceId: lesson.id, studentId: lesson.studentId },
      select: answerSelect,
      orderBy: [{ task: { order: "asc" } }, { taskId: "asc" }],
    }),
    client.answer.findMany({
      where: {
        studentId: lesson.studentId, lessonInstanceId: { not: lesson.id }, updatedAt: { gte: from, lte: to },
        lessonInstance: { teacherId: lesson.teacherId ?? undefined, studentId: lesson.studentId },
      },
      select: answerSelect,
      orderBy: [{ updatedAt: "asc" }, { taskId: "asc" }],
    }),
  ]);
  const lessonAnswers = [...onLesson];
  const seen = new Set(lessonAnswers.map((row) => row.taskId));
  for (const row of duringWindow) if (!seen.has(row.taskId)) lessonAnswers.push(row);
  const homeworkRows = span.homeworkFrom ? await client.answer.findMany({
    where: {
      studentId: lesson.studentId, hwMs: { gt: 0 }, updatedAt: { gte: span.homeworkFrom, lt: lesson.startsAt },
      lessonInstance: { teacherId: lesson.teacherId ?? undefined, studentId: lesson.studentId },
      task: { section: "homework", hidden: false, ...(seen.size ? { id: { notIn: [...seen] } } : {}) },
    },
    select: answerSelect,
    orderBy: [{ updatedAt: "asc" }, { taskId: "asc" }],
  }) : [];
  const tasks = [
    ...lessonTaskEvidence(homeworkRows.map((row) => row.task), homeworkRows, { sections: ["homework"], countHomeworkTime: true }).map((task) => ({ ...task, period: "homework" as const })),
    ...lessonTaskEvidence(lessonAnswers.map((row) => row.task), lessonAnswers, { sections: ["lesson", "homework", "words"], keepAnyAnswer: true }).map((task) => ({ ...task, period: "lesson" as const })),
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
  return { lesson, report, observation, tasks, span, participants,
    canCallAi: lessonAnalysisAvailable() && (lessonModelEvidence(fresh.tasks).length > 0 || !!observation?.note.trim()) };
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
  const token = `lesson-analysis:${createHash("sha256").update(`${id}:${now.toISOString()}`).digest("hex")}`;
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
    if (existing && existing.state !== "draft") return null;
    if (observation) await writeObservation(client, lesson, teacherId, observation);
    const { tasks, span } = await evidenceFor(client, lesson);
    const note = (observation && typeof observation.text === "string" ? observation.text : readObservation(previous?.notes, lesson)?.note) ?? "";
    const focus = observation ? observationFocus(observation.selected) : readObservation(previous?.notes, lesson)?.focus;
    if (!tasks.length && !note.trim()) return null;
    const teacher = await client.user.findUnique({ where: { id: teacherId }, select: { timezone: true } });
    const evidence = lessonModelEvidence(tasks);
    const noteText = note.trim().slice(0, LESSON_OBSERVATION_MAX);
    const token = allowAi && (evidence.length || noteText) && lessonAnalysisAvailable() ? await reserve(client, id, teacherId) : null;
    const report: LessonAnalysis = { state: "draft", teacherId, studentId: lesson.studentId,
      startsAt: lesson.startsAt.toISOString(), finishedAt: lesson.finishedAt?.toISOString() ?? null, tasks,
      practice: localPractice(evidence), source: "local", pendingUntil: token ? Date.now() + GENERATION_WINDOW : null,
      summary: lessonAnalysisSummary(tasks, noteText, span, teacher?.timezone || "UTC", lang),
      ...(focus ? { focus } : {}) };
    await saveAnalysis(client, id, report);
    return { token, report, input: lessonAnalysisInput(evidence, { note: noteText, lang }) };
  });
  if (!attempt?.token) return;

  const written = await lessonAnalysisChat(attempt.input, attempt.token, { teacherId, userId: teacherId }).catch(() => null);
  await withTeacherLesson(id, teacherId, async (client, lesson) => {
    const stored = await snapshot(client, id, lesson.studentId);
    const report = readAnalysis(stored?.notes, lesson);
    if (!report || report.state !== "draft" || report.pendingUntil !== attempt.report.pendingUntil) return;
    const summary = written?.summary?.trim().slice(0, 4000);
    await saveAnalysis(client, id, { ...report, pendingUntil: null,
      ...(written && analysisPending(report) ? {
        ...(written.practice?.length ? { practice: written.practice } : {}),
        ...(summary ? { summary } : {}),
        source: written.practice?.length || summary ? "ai" : report.source,
      } : {}) });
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
