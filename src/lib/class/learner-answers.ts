import "server-only";
import { db } from "@/lib/db";
import type { classAccess } from "@/lib/live/access";
import { isAssignedHomeworkTask } from "@/lib/homework-review";
import { readWritingWork } from "@/lib/homework-writing";
import { builderRevision } from "@/lib/tasks/builder-revision";
import { classroomHomework } from "./homework-template";
import { isEmptyPayload } from "./carry";
import { publicClassState } from "./public-state";
import { canRecoverLessonAnswer, publicLearnerAnswer, type LearnerAnswerSnapshot } from "./lesson-answers";

/** Read only the authenticated learner's ordinary current lesson exercises.
 * Assigned ordinary cards can appear in the lesson, but use only their own
 * saved row. Managed homework writing/speech and historical cards keep
 * their separate revision/draft lifecycle. */
export async function loadLearnerAnswers(access: NonNullable<Awaited<ReturnType<typeof classAccess>>>, templateId: string | null): Promise<LearnerAnswerSnapshot | null> {
  if (access.role !== "student" || !access.own.studentId) return null;
  const sid = access.own.studentId;
  return db.$transaction(async tx => {
    const host = await tx.lessonInstance.findUnique({ where: { id: access.host.id },
      select: { templateId: true, startsAt: true, live: true } });
    const own = await tx.lessonInstance.findUnique({ where: { id: access.own.id },
      select: { studentId: true, templateId: true, live: true, homework: true, student: { select: { userId: true } } } });
    if (!host || !own || own.studentId !== sid || own.student?.userId !== access.own.student?.userId ||
        host.templateId !== templateId) return null;
    const live = publicClassState(host.live), hidden = new Set(live.hidden);
    const snapshot: LearnerAnswerSnapshot = { answers: {}, scopes: {}, pinnedAt: live.templatePinnedAt ?? 0 };
    if (!templateId) return snapshot;
    const work = readWritingWork(own.live);
    const homework = classroomHomework(own.homework, own.live, own.templateId);
    const tasks = await tx.task.findMany({ where: { templateId, section: "lesson", hidden: false },
      select: { id: true, type: true, options: true, section: true, hidden: true } });
    const eligible = tasks.filter(task => !hidden.has(task.id) &&
      !(task.options as { teacherOnly?: boolean } | null)?.teacherOnly &&
      !work.exercises[task.id]?.state && canRecoverLessonAnswer(task, isAssignedHomeworkTask(task, homework)));
    for (const task of eligible) snapshot.scopes[task.id] = {
      revision: builderRevision(task.options) ?? null, generation: work.history?.[task.id]?.length ?? 0, assigned: isAssignedHomeworkTask(task, homework),
    };
    if (!eligible.length) return snapshot;
    const rows = await tx.answer.findMany({ where: { lessonInstanceId: access.own.id, studentId: sid,
      taskId: { in: eligible.map(task => task.id) } }, select: { taskId: true, payload: true } });
    for (const row of rows) if (!isEmptyPayload(row.payload)) snapshot.answers[row.taskId] = publicLearnerAnswer(row.payload as Record<string, unknown>);
    // Same carried-answer semantics as the initial view, only for this learner.
    const missing = eligible.map(task => task.id).filter(id => !snapshot.scopes[id].assigned && !Object.hasOwn(snapshot.answers, id));
    if (missing.length) {
      const carried = await tx.answer.findMany({ where: { studentId: sid, taskId: { in: missing },
        lessonInstanceId: { notIn: access.slot.map(({ id }) => id) },
        lessonInstance: { templateId, startsAt: { lt: host.startsAt } } },
        select: { taskId: true, payload: true }, orderBy: { lessonInstance: { startsAt: "desc" } }, take: 2000 });
      for (const row of carried) if (!Object.hasOwn(snapshot.answers, row.taskId) && !isEmptyPayload(row.payload))
        snapshot.answers[row.taskId] = publicLearnerAnswer(row.payload as Record<string, unknown>);
    }
    return snapshot;
  }, { isolationLevel: "RepeatableRead" });
}
