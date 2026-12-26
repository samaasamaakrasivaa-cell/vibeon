import { TYPES, type TaskOptions, type TaskType } from "./catalog";
import { parse } from "./parse";

type Shape = { type: string; content: string; options?: unknown };
export function requiredHighlight(task: Shape) {
  const o = task.options as TaskOptions | null;
  return task.type === "mark" ? o?.markRequired !== false :
    task.type === "text" && !!o?.markable && o.markRequired === true;
}

// Older lessons used true. Current lesson cards store the selected colour plus one.
export function hasHighlight(selection: unknown) {
  return !!selection && typeof selection === "object" &&
    Object.values(selection).some(value => value === true || (Number.isInteger(value) && value > 0));
}

export function aiDialogue(task: Pick<Shape, "type" | "options">) {
  return task.type === "speak" && !!(task.options as TaskOptions | null)?.aiTalk;
}

export const homeworkPolicy = { days: 28, turns: 1, interval: 86400000, pauseAfter: 2, observation: 48 * 3600000 };
export function hasTurn(talk: unknown) {
  return Array.isArray(talk) && talk.filter(turn => turn?.role === "user" &&
    typeof turn.text === "string" && turn.text.trim()).length >= homeworkPolicy.turns;
}

export function invalidErrorLine(content: string) {
  const p = parse("errors", content);
  if (p.kind !== "gaps" || !p.lines.length) return 1;
  const i = p.lines.findIndex(line => {
    const gaps = line.filter(s => s.t === "gap");
    const gap = gaps[0];
    return gaps.length !== 1 || !gap.answers.some(a => a.trim()) ||
      !gap.options?.some(o => o.trim() && !gap.answers.includes(o));
  });
  return i < 0 ? 0 : i + 1;
}

export function homeworkDefect(task: Shape) {
  if (!Object.hasOwn(TYPES, task.type)) return 1;
  if (task.type === "errors") return invalidErrorLine(task.content);
  if (requiredHighlight(task)) {
    const p = parse("mark", task.content);
    if (p.kind !== "mark" || !p.lines.some(line => line.some(s => s.t === "w" && /[\p{L}\p{N}]/u.test(s.v)))) return 1;
  }
  if (TYPES[task.type as TaskType]?.checkable || task.type === "open") {
    const p = parse(task.type as TaskType, task.content);
    if (p.kind === "gaps") return p.lines.some(l => l.some(g => g.t === "gap")) ? 0 : 1;
    if ("items" in p && !p.items.length || "qs" in p && !p.qs.length ||
        "pairs" in p && !p.pairs.length || "cols" in p && !p.cols.some(c => c.words.length)) return 1;
  }
  return 0;
}
