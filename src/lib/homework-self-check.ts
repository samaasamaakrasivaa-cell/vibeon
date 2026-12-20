import { TYPES, type TaskOptions, type TaskType } from "./tasks/catalog";
import { buildCrossword, parse } from "./tasks/parse";
import { progressOf } from "./tasks/progress";

type Task = { type: string; content: string; options?: unknown };
type Payload = { checked?: unknown; hwDraft?: unknown; val?: Record<string, unknown> };

export function buttonHomework(task: Task) {
  return !!TYPES[task.type as TaskType]?.checkable && (task.options as TaskOptions | null)?.checkMode !== "instant";
}

export function checkedHomework(task: Task, payload: unknown) {
  const answer = payload as Payload | null;
  return buttonHomework(task) && answer?.checked === true && answer.hwDraft !== true;
}

// Free responses have no key. A blank there still needs input, even after Check.
// A fully keyed exercise with skips is finished, not a request for manual grading.
export function arrowCheck(task: Task, payload: unknown, items: { answers: string[] }[]) {
  if (!buttonHomework(task) || !items.some(item => item.answers.length)) return null;
  if (!checkedHomework(task, payload)) return "draft";
  const values = (payload as Payload).val;
  const missing = items.filter((_, i) => {
    const value = values?.[i];
    return typeof value !== "string" || !value.trim();
  });
  if (missing.length) return items.every(item => item.answers.length) ? "skipped" : "draft";
  return "checked";
}

// Same order as progressOf. These are display hints, never values in Answer.payload.
export function homeworkHints(task: Task & { id: string }, answer: Record<string, unknown> | undefined) {
  const options = (task.options ?? {}) as TaskOptions;
  if (options.noreveal || !checkedHomework(task, answer)) return [];
  const type = task.type as TaskType;
  const steps = progressOf({ ...task, type, options }, answer);
  if (!steps?.some(s => s === "bad" || s === "todo")) return [];
  const p = parse(type, task.content);
  const keys = () => {
    switch (p.kind) {
      case "gaps": return type === "errors"
        ? p.lines.map(line => line.find(s => s.t === "gap")?.answers.join(" / "))
        : p.lines.flatMap(line => line.flatMap(s => s.t === "gap" ? [s.answers.join(" / ")] : []));
      case "test": return p.qs.map(q => q.correct.map(i => q.options[i]).join(", "));
      case "tf": return p.items.map(item => ({ T: "True", F: "False", NS: "Not stated" })[item.a]);
      case "pairs": return p.pairs.map(pair => pair.join(" → "));
      case "columns": return p.cols.flatMap(col => col.words.map(word => word + " → " + col.name));
      case "words": return type === "crossword" ? buildCrossword(p.items).words.map(w => w.n + ". " + w.word)
        : p.items.map(item => item.word);
      case "sentences": return p.items.map(tokens => tokens.join(" "));
      case "lines": return p.items.map((text, i) => ({ text, i })).filter(({ i }) =>
        type !== "textorder" || !options.fixed?.includes(i)).map(({ text, i }) => type === "textorder" ? (i + 1) + ". " + text : text);
      case "pairsArrow": return p.items.map(item => item.answers.join(" / "));
      default: return [];
    }
  };
  return keys().flatMap((text, i) => text && (steps[i] === "bad" || steps[i] === "todo")
    ? [{ index: i, skipped: steps[i] === "todo", text }] : []);
}
