import { isHomeworkDraft } from "@/lib/homework-review";
import { writingComplete, writingValues } from "@/lib/homework-writing";
import { imageAnswerOn, materialWriting } from "@/lib/tasks/image-answer";

export function lessonWriting(task: { type: string; options?: unknown }) {
  return task.type === "open" || task.type === "essay" || imageAnswerOn(task) || materialWriting(task);
}

// Pre-submit annotations never imply that every required field has been completed.
// Older partial answers may predate the explicit homework draft flag.
export function draftWriting(task: { type: string; content: string; options?: unknown }, payload: unknown) {
  if (!lessonWriting(task)) return false;
  const values = writingValues(task, payload);
  return Object.values(values).some(text => text.trim()) && (isHomeworkDraft(payload) || !writingComplete(values));
}
