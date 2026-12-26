import { supportsMaterialAnswer } from "@/lib/tasks/image-answer";
import { actionRequirements, type ActionRequirements } from "./tasks/action-requirements";
import { homeworkTaskDone, isHomeworkDraft } from "./homework-review";
import { priorities, type Priority } from "./homework-priority";
import { buttonHomework, checkedHomework } from "./homework-self-check";
import { aiDialogue, hasTurn, homeworkDefect, requiredHighlight } from "./tasks/homework-shape";
import { progressOf } from "./tasks/progress";
import type { TaskOptions, TaskType } from "./tasks/catalog";

type Task = { id: string; type: string; content: string; options: unknown };
export type Phase = "material" | "blocked" | "revision" | "ready" | "readyToCheck" | "incomplete" | "unstarted" | "completed";
export type StepInfo = {
  requirements?: ActionRequirements;
  locked?: boolean;
  id: string; type: string; phase: Phase; filled: number; count: number; missing: number[];
  line: number; action: "check" | "fill" | "submit" | "record" | "talk" | "finish" | "revise" | "highlight" | "view";
  priority?: Priority; version?:number; skipped?:number; priorityAt?:number; priorityDue?:number|null;
  generation: number; planVersion?: number; help: boolean; batch?: string; issued?: number;
};

export function describeHomework(task: Task, payload: unknown, confirmed = false, returned = false): StepInfo {
  const step = homeworkStep(task, payload, confirmed, returned);
  return { ...step, requirements: actionRequirements(task, step) };
}

function homeworkStep(task: Task, payload: unknown, confirmed: boolean, returned: boolean): StepInfo {
  const a = (payload ?? {}) as Record<string, unknown>;
  const info: StepInfo = { id: task.id, type: task.type, phase: "material", count: 0, filled: 0, missing: [],
    line: homeworkDefect(task), action: "view", generation: 0, help: false };
  if (info.line) return { ...info, phase: "blocked" };
  const done = homeworkTaskDone(task, payload, confirmed);
  if (done === null) return info;
  const dialogue = aiDialogue(task);
  const participated = dialogue && hasTurn(a.talk);
  const steps = progressOf({ ...task, type: task.type as TaskType, options: (task.options ?? {}) as TaskOptions }, a) ?? [];
  info.count = steps.length;
  info.missing = steps.flatMap((step, i) => step === "todo" && !participated ? [i + 1] : []);
  info.filled = steps.length - info.missing.length;
  if (returned) return { ...info, phase: "revision", action: "revise" };
  if (done) return { ...info, phase: "completed", skipped: checkedHomework(task,a) ? info.missing.length : 0 };
  if (dialogue) return { ...info, phase: participated ? "ready" : "unstarted", action: participated ? "finish" : "talk" };
  if (isHomeworkDraft(a) && homeworkTaskDone(task, { ...a, hwDraft: false })) return { ...info, phase: "ready", action: "submit" };
  const action = requiredHighlight(task) && info.missing.includes(1) ? "highlight" : ["record", "speak"].includes(task.type) ? "record" :
    !info.missing.length && buttonHomework(task) ? "check" : "fill";
  if (action === "check") return { ...info, phase: "readyToCheck", action };
  return { ...info, phase: info.filled || Object.values((a.found ?? {}) as object).some(Boolean) ? "incomplete" : "unstarted", action };
}

export function remainingStep(s: StepInfo) {
  return ["revision", "ready", "readyToCheck", "incomplete", "unstarted"].includes(s.phase);
}
export function orderedActions(items: StepInfo[]) {
  const priority: Phase[] = ["revision", "ready", "readyToCheck", "incomplete", "unstarted"];
  return items.filter(remainingStep).sort((a,b) => priorities.indexOf(a.priority ?? "essential") - priorities.indexOf(b.priority ?? "essential") || priority.indexOf(a.phase) - priority.indexOf(b.phase) ||
    (b.issued ?? 0) - (a.issued ?? 0));
}
export function homeworkUrl(lesson: string, step?: StepInfo) {
  const base = "/class/" + encodeURIComponent(lesson) + "?tab=homework&err=0";
  if (!step) return base;
  const params = new URLSearchParams({ generation: String(step.generation) });
  if (step.batch) params.set("batch", step.batch);
  if (step.planVersion !== undefined) params.set("planVersion", String(step.planVersion));
  if (step.missing.length && step.action === "fill") params.set("item", String(step.missing[0]));
  return base + "&" + params + "#task-" + encodeURIComponent(step.id);
}
export function describeAction(s: StepInfo, en: boolean): [string, string] {
  const phrase = ["translate", "transform", "dictation"].includes(s.type);
  switch (s.action) {
    case "check": return en ? ["Your answers are ready. Select Check.", "Check answers"] : ["Ответы заполнены. Нажми «Проверить».", "К проверке"];
    case "highlight": return en ? ["Highlight at least one word", "Highlight"] : ["Выдели хотя бы одно слово", "К тексту"];
    case "record": return en ? ["Record a voice answer", "Record"] : ["Осталось записать ответ", "К записи"];
    case "finish": return en ? ["Confirm the end of your conversation", "View conversation"] : ["Подтверди завершение разговора", "К диалогу"];
    case "talk": return en ? ["Have a conversation with AI", "Open conversation"] : ["Поговори с ИИ", "К диалогу"];
    case "submit": return ["speak", "record"].includes(s.type) ?
      en ? ["Recording saved. Listen and submit.", "Listen"] : ["Запись сохранена. Отправить её?", "Прослушать"] :
      en ? ["Draft saved. Submit it for review.", "View draft"] : ["Черновик сохранён. Осталось отправить.", "К черновику"];
    case "revise": return en ? ["Your teacher requested a revision", "Revise"] : ["Преподаватель вернул упражнение на доработку", "Исправить"];
    case "fill": {
      if (supportsMaterialAnswer(s.type) || s.type === "essay" || s.type === "image") return en ? ["Write your answer", "Open answer"] : ["Осталось написать ответ", "К ответу"];
      if (!s.filled && s.phase === "unstarted") return en ? ["Exercise not started", "Start"] : ["Упражнение не начато", "Начать"];
      const list = s.missing.slice(0,4).join(", ") + (s.missing.length > 4 ? " +" + (s.missing.length - 4) : "");
      return en ? [s.filled + " of " + s.count + " complete · Missing " + list, "Go to #" + s.missing[0]] :
        ["Заполнено " + s.filled + " из " + s.count + " · Пропущено № " + list, (phrase ? "К строке № " : "К пункту № ") + s.missing[0]];
    }
    default: return en ? ["", "View"] : ["", "Посмотреть"];
  }
}
