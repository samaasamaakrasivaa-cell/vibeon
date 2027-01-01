import { isFreeSort } from "@/lib/tasks/free-columns";
import type { TaskOptions, TaskType } from "@/lib/tasks/catalog";
import { buildCrossword, parse } from "@/lib/tasks/parse";
import { imageAnswerOn, materialAnswerOn } from "@/lib/tasks/image-answer";

export type DifficultyAttempt = {
  lesson: string; sid: string; task: string; template: string; pin: number;
  revision: string | null; generation: number; round: string; reset: string;
};
export type Difficulty = DifficultyAttempt & {
  id: string; at: string; title: string; type: string; index: number;
  itemId: string; option?: number; whole?: boolean; archived?: boolean; topic?: string; topicName?: string; itemTopic?: string;
};
export type DifficultySnapshot = { flags: Difficulty[]; resets: Record<string, string> };
export const attemptKey = (a: DifficultyAttempt) => JSON.stringify([
  a.lesson, a.sid, a.task, a.template, a.pin, a.revision, a.generation, a.round, a.reset,
]);

// The source order is independent of shuffle, display numbering and filtering.
// A repeated, identical prompt is distinguished within its revision.
export function difficultyItems(task: { type: string; content: string; options: unknown }): unknown[] {
  if (isFreeSort(task.type)) return [task.content];
  const p = parse(task.type as TaskType, task.content);
  if (imageAnswerOn(task)) return (task.options as TaskOptions).images ?? [];
  if (task.type === "text" && (task.options as TaskOptions)?.markable) return [task.content];
  if (task.type === "essay" || task.type === "record" || (materialAnswerOn(task) && task.type !== "speak" && task.type !== "mark")) return [task.content];
  switch (p.kind) {
    case "gaps": return task.type === "errors" ? p.lines :
      p.lines.flatMap(line => line.flatMap((s, i) => s.t === "gap" ? [[line, i]] : []));
    case "test": return p.qs;
    case "tf": case "pairsArrow": case "sentences": return p.items;
    case "pairs": return p.pairs;
    case "columns": return p.cols.flatMap(c => c.words.map(w => [c.name, w]));
    case "words": return task.type === "crossword" && p.items.length
      ? buildCrossword(p.items).words.map(w => [w.word, w.clue]) : p.items;
    case "lines": return ["speak", "dictation", "textorder", "open"].includes(task.type) ? p.items : [];
    case "mark": return p.lines;
    default: return [];
  }
}

// Preserve row identities for old observations. A new whole-task flag has no row topic.
export const hasFeedbackMenu = (type: string) =>
  ["gap", "drag", "dropdown", "errors", "transform", "translate", "test"].includes(type);

export function wholeDifficulty(task: { type: string; content: string; options: unknown }) {
  return !hasFeedbackMenu(task.type) && difficultyItems(task).length > 0;
}
