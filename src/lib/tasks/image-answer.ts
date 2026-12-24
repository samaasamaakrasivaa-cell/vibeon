import type { TaskOptions } from "./catalog";

export type ImageAnswerTask = { type: string; content?: string; options?: unknown };

const optionsOf = (task: ImageAnswerTask) => (task.options ?? {}) as TaskOptions;

/** Image card with the answer toggle on and at least one picture. */
export function imageAnswerOn(task: ImageAnswerTask): boolean {
  const options = optionsOf(task);
  return task.type === "image" && options.answer === true && (options.images?.length ?? 0) > 0;
}

export function imageAnswerPrompts(task: ImageAnswerTask) {
  const images = optionsOf(task).images ?? [];
  const fallback = task.content?.trim() ?? "";
  return images.map((image, index) => ({
    key: String(index),
    prompt: image.caption?.trim() || fallback || `Картинка ${index + 1}`,
  }));
}

/** Essay-style review: a normal essay, or an image card with one answer slot. */
export function essayStyleWriting(task: ImageAnswerTask) {
  return task.type === "essay" || (imageAnswerOn(task) && imageAnswerPrompts(task).length === 1);
}

export function singleWritingText(values: Record<string, string>) {
  if (typeof values.text === "string") return values.text;
  const keys = Object.keys(values);
  return keys.length === 1 ? values[keys[0]] ?? "" : "";
}
