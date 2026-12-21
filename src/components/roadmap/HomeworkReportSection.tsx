import { HomeworkCompletionReport } from "./HomeworkCompletionReport";
import type { HomeworkPeriod } from "@/lib/roadmap/homework-completion";
import type { loadHomeworkReportData } from "@/lib/homework-report-data";
import { TYPES, type TaskType } from "@/lib/tasks/catalog";

type ReportData = Awaited<ReturnType<typeof loadHomeworkReportData>>;

export function HomeworkReportSection({ teacherId, rows, students, en, days, student, roadmap, period, details }: {
  teacherId: string;
  rows: ReportData["history"];
  students: ReportData["students"];
  en: boolean;
  days: 7 | 14 | 28 | 90;
  student?: string;
  roadmap: ReportData["roadmap"];
  period: HomeworkPeriod;
  details: boolean;
}) {
  const { known, observed, filter } = roadmap;
  const { format } = filter;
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
