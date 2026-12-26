import "server-only";
import { db } from "../db";
import { classTaskCanBeUsed } from "../class/apply-homework-template";
import { parse } from "../tasks/parse";
import type { TaskOptions, TaskType } from "../tasks/catalog";
import { translationText } from "../ai/lesson-translation";
import { dictionaryQuery } from "../ai/dictionary";
import type { classAccess, LiveState } from "./access";

type Access = NonNullable<Awaited<ReturnType<typeof classAccess>>>;
const compact = (text: string) => text.replace(/\s+/g, " ").trim();

export async function lessonDictionaryContext(access: Access, input: unknown, selectedOnly = false) {
  const live = access.host.live as LiveState;
  const teacher = access.role !== "student";
  if (!teacher && live.contextTranslation === false) return null;
  if (!input || typeof input !== "object" || !("taskId" in input) || !("query" in input)) return null;
  if (typeof input.taskId !== "string" || input.taskId.length > 100) return null;
  const word = selectedOnly ? translationText(input.query) : dictionaryQuery(input.query);
  if (!word) return null;
  let wanted = word;
  if (!selectedOnly) {
    if ("v2" in input && input.v2 === true) return null;
    if (!("sentence" in input) || typeof input.sentence !== "string" || input.sentence.length > 320) return null;
    wanted = compact(input.sentence);
    if (!wanted.replace(/[’‘]/g, "'").replace(/[–—]/g, "-").toLowerCase().includes(word.toLowerCase())) return null;
  }
  if ((!teacher || selectedOnly) && live.hidden?.includes(input.taskId)) return null;

  const task = await db.task.findFirst({
    where: {
      id: input.taskId, section: { in: ["lesson", "homework"] },
      ...(teacher && !selectedOnly ? {} : { hidden: false }),
    },
  });
  if (!task || ((!teacher || selectedOnly) && (task.options as TaskOptions | null)?.teacherOnly)) return null;
  const accessible = await classTaskCanBeUsed(task, access.lesson.id, teacher);
  if (!accessible) {
    if (!teacher || !access.group) return null;
    const otherMembers = access.slot.filter(({ id }) => id !== access.lesson.id);
    const checks = await Promise.all(otherMembers.map(({ id }) => classTaskCanBeUsed(task, id, true)));
    if (!checks.some(Boolean)) return null;
  }
  const strip = (value: string) => value.replace(/\*\*(.+?)\*\*/g, "$1").replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1$2")
    .replace(/__(.+?)__/g, "$1").replace(/==(.+?)==/g, "$1")
    .replace(/\{(blue|red|green|purple|orange)\}([\s\S]+?)\{\/\w*\}/g, "$2");
  const taskOptions = (task.options ?? {}) as TaskOptions;
  if (selectedOnly) {
    if (task.type === "note" || task.type === "dictation") return null;
    // Check only public reading text. Never search arbitrary options, keys or answer payloads.
    const parsed = parse(task.type as TaskType, task.content);
    const sources = [task.title, ...(taskOptions.images ?? []).map(image => image.caption ?? "")];
    switch (parsed.kind) {
      case "gaps": sources.push(...parsed.lines.flatMap(line => line.flatMap(s => s.t === "text" ? [s.v] : []))); break;
      case "pairsArrow": sources.push(...parsed.items.map(item => item.q)); break;
      case "words": sources.push(...parsed.items.map(item => item.hint)); break;
      case "test": sources.push(parsed.context ?? "", ...parsed.qs.flatMap(q => [q.q, ...q.options])); break;
      case "tf": sources.push(...parsed.items.map(item => item.s)); break;
      case "wordset": sources.push(...parsed.items.flatMap(item => [item.word, item.ex])); break;
      case "lines": sources.push(...parsed.items); break;
      case "mark": sources.push(...parsed.lines.map(line => line.map(s => s.v).join(""))); break;
      case "pairs": sources.push(...parsed.pairs.flat()); break;
      case "columns": sources.push(...parsed.cols.flatMap(c => [c.name, ...c.words])); break;
      case "sentences": sources.push(...parsed.items.flat()); break;
      case "text": if (["text", "info", "essay", "record"].includes(task.type)) sources.push(parsed.text); break;
    }
    return sources.some(source => compact(strip(source)).includes(word)) ? { word, sentence: word } : null;
  }
  const options = teacher ? taskOptions : {
    ...taskOptions, teacherKey: undefined, help: taskOptions.help?.hidden ? undefined : taskOptions.help,
  };
  const corpus = compact(strip(`${task.title}\n${task.content}\n${JSON.stringify(options)}`)).replace(/[’‘]/g, "'").replace(/[–—]/g, "-").toLowerCase();
  const phrase = word.toLowerCase();
  const context = wanted.replace(/[’‘]/g, "'").replace(/[–—]/g, "-").toLowerCase();
  if (!corpus.includes(phrase)) return null;
  return { word, sentence: corpus.includes(context) ? wanted : word };
}
