import { canPlanStep } from "./homework-target";
import { describeAction, orderedActions, remainingStep, type StepInfo } from "../homework-progress";
import { isType, type TaskOptions } from "../tasks/catalog";
import { parse } from "../tasks/parse";

export const times = [5, 10, 15, 0] as const;
export const modes = ["any", "noMic", "silent", "written"] as const;
export type Conditions = { minutes: typeof times[number]; mode: typeof modes[number] };
type Source = { id: string; type: string; content?: string; options: unknown; hidden?: boolean };
type Rule = { requirement: "unknown" | "record" | "listen" | "read" | "write"; independent: boolean };
export type FragmentRules = Record<string, Rule>;

function independent(task: Source) {
  // A gap is a point, not necessarily a sentence. Never cut a continuous passage.
  if (["transform", "translate", "errors"].includes(task.type)) return true;
  if (!task.content) return false;
  if (task.type === "test") {
    const p = parse("test", task.content);
    return p.kind === "test" && !p.context;
  }
  if (task.type === "gap" || task.type === "dropdown") {
    const p = parse(task.type, task.content);
    return p.kind === "gaps" && p.lines.every(line => line.filter(seg => seg.t === "gap").length === 1);
  }
  return false;
}

// Only project capabilities, never task options, answer keys, media URLs or user text.
// P1 supplies the authorised steps in assignment order. A preceding resource may be
// required for the entire section: without a narrower dependency, stay conservative.
export function fragmentRules(steps: StepInfo[], tasks: Source[]): FragmentRules {
  const sources = new Map(tasks.map(t => [t.id, t]));
  const context = new Map<string | undefined, "unknown" | "listen" | "image" | "text">();
  const rules: FragmentRules = {};
  for (const step of steps) {
    const { id, type, batch } = step;
    const task = sources.get(id);
    const o = task?.options as TaskOptions | null;
    if (!task || task.type !== type || !isType(type) || task.hidden || o?.hidden || o?.teacherOnly) continue;
    if (type === "divider") { context.delete(batch); continue; }
    const prior = context.get(batch);
    if (step.phase === "material") {
      if (type === "link") { context.set(batch, "unknown"); continue; }
      if (!["audio", "video", "image", "text", "mark", "vocab", "wordset"].includes(type)) continue;
      const media = type === "audio" || type === "video";
      rules[id] = { requirement: media ? "listen" : "read", independent: false };
      if (prior !== "unknown" && prior !== "listen") {
        if (media) context.set(batch, "listen");
        else if (type === "image") context.set(batch, "image");
        else if (type === "text" && !prior) context.set(batch, "text");
      }
      continue;
    }
    if (!remainingStep(step) || !canPlanStep(step, o)) continue;
    const voice = type === "record" || type === "speak";
    const listen = type === "dictation" || o?.tags?.skill === "listening";
    const written = type === "gap" && o?.mode !== "drag" ||
      ["open", "essay", "transform", "translate", "errors"].includes(type);
    const requirement = voice ? (step.action === "submit" ? "listen" : "record") :
      prior === "unknown" || o?.url || o?.src || o?.tags?.skill === "speaking" ? "unknown" :
      listen || prior === "listen" ? "listen" :
      written && prior !== "image" && !o?.pics?.length && !o?.images?.length ? "write" : "read";
    rules[id] = {
      requirement,
      independent: !prior && !listen && requirement !== "unknown" && o?.tags?.skill !== "reading" &&
        step.action === "fill" && independent(task),
    };
  }
  return rules;
}

function compatible(rule: Rule, mode: Conditions["mode"]) {
  if (mode === "any") return true;
  if (rule.requirement === "record" || rule.requirement === "unknown") return false;
  if (mode === "noMic") return true;
  if (mode === "silent") return rule.requirement !== "listen";
  return rule.requirement === "write";
}

export function fragments(steps: StepInfo[], rules: FragmentRules, { minutes, mode }: Conditions) {
  const required = orderedActions(steps);
  const optional = steps.filter(s => s.phase === "material");
  const matches = [...required, ...optional].flatMap(step => {
    const rule = rules[step.id];
    if (!rule || !compatible(rule, mode)) return [];
    const items = minutes && rule.independent ? step.missing.slice(0, minutes / 5 * 2) : [];
    return [{ step, items }];
  });
  return { matches, required };
}

export function fragmentText(step: StepInfo, items: number[], en: boolean): [string, string] {
  const n = items.length;
  if (!n) {
    if (step.phase === "material") return en ? ["Review the material", "Open"] : ["Повтори материал", "Открыть"];
    if (step.action === "fill" && step.phase === "unstarted" && step.type !== "essay")
      return en ? ["Start the exercise", "Start"] : ["Можно начать упражнение", "Начать"];
    return describeAction(step, en);
  }
  const phrases = step.type === "transform" || step.type === "translate";
  const all = step.missing.length === n;
  const title = en ? (all ? `${n} left` : `Start with ${n} items`) :
    phrases && n === 2 ? (all ? "Остались две фразы" : "Можно начать с двух строк") :
    n === 1 ? (all ? "Остался один пункт" : "Ещё один пункт в этой части") : (all ? "Осталось" : "Для начала") + " " + n + " " + (n < 5 ? "пункта" : "пунктов");
  return [title, (en ? "Open #" : "Открыть № ") + items[0]];
}
