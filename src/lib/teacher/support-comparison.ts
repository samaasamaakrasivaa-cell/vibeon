import "server-only";
import { examInProgress, lockedAssignments } from "../homework-priority-server";
import { db } from "../db";
import { hasHomeworkComparison, homeworkComparisonUrl } from "../class/homework-comparison";
import { loadWritingHomework } from "../homework-writing-server";
import { supportData, supportId } from "./homework-support";
import { supportPrefix } from "./homework-support-rules";

type Viewer = Parameters<typeof loadWritingHomework>[2];
type Target = { lessonId: string; taskId: string; generation: number };

async function permitted(viewer: Viewer, studentId: string, teacherId: string, target: Target) {
  const { lessonId, taskId, generation } = target;
  const source = await loadWritingHomework(db, lessonId, viewer, { taskId });
  if (!source || source.lesson.studentId !== studentId || source.lesson.teacherId !== teacherId) return;
  const task = source.assigned.find(item => item.id === taskId);
  const work = source.work;
  if (!task || task.hidden || examInProgress(source.lesson.live, taskId) || (await lockedAssignments(db, [taskId])).size ||
      (work.history?.[taskId]?.length ?? 0) !== generation ||
      !hasHomeworkComparison(source.lesson, task, source.answerById.get(taskId), work)) return;
  const at = task.type === "record" || task.type === "speak" ? work.previousRecordings?.[taskId]?.at(-1)?.at
    : work.exercises[taskId]?.attempts?.at(-1)?.returnedAt;
  return at && supportId(lessonId, studentId, taskId, generation, at);
}

export async function supportLinks(viewer: Viewer, awards: { id: string }[]) {
  const links = new Map<string, string>();
  const ids = awards.map(a => a.id).filter(id => id.startsWith(supportPrefix));
  if (viewer.role !== "STUDENT" || !ids.length) return links;
  const rows = await db.studentEvent.findMany({
    where: { id: { in: ids }, student: { userId: viewer.id, status: "ACTIVE", teacher: { blockedAt: null } } },
    select: { id: true, teacherId: true, studentId: true, text: true, student: { select: { teacherId: true } } },
  });
  for (const row of rows) {
    if (row.student.teacherId !== row.teacherId) continue;
    const target = supportData(row.text);
    if (!target?.confirmedAt || await permitted(viewer, row.studentId, row.teacherId, target) !== row.id) continue;
    links.set(row.id, homeworkComparisonUrl(target.lessonId, target.taskId, target.generation));
  }
  return links;
}

export async function recordSupportComparison(viewer: Viewer, target: Target) {
  if (viewer.role !== "STUDENT") return;
  const owner = await db.student.findFirst({ where: { userId: viewer.id, status: "ACTIVE", teacher: { blockedAt: null } },
    select: { id: true, teacherId: true } });
  if (!owner) return;
  const id = await permitted(viewer, owner.id, owner.teacherId, target);
  if (!id) return;
  const where = { id, studentId: owner.id, teacherId: owner.teacherId };
  const event = await db.studentEvent.findFirst({ where });
  const state = event && supportData(event.text);
  if (!event || !state?.confirmedAt || state.comparisonOpenedAt || !(await db.award.findFirst({ where, select: { id: true } }))) return;
  await db.studentEvent.updateMany({ where: { ...where, text: event.text },
    data: { text: JSON.stringify({ ...state, comparisonOpenedAt: Date.now() }) } });
}
