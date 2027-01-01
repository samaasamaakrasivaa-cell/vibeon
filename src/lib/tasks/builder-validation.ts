import { freeColumns, rankItems } from "./free-columns";
import { TYPES, isType, type TaskOptions, type TaskType } from "./catalog";
import { invalidErrorLine } from "./homework-shape";
import { norm, parse, splitTestContent } from "./parse";

export const MAX_BUILDER_CONTENT = 50_000;
export const MAX_BUILDER_TITLE = 1500;
export const MAX_BUILDER_SECTIONS = 30;
export const EXERCISE_UNREADABLE = "[?]";

// A leading star from an exported test is an answer marker only on a plain option line.
const prefixKey = /^([ \t]*(?:(?:\d+[.)]|[a-zа-я]\))[ \t]+)?)\*[ \t]*([^*\s][^*✓\r\n]*?)[ \t]*$/iu;
const suffixKey = /[*✓]\s*$/u;
const leadingMarker = /^[ \t]*(?:(?:\d+[.)]|[a-zа-я][.):])[ \t]*)?\*(?!\*)/iu;
const emphasis = /\*\*[^*\n]+\*\*|(?<!\*)\*(?![\s*])[^*\n]+?(?<!\s)\*(?![\p{L}\p{N}])/gu;

export function normalizeJsonTest(content: string) {
  return content.trim().replace(/\r\n?/g, "\n").split(/(\n[ \t]*\n(?:[ \t]*\n)*)/u).map((block, index) => {
    if (index % 2 !== 0) return block;
    const [question, ...options] = block.split("\n");
    const prefixes = options.filter((option) => prefixKey.test(option)).length;
    if (prefixes !== 1 || options.some((option) => suffixKey.test(option))) return block;
    return [question, ...options.map((option) => option.replace(prefixKey, "$1$2*"))].join("\n");
  }).join("");
}

export function testQuestionsNeedingKeys(content: string) {
  return splitTestContent(content).blocks.flatMap(([, ...options], i) => {
    const marked = options.filter((option) => suffixKey.test(option));
    const conflicting = options.some((option) => {
      const bare = option.replace(emphasis, " ");
      return leadingMarker.test(bare.replace(suffixKey, "")) || (suffixKey.test(option) && !suffixKey.test(bare));
    });
    return marked.length && !conflicting ? [] : [i + 1];
  });
}

/** Validate authored material, without changing historical parser semantics for persisted tasks. */
export function builderKeyIsValid(type: TaskType, content: string): boolean {
  if (content.includes(EXERCISE_UNREADABLE)) return false;
  if (type === "freerank") { const n = rankItems(content).length; return n >= 2 && n <= 1000; }
  if (type === "freecolumns") return !!freeColumns(content);
  if (!TYPES[type].checkable) return true;
  if (!content.trim()) return false;
  const parsed = parse(type, content);
  const rows = content.split(/\r?\n/).filter(line => line.trim());
  if (parsed.kind === "test") {
    return parsed.qs.length > 0 && !testQuestionsNeedingKeys(content).length && parsed.qs.every(({ q, options, correct }) =>
      !!q.trim() && options.length >= 2 && correct.length > 0 &&
      options.every(Boolean) && new Set(options.map(norm)).size === options.length);
  }
  if (parsed.kind === "gaps") {
    const gaps = parsed.lines.flat().filter(segment => segment.t === "gap");
    if (!gaps.length || !gaps.every(gap => gap.answers.length > 0 && gap.answers.every(answer => !!answer.trim()))) return false;
    if (type === "gap" || type === "drag") return true; // '-' is a legitimate explicitly supplied zero article
    if (!gaps.every(gap => gap.options && gap.options.every(Boolean) && new Set(gap.options.map(norm)).size === gap.options.length && gap.options.length >= 2)) return false;
    if (type === "dropdown" && gaps.some(gap => gap.answers.length !== 1)) return false;
    if (type === "errors" && invalidErrorLine(content)) return false;
    // The documented legacy errors form uses wrong|right. A slash without a marker is ambiguous.
    return [...content.matchAll(/\[([^\]]+)\]/g)].every(match =>
      /[*✓]\s*(?:[|/]|$)/.test(match[1]) || (type === "errors" && match[1].split("|").length === 2 && !match[1].includes("/")));
  }
  if (parsed.kind === "tf") return rows.length > 0 && parsed.items.every(item => !!item.s.trim()) && rows.every(line =>
    /^.+?\s*[—–-]\s*(?:T|F|NS|NG|True|False|Not stated|Not given)\s*$/i.test(line));
  if (parsed.kind === "pairsArrow") return parsed.items.length === rows.length && parsed.items.every(({ q, answers }) => !!q.trim() && answers.length > 0 && answers.every(a => !!a.trim()));
  if (parsed.kind === "pairs") return parsed.pairs.length === rows.length && parsed.pairs.every(([left, right]) => !!left && !!right);
  if (parsed.kind === "columns") return parsed.cols.length > 1 && parsed.cols.length === rows.length && parsed.cols.every(col => !!col.name.trim());
  if (parsed.kind === "sentences") return parsed.items.length === rows.length && parsed.items.every(tokens => tokens.length >= 2);
  if (parsed.kind === "words") return parsed.items.length === rows.length && parsed.items.every(({ word, hint }) => !!word.trim() && (type !== "crossword" || !!hint.trim()));
  if (parsed.kind === "lines") return parsed.items.length >= (type === "textorder" ? 2 : 1);
  return true;
}

export type BuilderValidation = { ok: true; content: string } | { ok: false; error: string };
import { validSet, decodeSet, prefix } from "./wordset";
export function validateBuilderTask(type: string, value: unknown, _options?: TaskOptions, lang: string = "ru"): BuilderValidation {
  const err = (ru: string, en: string): BuilderValidation => ({ ok: false, error: lang === "en" ? en : ru });
  if (!isType(type) || typeof value !== "string") return err("Проверьте тип и текст задания.", "Check the task type and content.");
  if (value.length > MAX_BUILDER_CONTENT) return err("Сократите текст задания до 50 000 символов. Изменения не сохранены.", "Shorten task content to 50,000 characters. Changes were not saved.");
  if (type==="wordset" && value.startsWith(prefix) && !validSet(decodeSet(value)))
    return err("Для каждой строки заполните слово и хотя бы одно включённое значение. Проверьте примеры.", "Enter a word and at least one visible meaning per row. Check examples.");
  const content = type === "test" ? normalizeJsonTest(value) : value;
  if (!builderKeyIsValid(type, content)) {
    if (type === "freerank") return err("Введите от 2 до 1000 вариантов.", "Enter 2 to 1000 options.");
    if (type === "freecolumns") return err("Укажите неповторяющиеся названия колонок. Разделитель --- зарезервирован. До 1000 вариантов.", "Use unique column names and one --- separator. Up to 1000 suggestions.");
    const missing = type === "test" ? testQuestionsNeedingKeys(content) : [];
    if (missing.length) {
      const numbers = missing.slice(0, 20).join(", ");
      return err("Укажите правильный ответ со звёздочкой в вопросах: " + numbers + ".", "Mark the correct answer with an asterisk in questions: " + numbers + ".");
    }
    return err("Проверьте разметку и ключи задания. Правильные ответы должны быть указаны явно.", "Check the task markup and keys. Correct answers must be explicitly specified.");
  }
  return { ok: true, content };
}
