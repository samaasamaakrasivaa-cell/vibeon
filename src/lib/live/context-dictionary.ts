import "server-only";
import { db } from "../db";
import { classTaskCanBeUsed } from "../class/apply-homework-template";
import type { TaskOptions } from "../tasks/catalog";
import { dictionaryQuery } from "../ai/dictionary";
import type { classAccess, LiveState } from "./access";

type Access = NonNullable<Awaited<ReturnType<typeof classAccess>>>;
const compact = (text: string) => text.replace(/\s+/g, " ").trim();

export async function lessonDictionaryContext(access: Access, input: unknown) {
  const live = access.host.live as LiveState;
  const teacher = access.role !== "student";
  if (!teacher && live.contextTranslation === false) return null;
  if (!input || typeof input !== "object" || !("taskId" in input) || !("query" in input) || !("sentence" in input)) return null;
  if (typeof input.taskId !== "string" || input.taskId.length > 100 ||
      typeof input.sentence !== "string" || input.sentence.length > 320) return null;
  const word = dictionaryQuery(input.query);
  const wanted = compact(input.sentence);
  if (!word || !wanted.replace(/[’‘]/g, "'").replace(/[–—]/g, "-").toLowerCase().includes(word.toLowerCase())) return null;
  if (!teacher && live.hidden?.includes(input.taskId)) return null;

  const task = await db.task.findFirst({
    where: {
      id: input.taskId, section: { in: ["lesson", "homework"] },
      ...(teacher ? {} : { hidden: false }),
    },
  });
  if (!task || (!teacher && (task.options as TaskOptions | null)?.teacherOnly)) return null;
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
  const options = teacher ? taskOptions : {
    ...taskOptions, teacherKey: undefined, help: taskOptions.help?.hidden ? undefined : taskOptions.help,
  };
  const corpus = compact(strip(`${task.title}\n${task.content}\n${JSON.stringify(options)}`)).replace(/[’‘]/g, "'").replace(/[–—]/g, "-").toLowerCase();
  const phrase = word.toLowerCase();
  const context = wanted.replace(/[’‘]/g, "'").replace(/[–—]/g, "-").toLowerCase();
  if (!corpus.includes(phrase)) return null;
  return { word, sentence: corpus.includes(context) ? wanted : word };
}
