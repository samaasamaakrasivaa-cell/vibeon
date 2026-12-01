import "server-only";
import { db } from "../db";
import { dictionaryQuery } from "../ai/dictionary";
import type { classAccess, LiveState } from "./access";

type Access = NonNullable<Awaited<ReturnType<typeof classAccess>>>;
const compact = (text: string) => text.replace(/\s+/g, " ").trim();

export async function lessonDictionaryContext(access: Access, input: unknown) {
  const live = access.host.live as LiveState;
  const teacher = access.role !== "student";
  if (!teacher && live.contextTranslation === false) return null;
  if (!input || typeof input !== "object" || !("taskId" in input) || !("query" in input) || !("sentence" in input)) return null;
  if (!access.host.templateId || typeof input.taskId !== "string" || input.taskId.length > 100 ||
      typeof input.sentence !== "string" || input.sentence.length > 320) return null;
  const word = dictionaryQuery(input.query);
  const wanted = compact(input.sentence);
  if (!word || !wanted.replace(/[’‘]/g, "'").replace(/[–—]/g, "-").toLowerCase().includes(word.toLowerCase())) return null;
  if (!teacher && live.hidden?.includes(input.taskId)) return null;

  const task = await db.task.findFirst({
    where: {
      id: input.taskId, templateId: access.host.templateId, section: { in: ["lesson", "homework"] },
      ...(teacher ? {} : { hidden: false }),
    },
    select: { title: true, content: true, options: true },
  });
  if (!task || (!teacher && (task.options as { teacherOnly?: boolean } | null)?.teacherOnly)) return null;
  const strip = (value: string) => value.replace(/\*\*(.+?)\*\*/g, "$1").replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1$2")
    .replace(/__(.+?)__/g, "$1").replace(/==(.+?)==/g, "$1")
    .replace(/\{(blue|red|green|purple|orange)\}([\s\S]+?)\{\/\w*\}/g, "$2");
  const corpus = compact(strip(`${task.title}\n${task.content}\n${JSON.stringify(task.options ?? {})}`)).replace(/[’‘]/g, "'").replace(/[–—]/g, "-").toLowerCase();
  const phrase = word.toLowerCase();
  const context = wanted.replace(/[’‘]/g, "'").replace(/[–—]/g, "-").toLowerCase();
  if (!corpus.includes(phrase)) return null;
  return { word, sentence: corpus.includes(context) ? wanted : word };
}
