import { HomeworkCompletionReport } from "./HomeworkCompletionReport";
import { homeworkHour, type HomeworkFilter } from "@/lib/roadmap/homework-completion";
import { confirmedHomeworkActivity, observedHomeworkReport } from "@/lib/roadmap/homework-report-source";
import type { homeworkHistoryForReview } from "@/lib/homework";
import { TYPES, type TaskType } from "@/lib/tasks/catalog";

export type HomeworkReportQuery = { p3Format?: string; p3Category?: string; p3Mode?: string; p3Planned?: string };

export async function HomeworkReportSection({ teacherId, rows, students, en, days, student, query, now, details }: {
  teacherId: string;
  rows: Awaited<ReturnType<typeof homeworkHistoryForReview>>;
  students: readonly { id: string; userId: string | null; name: string; lastName: string | null }[];
  en: boolean;
  days: 7 | 14 | 28 | 90;
  student?: string;
  query: HomeworkReportQuery;
  now: number;
  details: boolean;
}) {
  const format = Object.hasOwn(TYPES, query.p3Format ?? "") ? query.p3Format : undefined;
  const category = query.p3Category;
  const mode = query.p3Mode;
  const filter: HomeworkFilter = {
    studentId: student || undefined,
    format,
    category: category === "required" || category === "recommended" || category === "optional" ? category : undefined,
    mode: mode === "any" || mode === "noMic" || mode === "silent" || mode === "written" ? mode : undefined,
    planned: query.p3Planned === "yes" ? true : query.p3Planned === "no" ? false : undefined,
  };
  const period = { from: now - days * 24 * homeworkHour, to: now };
  const known = await confirmedHomeworkActivity(teacherId, students, period, filter).catch(() => undefined);
  const observed = await observedHomeworkReport(teacherId, students, period, filter, known?.deliveries).catch(() => undefined);
  const formats = [...new Set([
    ...(observed?.formats ?? []),
    ...rows.filter(row => row.lesson.teacherId === teacherId).flatMap(row => row.steps.map(step => step.type)),
    ...(format ? [format] : []),
  ])].map(value => ({ value, label: TYPES[value as TaskType]?.[en ? "en" : "ru"] ?? value }));
  return <HomeworkCompletionReport en={en} details={details} days={days} period={period} observation={observed?.observation ?? null} filter={filter}
    students={[
      ...students.map(s => ({ value: s.id, label: [s.name, s.lastName].filter(Boolean).join(" ") })),
      ...(student && !students.some(s => s.id === student) ? [{ value: student, label: en ? "Unavailable student" : "Ученик недоступен" }] : []),
    ]}
    formats={formats} modes={[
      { value: "any", label: en ? "Any format" : "Любой формат" },
      { value: "noMic", label: en ? "Without a microphone" : "Без микрофона" },
      { value: "silent", label: en ? "Quiet" : "В тишине" },
      { value: "written", label: en ? "Written" : "Письменно" },
    ]} completion={observed?.completion ?? null} plans={observed?.plans} sessions={observed?.sessions}
    reminders={observed?.reminders} trend={observed?.trend} rewards={observed?.rewards} comparison={observed?.comparison}
    known={known && { ...known.counts, ...observed?.reminderCounts }} />;
}
