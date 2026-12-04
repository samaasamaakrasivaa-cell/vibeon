import { TYPES, type TaskOptions, type TaskType } from "./catalog";
import { MAX_TASKS, parseImport } from "./import-json";
import { norm, parse } from "./parse";

export const EXERCISE_TEXT_LIMIT = 24_000;
export const EXERCISE_PREVIEW_LIMIT = 96_000;
export const EXERCISE_UNREADABLE = "[?]";
export const EXERCISE_FILE_LIMIT = 30 * 1024 * 1024;

export const EXERCISE_TYPES = [
  "test", "gap", "dropdown", "tf", "pairs", "columns", "sentence", "textorder", "letters",
  "essay", "open", "speak", "errors", "mark", "transform", "translate", "crossword", "text",
] as const satisfies readonly TaskType[];

export type ExerciseDraft = {
  type: TaskType;
  title: string;
  content: string;
  answers: "source" | "suggested" | "review" | "none";
};

export type AttachedExercise = ExerciseDraft & { options?: TaskOptions };

// A leading star from an exported test is an answer marker only on a plain option line.
const prefixKey = /^([ \t]*(?:(?:\d+[.)]|[a-zа-я]\))[ \t]+)?)\*[ \t]*([^*\s][^*✓\r\n]*?)[ \t]*$/iu;
const suffixKey = /[*✓]\s*$/u;
const leadingMarker = /^[ \t]*(?:(?:\d+[.)]|[a-zа-я][.):])[ \t]*)?\*(?!\*)/iu;
const emphasis = /\*\*[^*\n]+\*\*|(?<!\*)\*(?![\s*])[^*\n]+?(?<!\s)\*(?![\p{L}\p{N}])/gu;

function normalizeJsonTest(content: string) {
  return content.trim().replace(/\r\n?/g, "\n").split(/(\n[ \t]*\n(?:[ \t]*\n)*)/u).map((block, index) => {
    if (index % 2 !== 0) return block;
    const [question, ...options] = block.split("\n");
    const prefixes = options.filter((option) => prefixKey.test(option)).length;
    if (prefixes !== 1 || options.some((option) => suffixKey.test(option))) return block;
    return [question, ...options.map((option) => option.replace(prefixKey, "$1$2*"))].join("\n");
  }).join("");
}

export function testQuestionsNeedingKeys(content: string) {
  return content.trim().split(/\n\s*\n/u).flatMap((block, i) => {
    const options = block.split("\n").slice(1);
    const marked = options.filter((option) => suffixKey.test(option));
    const conflicting = options.some((option) => {
      const bare = option.replace(emphasis, " ");
      return leadingMarker.test(bare.replace(suffixKey, "")) || (suffixKey.test(option) && !suffixKey.test(bare));
    });
    return marked.length && !conflicting ? [] : [i + 1];
  });
}

function hasReadyContent(type: TaskType, content: string) {
  if (!content.trim() || !exerciseKeyIsValid(type, content)) return false;
  if (["image", "audio", "video", "link", "picture"].includes(type)) return false;
  const parsed = parse(type, content);
  const lineCount = content.split("\n").filter((line) => line.trim()).length;
  if (parsed.kind === "pairs") return parsed.pairs.length === lineCount && parsed.pairs.every(([left, right]) => left && right);
  if (parsed.kind === "columns") return parsed.cols.length === lineCount && parsed.cols.every(({ name }) => name);
  if (parsed.kind === "words") return parsed.items.length === lineCount && parsed.items.every(({ word, hint }) => word && (type !== "crossword" || hint));
  if (parsed.kind === "sentences") return parsed.items.length > 0 && parsed.items.every((words) => words.length >= 2);
  if (parsed.kind === "lines") return parsed.items.length >= (type === "textorder" ? 2 : 1);
  return true;
}

export function parseAttachedJson(raw: string) {
  const plan = parseImport(raw);
  if (!plan) return null;
  const tasks = plan.units.flatMap((unit) => unit.lessons.flatMap((lesson) => lesson.tasks));
  if (tasks.length > MAX_TASKS) return null;
  const drafts = tasks.map((task): AttachedExercise => {
    const { type, title, teacherOnly, options } = task;
    const content = type === "test" ? normalizeJsonTest(task.content) : task.content;
    const ready = hasReadyContent(type, content);
    return {
      type, title, content, options: { ...options, ...(teacherOnly ? { teacherOnly: true } : {}) },
      answers: !ready ? "review" : TYPES[type].checkable ? "source" : "none",
    };
  });
  const draft = drafts.length === 1 && !plan.issues?.length && drafts[0].answers !== "review"
    && drafts[0].content.length <= EXERCISE_TEXT_LIMIT ? drafts[0] : null;
  return { drafts, draft, skipped: plan.issues?.length ?? 0 };
}

export function exerciseKeyIsValid(type: TaskType, content: string) {
  if (content.includes(EXERCISE_UNREADABLE)) return false;
  if (!TYPES[type].checkable) return true;
  if (!content.trim()) return false;
  const parsed = parse(type, content);
  if (parsed.kind === "test") {
    return !testQuestionsNeedingKeys(content).length && parsed.qs.every(({ q, options }) => q && options.length >= 2
      && options.every(Boolean) && new Set(options.map(norm)).size === options.length);
  }
  if (parsed.kind === "gaps") {
    const gaps = parsed.lines.flat().filter((segment) => segment.t === "gap");
    return gaps.length > 0 && gaps.every((gap) => gap.answers.length > 0 && gap.answers.every((answer) => norm(answer))
      && (type === "gap" || type === "drag" || (gap.options && new Set(gap.options.map(norm)).size >= 2)))
      && (type !== "dropdown" || (gaps.every((gap) => gap.answers.length === 1) &&
        [...content.matchAll(/\[([^\]]+)\]/g)].every((match) => /[*✓]\s*(?:[|/]|$)/.test(match[1]))));
  }
  if (parsed.kind === "tf") return content.trim().split(/\n/).filter((line) => line.trim())
    .every((line) => /\s[-–—]\s*(?:T|F|NS|NG|True|False|Not stated|Not given)\s*$/i.test(line));
  if (parsed.kind === "pairsArrow") return parsed.items.length > 0 && parsed.items.every(({ q, answers }) => q && answers.some(norm));
  if (parsed.kind === "pairs") return parsed.pairs.length > 0;
  if (parsed.kind === "columns") return parsed.cols.length > 1;
  if (parsed.kind === "mark") return parsed.targets > 0;
  return true;
}

function exerciseCanBeReviewed(type: TaskType, content: string) {
  if (!TYPES[type].checkable) return content.includes(EXERCISE_UNREADABLE);
  const parsed = parse(type, content);
  if (parsed.kind === "test") return parsed.qs.length > 0 && parsed.qs.every(({ q, options }) =>
    q && options.length >= 2 && options.every(Boolean) && new Set(options.map(norm)).size === options.length);
  if (parsed.kind === "gaps") return parsed.lines.length > 0;
  if (parsed.kind === "tf") return content.trim().length > 0;
  return false;
}

export function parseExerciseDrafts(raw: unknown, allowReview = false): ExerciseDraft[] {
  if (!raw || typeof raw !== "object" || !("exercises" in raw) || !Array.isArray(raw.exercises) || raw.exercises.length > 12) return [];
  return raw.exercises.flatMap((record): ExerciseDraft[] => {
    if (!record || !EXERCISE_TYPES.includes(record.type) || typeof record.title !== "string" ||
      typeof record.content !== "string" || record.title.length > 300 || record.content.length > EXERCISE_TEXT_LIMIT) return [];
    const type = record.type as TaskType;
    const title = record.title.trim(), content = record.content.trim();
    if (!title || !content) return [];
    const valid = exerciseKeyIsValid(type, content);
    if (!valid && (!allowReview || !exerciseCanBeReviewed(type, content))) return [];
    const answers = !valid || record.answers === "review" ? "review" : !TYPES[type].checkable ? "none"
      : record.answers === "source" ? "source" : "suggested";
    return [{ type, title, content, answers }];
  });
}

/** Independently verify numbered choice keys when the OCR preserves the question and lettered options. */
export function applyExerciseSourceKey(drafts: ExerciseDraft[], source: string): ExerciseDraft[] {
  const keys = [...source.matchAll(/^(?:answer\s+key|ключ|ответы)\s*[:.]\s*([^\n]*(?:\n[ \t]*\d+[.)]?\s*[a-h][,;. \t]*)*)/gim)];
  const tests = drafts.filter(({ type }) => type === "test");
  const key = new Map<number, string>();
  if (keys.length === 1) {
    const pairs = [...keys[0][1].matchAll(/(\d{1,3})\s*[.):–—-]?\s*([a-h])\b/gi)];
    const remainder = keys[0][1].replace(/\d{1,3}\s*[.):–—-]?\s*[a-h]\b/gi, "");
    if (/^[\s,;.]*$/.test(remainder) && new Set(pairs.map(([, number]) => Number(number))).size === pairs.length) {
      for (const [, number, letter] of pairs) key.set(Number(number), letter.toLowerCase());
    }
  }
  const items = [...source.matchAll(/^\s*(\d{1,3})[.)]\s*([^\n]+)\n((?:\s*[a-h][.)]\s*[^\n]+\n?)+)/gim)];
  const keyed = tests.length === 1 ? items.flatMap(([, number, question, rawOptions]) => {
    const options = [...rawOptions.matchAll(/^\s*([a-h])[.)]\s*([^\n]+)$/gim)];
    const correct = options.find(([, label]) => label.toLowerCase() === key.get(Number(number)));
    return correct ? [{ question: norm(question), options: options.map(([, , text]) => norm(text)).sort(), answer: norm(correct[2]) }] : [];
  }) : [];
  return drafts.map((draft) => {
    if (draft.type !== "test" || !keyed.length) {
      return draft.answers === "source" ? { ...draft, answers: "review" } : draft;
    }
    const test = parse("test", draft.content);
    if (test.kind !== "test") return draft;
    let verified = 0;
    const blocks = draft.content.split(/\n\s*\n/);
    const content = test.qs.map(({ q, options }, index) => {
      const normalizedOptions = options.map(norm).sort();
      const matches = keyed.filter((item) => item.question === norm(q) && item.options.length === normalizedOptions.length
        && item.options.every((option, pos) => option === normalizedOptions[pos]));
      const answerIndex = matches.length === 1 ? options.findIndex((option) => norm(option) === matches[0].answer) : -1;
      if (answerIndex < 0) return blocks[index];
      verified++;
      return [q, ...options.map((option, pos) => pos === answerIndex ? option + "*" : option)].join("\n");
    }).join("\n\n");
    const answers = verified === test.qs.length ? "source" : draft.answers === "source" ? "review" : draft.answers;
    return { ...draft, content, answers };
  });
}
