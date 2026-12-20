import "server-only";
import type { User } from "@prisma/client";
import { db } from "../db";
import { hasHomeworkComparison, homeworkComparisonUrl } from "../class/homework-comparison";
import { homeworkFor } from "../homework";
import { readWritingWork } from "../homework-writing";
import { canPlanStep, runningTimer } from "../study/homework-target";
import { supportData, supportId } from "./homework-support";
import { supportPrefix } from "./homework-support-rules";

type Viewer = Pick<User, "id" | "role">;
type Target = { lessonId: string; taskId: string; generation: number };
type Issued = Awaited<ReturnType<typeof homeworkFor>>[number];

function permitted(source: Issued | undefined, target: Target) {
  const { lessonId, taskId, generation } = target;
  if (!source || runningTimer(source.lesson.live) || runningTimer({ timer: source.groupTimer })) return;
  const { lesson } = source;
  const task = source.assignedTasks.find(item => item.id === taskId);
  const step = source.steps.find(item => item.id === taskId);
  if (!lesson.studentId || lesson.id !== lessonId || !task || task.hidden || !step || step.generation !== generation ||
      step.phase !== "completed" || !canPlanStep(step, task.options)) return;
  const work = readWritingWork(lesson.live);
  const answer = lesson.answers.find(a => a.taskId === taskId && a.studentId === lesson.studentId);
  // The timeline may project REVIEWED for a legacy correction. Only an explicit
  // teacher decision on the stored answer can grant a comparison from a cheer.
  const review = answer?.teacherReview as { ok?: boolean } | null;
  if (answer?.status !== "REVIEWED" || review?.ok !== true || !hasHomeworkComparison(lesson, task, answer, work)) return;
  const at = task.type === "record" || task.type === "speak" ? work.previousRecordings?.[taskId]?.at(-1)?.at
    : work.exercises[taskId]?.attempts?.at(-1)?.returnedAt;
  return at && supportId(lessonId, lesson.studentId, taskId, generation, at);
}

async function currentOwner(viewer: Viewer) {
  if (viewer.role !== "STUDENT") return null;
  return db.student.findFirst({ where: { userId: viewer.id, status: "ACTIVE", teacher: { blockedAt: null } },
    select: { id: true, teacherId: true } });
}

export async function supportLinks(viewer: Viewer, awards: { id: string }[]) {
  const links = new Map<string, string>();
  const ids = awards.map(a => a.id).filter(id => id.startsWith(supportPrefix));
  if (!ids.length) return links;
  const owner = await currentOwner(viewer);
  if (!owner) return links;
  const scope = { studentId: owner.id, teacherId: owner.teacherId };
  const rows = await db.studentEvent.findMany({
    where: { id: { in: ids }, ...scope }, select: { id: true, text: true },
  });
  const targets = rows.flatMap(row => {
    const target = supportData(row.text);
    return target?.confirmedAt ? [{ id: row.id, target }] : [];
  });
  // Batch by the recipient's own lessons, with the same timer and format checks as My Homework.
  const lessons = await homeworkFor(scope, [...new Set(targets.map(t => t.target.lessonId))]);
  const byId = new Map(lessons.map(row => [row.lesson.id, row]));
  for (const { id, target } of targets) {
    if (permitted(byId.get(target.lessonId), target) !== id) continue;
    links.set(id, homeworkComparisonUrl(target.lessonId, target.taskId, target.generation));
  }
  return links;
}

export async function recordSupportComparison(viewer: Viewer, target: Target) {
  const owner = await currentOwner(viewer);
  if (!owner) return;
  const scope = { studentId: owner.id, teacherId: owner.teacherId };
  const [lesson] = await homeworkFor(scope, [target.lessonId]);
  const id = permitted(lesson, target);
  if (!id) return;
  const where = { id, ...scope };
  const event = await db.studentEvent.findFirst({ where });
  const state = event && supportData(event.text);
  if (!event || !state?.confirmedAt || state.comparisonOpenedAt || !(await db.award.findFirst({ where, select: { id: true } }))) return;
  await db.studentEvent.updateMany({ where: { ...where, text: event.text },
    data: { text: JSON.stringify({ ...state, comparisonOpenedAt: Date.now() }) } });
}
