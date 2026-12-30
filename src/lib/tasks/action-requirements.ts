import { materialWriting } from "@/lib/tasks/image-answer";
import type { StepInfo } from "../homework-progress";
import { isType, cleanHomeworkContext, type TaskOptions, type TaskType } from "./catalog";
import { splitTestContent } from "./parse";
import { aiDialogue } from "./homework-shape";

type Task = { id: string; type: string; content: string; options: unknown };
type Source = "task" | "audio" | "video" | "reading" | "unknown";
type Reason = "unknown" | "microphone" | "sound" | "notWritten" | "whole" | "noAction" | "restricted";
type Decision = { allowed: boolean; reason: Reason | null };
type Mode = "noMicrophone" | "quiet" | "written" | "short";
export type ActionRequirements = {
  microphone: boolean | null;
  sound: boolean | null;
  textInput: boolean | null;
  divisible: boolean | null;
  context: Source;
  shortItems: number[];
  shortCount: number;
  modes: Record<Mode, Decision>;
};

type Conditions = {
  /** Only a verified dependency of this task, never an adjacent card. */
  source?: Exclude<Source, "task">;
  checkpoint?: boolean;
  oralExam?: boolean;
  navigation?: boolean;
  previewRecording?: boolean;
};

type Rule = "material" | "select" | "write" | "record" | "speak" | "highlight";
const rules: Partial<Record<TaskType, Rule>> = {
  image: "material", video: "material", audio: "material", text: "highlight",
  wordset: "material", vocab: "material", info: "material", note: "material",
  link: "material", divider: "material",
  gap: "write", drag: "select", dropdown: "select", test: "select", tf: "select",
  pairs: "select", freerank: "select", freecolumns: "write", columns: "select", picture: "select", sentence: "select",
  textorder: "select", letters: "select", essay: "write", open: "write",
  record: "record", speak: "speak", errors: "write", mark: "highlight",
  transform: "write", translate: "write", dictation: "write", crossword: "write",
};

function decision(reason: Reason | null): Decision {
  return { allowed: reason === null, reason };
}

function unavailable(reason: Reason): ActionRequirements {
  const unknown = reason === "unknown" ? null : false;
  return { microphone: unknown, sound: unknown, textInput: unknown, divisible: unknown,
    context: reason === "unknown" ? "unknown" : "task", shortItems: [], shortCount: 0,
    modes: { quiet: decision(reason), noMicrophone: decision(reason), written: decision(reason), short: decision(reason) } };
}

function sourceOf(task: Task, o: TaskOptions, source?: Conditions["source"]): Source {
  const hint = cleanHomeworkContext(o.homeworkContext);
  if (task.type === "video" || source === "video" || hint === "video") return "video";
  if (task.type === "audio" || source === "audio" || hint === "audio" || task.type === "dictation" || o.tags?.skill === "listening") return "audio";
  if (source === "unknown" || hint === "uncertain") return "unknown";
  if (source === "reading" || hint === "reading" || o.tags?.skill === "reading" ||
      (task.type === "test" && splitTestContent(task.content).context)) return "reading";
  return "task";
}

/** Pure projection for an already authorised task and its current P1 step.
 * No payload, answer keys, media URLs or teacher-authored strings leave this boundary. */
export function actionRequirements(task: Task, step: StepInfo, conditions: Conditions = {}): ActionRequirements {
  if (step.id !== task.id || step.type !== task.type || !isType(task.type)) return unavailable("unknown");
  const rule = materialWriting(task) || task.type === "image" && (task.options as TaskOptions | null)?.answer === true ? "write" : rules[task.type];
  if (!rule) return unavailable("unknown");
  const o = (task.options ?? {}) as TaskOptions;
  if (o.teacherOnly || o.hidden || rule === "material" || step.phase === "material" ||
      step.phase === "completed" || step.phase === "blocked" || step.action === "view") return unavailable("noAction");

  const dialogue = aiDialogue(task);
  const voice = rule === "record" || (rule === "speak" && !dialogue);
  const saved = voice && step.action === "submit";
  const confirm = ["check", "submit", "finish"].includes(step.action);
  const context = confirm ? "task" : sourceOf(task, o, conditions.source);
  const uncertain = context === "unknown";
  const drag = task.type === "gap" && o.mode === "drag";
  const oral = conditions.oralExam === true;
  const microphone = !confirm && (voice || oral) ? true : uncertain ? null : false;
  // AiTalk supports typing but automatically speaks every reply.
  const sound = (saved && conditions.previewRecording) || (!confirm && dialogue) ||
    context === "audio" || context === "video" ? true : uncertain ? null : false;
  const textInput = !confirm && !oral && (dialogue || (rule === "write" && !drag));
  const restricted = conditions.checkpoint || conditions.navigation === false || oral || !!o.checkpointAudio;
  const reason = restricted ? "restricted" : uncertain ? "unknown" : microphone ? "microphone" : null;
  const quiet = reason ?? (sound ? "sound" : null);

  // Only destinations implemented by P1 focusStep. Linked sets, common word
  // banks, fixed sequences and open-ended work must stay together.
  const independent = o.homeworkContext === "independent";
  const perLine = ["gap", "dropdown", "test", "tf", "errors", "translate", "transform"].includes(task.type) ||
    (task.type === "open" && independent) || (task.type === "dictation" && independent);
  const divisible = uncertain ? null : !restricted && !o.limitSec && !o.aiMins && !drag &&
    step.action === "fill" && perLine && (context === "task" ||
      (task.type === "dictation" && context === "audio" && !conditions.source));
  const shortItems = divisible ? [...new Set(step.missing.filter(n => Number.isInteger(n) && n > 0 && n <= step.count))] : [];
  return { microphone, sound, textInput, context, divisible, shortItems, shortCount: shortItems.length,
    modes: {
      noMicrophone: decision(reason), quiet: decision(quiet),
      written: decision(quiet ?? (textInput ? null : "notWritten")),
      short: decision(reason ?? (shortItems.length ? null : "whole")),
    } };
}
