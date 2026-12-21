import "server-only";
import { db } from "./db";
import { homeworkReportDetails } from "./homework";
import { homeworkReportOverview, homeworkReportSelection, homeworkReportStudents } from "./homework-report-selection";
import { homeworkDeadlineSummary } from "./homework-report-summary";
import type { HomeworkFilter } from "./roadmap/homework-completion";
import { confirmedHomeworkActivity, observedHomeworkReport } from "./roadmap/homework-report-source";
import { TYPES } from "./tasks/catalog";
import { homeworkPolicy } from "./tasks/homework-shape";

export type HomeworkReportQuery = { p3Format?: string; p3Category?: string; p3Mode?: string; p3Planned?: string };

export async function loadHomeworkReportData(teacherId: string, {
  period, student, query, details, now = Date.now(),
}: { period?: string; student?: string; query: HomeworkReportQuery; details: boolean; now?: number }) {
  const requested = Number(period);
  const days = ([7, 14, 28, 90].includes(requested) ? requested : homeworkPolicy.days) as 7 | 14 | 28 | 90;
  const window = { from: now - days * homeworkPolicy.interval, to: now };
  const filter: HomeworkFilter = {
    studentId: student || undefined,
    format: Object.hasOwn(TYPES, query.p3Format ?? "") ? query.p3Format : undefined,
    category: query.p3Category === "required" || query.p3Category === "recommended" || query.p3Category === "optional"
      ? query.p3Category : undefined,
    mode: query.p3Mode === "any" || query.p3Mode === "noMic" || query.p3Mode === "silent" || query.p3Mode === "written"
      ? query.p3Mode : undefined,
    planned: query.p3Planned === "yes" ? true : query.p3Planned === "no" ? false : undefined,
  };
  const students = await db.student.findMany({
    where: { teacherId, status: "ACTIVE" }, orderBy: { name: "asc" },
    select: { id: true, name: true, lastName: true, userId: true },
  });
  const selected = homeworkReportStudents(students, student);
  const selectedIds = selected.map(recipient => recipient.id);
  const readRoadmap = async () => {
    const known = await confirmedHomeworkActivity(teacherId, selected, window, filter).catch(() => undefined);
    const observed = await observedHomeworkReport(teacherId, selected, window, filter, known?.deliveries).catch(() => undefined);
    return { filter, known, observed };
  };
  const [selection, roadmap, notices] = await Promise.all([
    homeworkReportSelection(teacherId, selectedIds, window),
    readRoadmap(),
    details && selected.length ? db.notification.findMany({
      where: { userId: { in: selected.flatMap(s => s.userId ?? []) }, kind: { in: ["hw_due", "homework_reminder"] },
        createdAt: { gte: new Date(window.from), lt: new Date(now) } },
      orderBy: { createdAt: "desc" },
      select: { kind: true, createdAt: true, link: true, readAt: true, deliveries: { select: { sentAt: true } } },
    }) : [],
  ]);
  const detailIds = selection.filter(row => row.matchesPeriod).map(row => row.id);
  const history = details ? await homeworkReportDetails(teacherId, detailIds, selectedIds) : [];
  return { days, window, students, selected, history, roadmap, notices,
    overview: homeworkReportOverview(selection, window), deadlines: homeworkDeadlineSummary(teacherId, selection, window) };
}
