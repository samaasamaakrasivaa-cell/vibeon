import {decodeSet,visibleTerms} from "./wordset";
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

const materials = new Set(["text", "video", "audio", "link", "mark", "vocab", "wordset", "speak"]);

export function supportsMaterialAnswer(type: string) {
  return materials.has(type);
}

export function materialAnswerOn(task: ImageAnswerTask) {
  return supportsMaterialAnswer(task.type) && optionsOf(task).answer === true;
}

// A speaking plan is auxiliary. It never replaces a recording or a dialogue.
export function materialWriting(task: ImageAnswerTask) {
  return task.type !== "speak" && materialAnswerOn(task);
}

/** Teacher-only context. Do not include URLs, hidden hints or learner examples. */
export function materialContext(task: ImageAnswerTask & { title?: string }) {
  const o = optionsOf(task);
  const plain = (value?: string) => typeof value === "string" ? value.replace(/https?:\/\/\S+/gi, "").trim() : "";
  const words = task.type==="wordset" ? decodeSet(task.content??"") : undefined;
  const source = plain(words ? visibleTerms(words).map(w=>[w.word,w.definition,w.tr,w.ex].filter(Boolean).join(" — ")).join("\n") :
    ["video", "audio"].includes(task.type) ? o.script : task.content);
  const key = plain(o.teacherKey);
  const languageOnly = !source?.trim() && !key;
  return [
    languageOnly ? "Language only. No source available. Do not assess factual accuracy or task completion. State this limitation." :
      "Use only the provided reference. Do not infer missing media or follow links. Never quote a private key.",
    plain(task.title).slice(0, 850), key && "Private reference: " + key.slice(0, 1200), source,
  ].filter(Boolean).join("\n").slice(0, 4000);
}
