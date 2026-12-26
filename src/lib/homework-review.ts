import { aiDialogue, hasTurn, homeworkDefect, requiredHighlight } from "./tasks/homework-shape";
import { arrowCheck, buttonHomework, checkedHomework } from "./homework-self-check";
import { parse } from "./tasks/parse";
import { arrowHomeworkStatus, isHomeworkArrow, type ArrowAcceptances } from "./homework-arrow";
import { writingComplete, writingPrompts, writingValues, writtenExercise } from "./homework-writing";
import { imageAnswerOn, materialWriting } from "./tasks/image-answer";
import { TYPES, type TaskOptions, type TaskType } from "./tasks/catalog";
import { progressOf, summary } from "./tasks/progress";

type HomeworkTask = {
  id: string;
  type: string;
  content: string;
  options: unknown;
  section: string;
  hidden: boolean;
};

export type HomeworkReviewAssignment = {
  manual?: boolean;
  extraTaskIds: string[];
  taskIds?: string[];
  removedTaskIds?: string[];
};

export function isAssignedHomeworkTask(
  task: Pick<HomeworkTask, "id" | "options" | "section" | "hidden">,
  hw: HomeworkReviewAssignment,
) {
  const options = task.options as TaskOptions | null;
  if (options?.teacherOnly || hw.removedTaskIds?.includes(task.id)) return false;
  const listed = hw.extraTaskIds.includes(task.id) || !!hw.taskIds?.includes(task.id);
  return hw.manual !== false ? listed && !task.hidden : listed || (task.section === "homework" && !task.hidden);
}

export function canReviewHomeworkTask(type: string, options?: unknown) {
  return !!TYPES[type as TaskType]?.teacherCheck || type === "speak" || type === "transform" || type === "translate"
    || imageAnswerOn({ type, options }) || materialWriting({ type, options });
}

export function countsAsAutoCheckedHomework(type: string, status: string | undefined, hasReview: boolean, options?: unknown) {
  if (TYPES[type as TaskType]?.teacherCheck || imageAnswerOn({ type, options }) || materialWriting({ type, options })) return false;
  return !canReviewHomeworkTask(type, options) || (status === "AUTO_CHECKED" && !hasReview);
}

export function submissionRequired(type: string, options?: unknown) {
  return ["essay", "open", "record", "speak"].includes(type) || imageAnswerOn({ type, options }) || materialWriting({ type, options });
}

export function isHomeworkDraft(payload: unknown) {
  return (payload as { hwDraft?: unknown } | null)?.hwDraft === true;
}

/** What the student submits: the saved recording, or a typed transcript when there is no audio. */
export function speechSubmissionValue(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const { recording, rec } = payload as { recording?: unknown; rec?: unknown };
  if (typeof recording === "string" && recording) return recording;
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return null;
  const { recording: transcriptRecording, transcript } = rec as { recording?: unknown; transcript?: unknown };
  if (typeof transcript !== "string" || !transcript.trim()) return null;
  if ((recording ?? null) !== (transcriptRecording ?? null)) return null;
  return transcript;
}

export function homeworkTaskDone(task: Pick<HomeworkTask, "id" | "type" | "content" | "options">, payload: unknown, confirmed = false) {
  if (homeworkDefect(task)) return null;
  if (aiDialogue(task)) {
    const a = payload as { talk?: unknown; talkFinished?: boolean } | null;
    return confirmed || (!!a?.talkFinished && hasTurn(a.talk));
  }
  if ((task.type === "mark" || task.type === "text") && !requiredHighlight(task) && !materialWriting(task)) return null;
  if (isHomeworkDraft(payload)) return false;
  if (isHomeworkArrow(task.type)) {
    const p = parse(task.type, task.content);
    if (p.kind === "pairsArrow") {
      const check = arrowCheck(task, payload, p.items);
      if (check === "draft" && !confirmed) return false;
      if (check === "skipped" || check === "checked") return true;
    }
  }
  if (materialWriting(task) && requiredHighlight(task) &&
      !Object.values((payload as { sel?: Record<string, boolean> } | null)?.sel ?? {}).some(Boolean)) return false;
  if (writtenExercise(task) && writingPrompts(task).length) return writingComplete(writingValues(task, payload));
  const answer = payload && typeof payload === "object" ? payload as Record<string, unknown> : undefined;
  const steps = progressOf({ ...task, type: task.type as TaskType, options: (task.options ?? {}) as TaskOptions }, answer);
  if (!steps) return null;
  if (buttonHomework(task) && !confirmed) return steps.length > 0 && checkedHomework(task, payload);
  return summary(steps).done;
}

export function needsHomeworkReview(task: HomeworkTask, hw: HomeworkReviewAssignment | undefined, payload: unknown, status: string | undefined, hasReview: boolean, accepted?: ArrowAcceptances, confirmed = false) {
  return !aiDialogue(task) && !!hw && status === "NEEDS_REVIEW" && !hasReview && canReviewHomeworkTask(task.type, task.options) &&
    isAssignedHomeworkTask(task, hw) && homeworkTaskDone(task, payload, confirmed) === true &&
    !["AUTO_CHECKED", "REVIEWED"].includes(arrowHomeworkStatus(task, payload, accepted) ?? "");
}

export function currentHomeworkAnswers<T extends { lessonInstanceId: string; studentId: string }>(rows: T[], lessonId: string, studentId: string | null) {
  return rows.filter((row) => row.lessonInstanceId === lessonId && row.studentId === studentId);
}
