import { imageAnswerOn, materialWriting } from "@/lib/tasks/image-answer";

export function lessonWriting(task: { type: string; options?: unknown }) {
  return task.type === "open" || task.type === "essay" || imageAnswerOn(task) || materialWriting(task);
}
