import { canPlanStep } from "./homework-target";
import { describeAction, orderedActions, remainingStep, type StepInfo } from "../homework-progress";
import { required } from "../homework-priority";
import { actionRequirements } from "../tasks/action-requirements";

export const times = [5, 10, 15, 0] as const;
export const modes = ["any", "noMic", "silent", "written"] as const;
export type Conditions = { minutes: typeof times[number]; mode: typeof modes[number] };
type Source = Parameters<typeof actionRequirements>[0] & { hidden?: boolean };
export type FragmentRules = Record<string, Record<Conditions["mode"], boolean>>;

// Only pass capabilities to the client. Never infer dependencies from neighbours.
// No requirements means the ordinary P1 path remains available without suggestions.
export function fragmentRules(steps: StepInfo[], tasks: Source[]): FragmentRules {
  const sources = new Map(tasks.map(t => [t.id, t]));
  const rules: FragmentRules = {};
  for (const step of steps) {
    const task = sources.get(step.id);
    const req = step.requirements;
    if (!task || task.type !== step.type || task.hidden || !remainingStep(step) ||
        !canPlanStep(step, task.options) || !req || req.context === "unknown" ||
        ["unknown", "restricted", "noAction"].includes(req.modes.short.reason ?? "")) continue;
    // The P1 button explicitly offers playback, which needs sound even though
    // opening an already saved draft for submission would not.
    const preview = step.action === "submit" && ["record", "speak"].includes(step.type);
    const decisions = preview ? actionRequirements(task, step, { previewRecording: true }).modes : req.modes;
    rules[step.id] = {
      any: true,
      noMic: decisions.noMicrophone.allowed,
      silent: decisions.quiet.allowed,
      written: decisions.written.allowed,
    };
  }
  return rules;
}

export function fragments(steps: StepInfo[], rules: FragmentRules, { minutes, mode }: Conditions) {
  const actions = orderedActions(steps);
  const available = actions.filter(s => rules[s.id]?.any);
  const compatible = available.filter(s => rules[s.id][mode]);
  const matches = compatible.flatMap(step => {
    const req = step.requirements;
    if (!req || minutes && !req.modes.short.allowed) return [];
    const items = minutes ? req.shortItems.slice(0, minutes / 5 * 2) : [];
    return [{ step, items }];
  });
  // A ready submission or check is a continuation, never an estimated fragment.
  // Keep the P1 order, including essential work before optional practice.
  const next = compatible.find(s => s === matches[0]?.step || s.phase === "ready" || s.phase === "readyToCheck");
  const suggestion = next && { step: next, items: next === matches[0]?.step ? matches[0].items : [] };
  const later = !suggestion ? available[0] : !required(suggestion.step) ? available.find(required) : undefined;
  return { matches, suggestion, later, required: actions.filter(required) };
}

export function fragmentText(step: StepInfo, items: number[], en: boolean): [string, string] {
  const n = items.length;
  if (!n) {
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
